package app.core.crash

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.cache.CacheDatabase
import app.core.cache.CachedResponseEntity
import app.core.cache.MessageEntity
import app.core.cache.SendState
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.Config
import app.core.model.CrashKind
import app.core.model.CrashReport
import app.core.model.CrashReportsConfig
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.push.news.NewsMemory
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.shadows.ShadowSystemClock
import java.io.File
import java.io.IOException
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** From the moment of a crash to the start after it: what is kept, what is sent, and when the caches go. */
@RunWith(AndroidJUnit4::class)
class CrashesTest {

    @get:Rule
    val folder = TemporaryFolder()

    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val clock = FakeClock()
    private val shelf by lazy { CrashShelf(File(folder.root, "crash"), clock) }
    private val sent = CopyOnWriteArrayList<CrashReport>()
    private var answer: suspend (CrashReport) -> Unit = {}
    private var cleared = 0
    private var leftToTheScheduler = 0
    private var lives = true
    private val written = "Salam, write to somebody@example.org or call 0912 345 6789"
    private var before: Thread.UncaughtExceptionHandler? = null
    private var ended = 0

    @Before
    fun standInForAndroid() {
        before = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { _, _ -> ended++ }
    }

    @After
    fun putBack() = Thread.setDefaultUncaughtExceptionHandler(before)

    /** One start of the app: its parts are new, what is on the shelf is what the last one left. */
    private fun start(sends: Boolean = true, beside: Executor = Executor { it.run() }): Crashes = Crashes(
        shelf = shelf,
        facts = CrashFacts(context),
        send = { report -> answer(report); sent += report },
        clearCaches = { cleared++ },
        later = { leftToTheScheduler++ },
        sends = sends,
        clock = clock,
        diag = Diag.Silent,
        beside = beside,
        // The ten seconds that make a start one that lived: over at once, or never.
        pause = { if (!lives) throw InterruptedException() },
    ).also { it.begin() }

    private fun crash(error: Throwable = IllegalStateException(written)) =
        Thread.getDefaultUncaughtExceptionHandler()!!.uncaughtException(Thread.currentThread(), error)

    private fun refusal(status: Int, code: String? = null) = ApiError.Http(status, Problem(status, code))

    @Test
    fun aCrashIsWrittenDownAndSentAtTheNextStart() {
        start().onScreen("Conversation")
        crash()
        assertEquals("the app still ends", 1, ended)
        assertTrue(sent.isEmpty())
        val file = shelf.waiting().single().file.readText()
        for (part in listOf("Salam", "somebody", "@", "0912", "345 6789")) assertFalse(part, part in file)

        start()
        val report = sent.single()
        assertEquals(CrashKind.Crash, report.kind)
        assertEquals("Conversation", report.screen)
        assertTrue(report.stack.startsWith("java.lang.IllegalStateException\n\tat app.core.crash.CrashesTest."))
        assertTrue("deleted once it is there", shelf.waiting().isEmpty())
        start()
        assertEquals(1, sent.size)
    }

    /** The tabs are one page to the navigation; which of them was open is told by itself, before the page or after it. */
    @Test
    fun ofThePageOfTheTabsTheTabIsNamed() {
        val app = start()
        fun named(): String? {
            (Thread.getDefaultUncaughtExceptionHandler() as CrashHandler).write(IllegalStateException(written))
            return shelf.waiting().single().let { kept -> kept.read()?.screen.also { kept.delete() } }
        }
        app.onTab("Chats")
        app.onScreen("Splash")
        assertEquals("Splash", named())
        app.onScreen(Crashes.TABS)
        assertEquals("Chats", named())
        app.onTab("Deck")
        assertEquals("Deck", named())
        app.onScreen("Chat")
        assertEquals("a page over them", "Chat", named())
        app.onScreen(Crashes.TABS)
        assertEquals("and back", "Deck", named())
    }

    @Test
    fun whatTheServerTookOrNeverWillIsDeleted() {
        for (status in listOf(400, 413, 422, 429)) {
            shelf.put(CrashReport(CrashKind.Crash, build = 1, store = "bazaar", stack = ""))
            answer = { throw refusal(status) }
            start()
            assertTrue("$status", shelf.waiting().isEmpty())
            clock.advance(24L * 60 * 60 * 1000)
        }
    }

    @Test
    fun withoutAnAnswerItWaitsAWeekAtMost() {
        start()
        crash()
        for (trouble in listOf(IOException(), refusal(503, "maintenance"), refusal(500), refusal(403, "somebody_elses_page"))) {
            answer = { throw trouble }
            start().started()
            assertEquals("$trouble", 1, shelf.waiting().size)
        }
        assertEquals("left to the phone's scheduler each time", 4, leftToTheScheduler)

        var asked = 0
        answer = { asked++; throw IOException() }
        clock.advance(7L * 24 * 60 * 60 * 1000 + 1)
        start().started()
        assertEquals("too old to be sent", 0, asked)
        assertTrue(shelf.waiting().isEmpty())
        assertEquals(4, leftToTheScheduler)
    }

