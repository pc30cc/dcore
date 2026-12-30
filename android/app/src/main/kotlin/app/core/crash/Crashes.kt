package app.core.crash

import android.app.Application
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import app.core.BuildConfig
import app.core.brand.AppBrand
import app.core.cache.CacheDatabase
import app.core.cache.SendState
import app.core.common.Clock
import app.core.common.Diag
import app.core.media.ImageLoading
import app.core.media.ProfileVideoPlayers
import app.core.model.Config
import app.core.model.CrashKind
import app.core.model.CrashReport
import app.core.model.CrashReportsConfig
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.model.TokenPair
import app.core.net.ApiClient
import app.core.net.ApiError
import app.core.net.MemoryResponseCache
import app.core.net.origins.FileOriginsStore
import app.core.net.origins.KtorOriginsTransport
import app.core.net.origins.OriginsRepository
import app.core.net.origins.OriginsTrust
import app.core.net.sendCrash
import app.core.storage.StoredTokens
import app.core.storage.TokenStore
import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * What becomes of a crash. It is written down in the moment it happens: the
 * classes and the places in the code ([CrashStack]), the build and the
 * phone's make ([CrashFacts]), never a message, a text or an id. At the next
 * start it is sent, one request, without a session, and deleted.
 *
 * It goes in before anything else of the app ([begin], from the
 * application's first line) and needs none of it: a crash at the very start
 * is written down and sent like any other. When a start dies while it is
 * starting, the next one waits a moment for the report to get out before it
 * goes on and maybe dies the same way.
 *
 * Three such starts in a row, and what the phone keeps for speed (pictures,
 * videos, its copies of the server's answers and of the conversations) is
 * thrown away, once: one bad copy must not keep somebody out. The session,
 * what is written and not sent, and what the person made stay.
 *
 * The panel's switch (`config.crashReports`) decides whether anything is kept
 * and how many go out a day. Only a release build sends.
 */
class Crashes internal constructor(
    private val shelf: CrashShelf,
    private val facts: CrashFacts,
    private val send: suspend (CrashReport) -> Unit,
    private val clearCaches: () -> Unit,
    /** Leaves what could not be sent now to the phone's scheduler, for when there is a network. */
    private val later: () -> Unit,
    private val sends: Boolean = !BuildConfig.DEBUG,
    private val clock: Clock = Clock.System,
    private val diag: Diag = Diag.Android,
    private val beside: Executor = oneThread(),
    private val pause: (Long) -> Unit = Thread::sleep,
) {
    private val following = AtomicBoolean()

    /** The first thing a process does. */
    fun begin() {
        CrashHandler.install(::write)
        // Whatever goes wrong from here on is no reason for the app not to start.
        runCatching {
            val early = shelf.early
            if (shelf.mayClear()) {
                diag.warn(AREA, "$early starts in a row died: caches cleared")
                runCatching(clearCaches)
            }
            if (sends) {
                val out = CountDownLatch(1)
                aside {
                    try {
                        facts.leaveForNextStart()
                        lookBack()
                        sendWaiting()
                    } finally {
                        out.countDown()
                    }
                }
                // The last start died while it was starting: its report first. Nobody waits for a slow network, though.
                if (early > 0) out.await(HEAD_START_MS, TimeUnit.MILLISECONDS)
            }
            aside {
                if (shelf.early == 0) return@aside
                pause((EARLY_MS - facts.openMillis()).coerceAtLeast(0))
                shelf.lived()
            }
        }
    }

    /** Beside the app, one after another; a failure here ends nothing but itself. */
    private fun aside(work: () -> Unit) = beside.execute { runCatching(work) }

    /** The application stands: what could not be sent is left to the scheduler, which needs it. */
    fun started() {
        if (sends) aside { if (shelf.waiting().isNotEmpty()) later() }
    }

    /** The panel's word, whenever the configuration is read; followed once, however often it is asked for. */
    fun follow(config: Flow<Config?>, scope: CoroutineScope) {
        if (following.getAndSet(true)) return
        scope.launch { config.collect { read -> if (read != null) aside { shelf.said(read.crashReports) } } }
    }

    /** The page on top, and the tab that was open last in the page that has them. */
    private var page: String? = null
    private var tab: String? = null

    /** The page that is open now, by the app's own name of it. */
    fun onScreen(name: String?) {
        page = name
        placed()
    }

    /** The tab that is open now in the page of the tabs ([TABS]). It is told by itself: before that page or after it. */
    fun onTab(name: String) {
        tab = name
        placed()
    }

    private fun placed() {
        val screen = if (page == TABS) tab ?: page else page
        if (facts.screen == screen) return
        facts.screen = screen
        if (sends) aside { facts.leaveForNextStart() }
    }

    /**
     * Sends what waits, one request each, as many as may go today. Anything
     * the server took or will never take is deleted; without an answer it
     * waits, a week at most. True when nothing is left that could go now.
     */
    @Synchronized
    fun sendWaiting(): Boolean {
        if (!sends) return true
        for (kept in shelf.waiting()) {
            if (clock.nowMillis() - kept.at > GIVE_UP_MS) {
                kept.delete()
                continue
            }
            if (shelf.roomToday() == 0) return true
            val report = kept.read()
            when (if (report == null) Fate.Done else fateOf(report)) {
                Fate.Done -> {
                    kept.delete()
                    if (report != null) shelf.countSent()
                }
                Fate.Unwanted -> {
                    shelf.said(CrashReportsConfig(enabled = false))
                    return true
                }
                Fate.Later -> return false
            }
        }
        return true
    }

    private enum class Fate { Done, Unwanted, Later }

    private fun fateOf(report: CrashReport): Fate = try {
        runBlocking { send(report) }
        diag.info(AREA, "a ${report.kind.wire} report sent")
        Fate.Done
    } catch (e: ApiError.Http) {
        diag.info(AREA, "a ${report.kind.wire} report refused: ${e.code ?: e.status}")
        when {
            e.code == ProblemCodes.CRASH_REPORTS_OFF -> Fate.Unwanted
            // Not a report the server takes, or one too many of them: another try says nothing new.
            e.status == 429 || (e.status in 400..499 && e.status != 403 && e.status != 408) -> Fate.Done
            else -> Fate.Later
        }
    } catch (e: Throwable) {
        diag.info(AREA, "a ${report.kind.wire} report waits: ${e.javaClass.simpleName}")
        Fate.Later
    }

    /** The app is ending on an exception nobody caught. */
    private fun write(error: Throwable) {
        // How long it lived first: this much is known even if the rest cannot be written.
        if (facts.openMillis() < EARLY_MS) shelf.diedEarly() else shelf.lived()
        shelf.put(facts.report(CrashKind.Crash, CrashStack.of(error)))
    }

    /** Endings the app could not write down itself, since the last look. */
    private fun lookBack() {
        for (ending in facts.endingsAfter(shelf.lookedAt)) {
            shelf.lookedAt = ending.at
            shelf.put(ending.report)
            // Only a crash in native code can end a start in the middle without passing by [write].
            val open = ending.report.openSeconds
            if (ending.report.kind == CrashKind.Native && open != null && open * 1_000 < EARLY_MS) shelf.diedEarly()
        }
    }

    companion object {
        private const val AREA = "Crash"

        /** What the navigation calls the page of the tabs. */
        internal const val TABS = "Main"

        /** A start that ends sooner than this did not get the app going. */
        internal const val EARLY_MS = 10_000L

        /** How long a start waits for the report of the one before it. */
        private const val HEAD_START_MS = 2_500L
        private const val GIVE_UP_MS = 7L * 24 * 60 * 60 * 1000

        /** The parts as [app] uses them; nothing of them is made before it is needed. */
        fun of(app: Application): Crashes {
            val context: Context = app
            val shelf = CrashShelf(File(context.noBackupFilesDir, CrashShelf.FOLDER))
            val door by lazy { door(context) }
            return Crashes(
                shelf = shelf,
                facts = CrashFacts(context),
                send = { report -> door.sendCrash(report) },
                clearCaches = { clearCaches(context) },
                later = { CrashSendWorker.enqueue(context) },
            )
        }

        private fun oneThread() = ThreadPoolExecutor(0, 1, 5, TimeUnit.SECONDS, LinkedBlockingQueue()) { work ->
            Thread(work, "crash").apply { isDaemon = true }
        }

        /** The app's way to its server (its hosts, its header) with nothing of the app behind it: no session, no database. */
        private fun door(context: Context): ApiClient {
            val origins = OriginsRepository(
                trust = OriginsTrust.fromBuild(),
                compiledApi = AppBrand.apiBaseUrl,
                compiledBootstrap = OriginsTrust.buildBootstrap(),
                store = FileOriginsStore(File(context.noBackupFilesDir, "origins.json")),
                transport = KtorOriginsTransport(OkHttp.create()),
            )
            return ApiClient(
                baseUrl = AppBrand.apiBaseUrl,
                tokens = Nobody,
                cache = MemoryResponseCache(),
                engine = OkHttp.create(),
                clientHeader = ApiClient.clientHeader(AppBrand.store.id, BuildConfig.VERSION_CODE),
                // Nothing in the answer is for reading.
                language = { "en" },
                hosts = origins.apiHosts,
            )
        }

        /** What the app reads as it starts and can fetch again; nothing that exists only on this phone. */
        internal fun clearCaches(context: Context) {
            listOf(ImageLoading.DISK_FOLDER, ProfileVideoPlayers.FOLDER).forEach { File(context.cacheDir, it).deleteRecursively() }
            val database = context.getDatabasePath(CacheDatabase.NAME)
            if (!database.isFile) return
            SQLiteDatabase.openDatabase(database.path, null, SQLiteDatabase.OPEN_READWRITE).use { db ->
                // The server has all of it but what it was not given yet: messages on their way stay.
                listOf("http_cache", "conversations", "sync_state", "messages WHERE send_state = ${SendState.SENT.code}")
                    .forEach { db.execSQL("DELETE FROM $it") }
            }
        }
    }

    /** Nobody is signed in where a crash report is sent from. */
    private object Nobody : TokenStore {
        override suspend fun tokens(): StoredTokens? = null
        override suspend fun accountId(): PublicUid? = null
        override suspend fun rotate(previousRefresh: String, pair: TokenPair, receivedAtMillis: Long, serverDateMillis: Long?): Boolean = false
        override suspend fun clear(ifRefresh: String?): Boolean = false
    }
}