    @Test
    fun switchedOffByThePanelEverythingGoesAndNothingComes() {
        start()
        crash()
        answer = { throw refusal(403, ProblemCodes.CRASH_REPORTS_OFF) }
        start()
        assertTrue(shelf.waiting().isEmpty())
        crash()
        assertTrue(shelf.waiting().isEmpty())
        assertEquals("a crash is one all the same", 2, ended)
    }

    @Test
    fun theConfigurationIsFollowedOnce() = runTest {
        val here = TestScope(UnconfinedTestDispatcher(testScheduler))
        val config = MutableStateFlow<Config?>(null)
        val crashes = start()
        crash()
        repeat(3) { crashes.follow(config, here) }
        assertEquals(1, config.subscriptionCount.value)
        assertEquals("nothing is known yet", 1, shelf.waiting().size)
        config.value = Config(crashReports = CrashReportsConfig(enabled = false))
        assertTrue(shelf.waiting().isEmpty())
    }

    @Test
    fun noMoreADayThanThePanelSays() {
        shelf.said(CrashReportsConfig(enabled = true, perDay = 2))
        repeat(2) { start(); crash() }
        start()
        assertEquals(2, sent.size)
        crash()
        start()
        assertEquals("tomorrow", 2, sent.size)
        assertEquals(1, shelf.waiting().size)
        clock.advance(24L * 60 * 60 * 1000)
        start()
        assertEquals(3, sent.size)
    }

    @Test
    fun aDebugBuildSendsNothing() {
        start(sends = false)
        crash()
        start(sends = false).run {
            started()
            assertTrue(sendWaiting())
        }
        assertTrue(sent.isEmpty())
        assertEquals(0, leftToTheScheduler)
    }

    /** The next start may well die the same way: the report is out before it gets there. */
    @Test
    fun afterAStartThatDiedTheReportGoesFirst() {
        start()
        crash()
        val beside = Executors.newSingleThreadExecutor()
        answer = { Thread.sleep(300) }
        start(beside = beside)
        assertEquals("sent before the start goes on", 1, sent.size)
        beside.shutdownNow()
    }

    @Test
    fun aStartWaitsForNothingElse() {
        val beside = Executors.newSingleThreadExecutor()
        val stuck = CountDownLatch(1)
        answer = { stuck.await(20, TimeUnit.SECONDS) }

        // The app had long been going when it crashed: no hurry.
        start()
        ShadowSystemClock.advanceBy(Duration.ofMinutes(3))
        crash()
        var at = System.nanoTime()
        start(beside = beside)
        assertTrue("at once", System.nanoTime() - at < 1_000_000_000)
        crash()

        // It died starting, but the network does not answer: a moment, no more.
        at = System.nanoTime()
        start(beside = Executors.newSingleThreadExecutor())
        assertTrue("a moment", System.nanoTime() - at in 2_000_000_000..4_000_000_000)
        stuck.countDown()
        beside.shutdownNow()
    }

    @Test
    fun threeStartsThatDieEmptyTheCachesOnce() {
        lives = false
        repeat(3) {
            start()
            assertEquals(0, cleared)
            crash()
        }
        start()
        assertEquals(1, cleared)
        crash()
        start()
        crash()
        start()
        assertEquals("it did not help: not again", 1, cleared)

        lives = true
        start()
        lives = false
        repeat(3) { start(); crash() }
        start()
        assertEquals("another loop, another time", 2, cleared)
    }

    @Test
    fun aStartThatLastsEndsTheRow() {
        lives = false
        repeat(2) { start(); crash() }
        start()
        ShadowSystemClock.advanceBy(Duration.ofSeconds(11))
        crash()
        assertEquals(0, shelf.early)
        repeat(2) { start(); crash() }
        start()
        assertEquals(0, cleared)
    }

    @Test
    fun emptyingTheCachesKeepsWhatIsOnlyHere() = runTest {
        fun message(id: String, state: SendState) = MessageEntity(
            accountId = "me", localId = id, conversationId = "c", serverId = id.hashCode().toLong(), clientId = id, senderId = "me", kind = "text", body = "…",
            refId = null, mediaJson = null, callJson = null, at = 1, sortKey = 1, sendState = state.code, errorCode = null, confirmToken = null, cachedAt = 1,
        )
        CacheDatabase.build(context).run {
            cachedResponses().upsert(CachedResponseEntity("public:config", null, "{", 1))
            messages().upsert(SendState.entries.map { message(it.name, it) })
            close()
        }
        val picture = File(context.cacheDir, "images/1").apply { parentFile!!.mkdirs(); writeText("a picture") }
        val voice = File(context.cacheDir, "voice/1").apply { parentFile!!.mkdirs(); writeText("not sent yet") }
        NewsMemory.of(context).always = true

        Crashes.clearCaches(context)

        assertFalse(picture.exists())
        assertTrue(voice.exists())
        assertTrue(NewsMemory.of(context).always)
        CacheDatabase.build(context).run {
            assertNull(cachedResponses().get("public:config"))
            val left = SendState.entries.filter { messages().get("me", it.name) != null }
            assertEquals(listOf(SendState.PENDING, SendState.FAILED, SendState.CONFIRM), left)
            close()
        }
    }
}
