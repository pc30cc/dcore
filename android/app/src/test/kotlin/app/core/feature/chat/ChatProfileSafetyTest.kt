package app.core.feature.chat

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.cache.CacheDatabaseHolder
import app.core.cache.ChatStore
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.card.ScreenTestData
import app.core.model.Entitlements
import app.core.model.Id
import app.core.model.PublicUid
import app.core.model.RealtimeEvent
import app.core.model.ReportContext
import app.core.model.ReportReason
import app.core.model.ReportRequest
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.net.ServerApi
import app.core.sync.ChatSync
import app.core.sync.ConversationRepository
import app.core.sync.EntitlementRepository
import app.core.sync.MessageRepository
import app.core.sync.MessageRequestsRepository
import app.core.testing.ChatApi
import app.core.testing.ChatApi.Companion.ME
import app.core.testing.ChatApi.Companion.PEER
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Report and block from the match's profile opened in a thread: the
 * person's report is the conversation's own (context chat, its id, their
 * newest messages); a photo's report carries the photo alone; a block, alone
 * or with a report, leaves the conversation and takes the profile away; a
 * report without one keeps the profile up with its notice. An ended
 * conversation is still reported with its messages, and blocked.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(AndroidJUnit4::class)
class ChatProfileSafetyTest {

    private val dispatcher = StandardTestDispatcher()
    private val chat = ChatApi()
    private val reports = mutableListOf<ReportRequest>()
    private val blocks = mutableListOf<PublicUid>()

    /** Thrown by the next report (then cleared). */
    private var reportError: ApiError? = null

    /** While set, a report waits for it before it is answered. */
    private var reportGate: CompletableDeferred<Unit>? = null

    /** Thrown by the next block (then cleared). */
    private var blockError: ApiError? = null

    private val api: ServerApi = object : ServerApi by chat {
        override suspend fun report(request: ReportRequest): Id {
            reportGate?.await()
            reportError?.let {
                reportError = null
                throw it
            }
            reports += request
            return "rep1"
        }

        override suspend fun block(target: PublicUid) {
            blockError?.let {
                blockError = null
                throw it
            }
            blocks += target
        }
    }
    private val c = "1287390234923400001"

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    /** A thread with two messages from the peer and one of the account's own, read into the cache. */
    private suspend fun TestScope.sync(): ChatSync {
        val clock = Clock { testScheduler.currentTime }
        val holder = CacheDatabaseHolder(ApplicationProvider.getApplicationContext(), name = null, diag = Diag.Silent) {
            it.setQueryCoroutineContext(dispatcher).allowMainThreadQueries()
        }
        val store = ChatStore(holder, Diag.Silent)
        val sync = ChatSync(
            api = api,
            conversations = ConversationRepository(api, store, clock, Diag.Silent),
            messages = MessageRepository(api, store, clock, diag = Diag.Silent),
            requests = MessageRequestsRepository(api, clock, diag = Diag.Silent),
            scope = backgroundScope,
            clearStore = store::clearAll,
            keepOnly = store::keepOnly,
            clock = clock,
            diag = Diag.Silent,
        )
        holder.get()
        sync.setAccount(ME, active = true)
        sync.setForeground(true)
        runCurrent()
        val thread = chat.threads.getOrPut(c) { mutableListOf() }
        thread += chat.message(c, 1_001)
        thread += chat.message(c, 1_002)
        thread += chat.message(c, 1_003, from = ME)
        chat.conversation(c, last = thread.last())
        sync.reconcile("test")
        runCurrent()
        return sync
    }

    private fun TestScope.thread(sync: ChatSync) = ChatViewModel(
        conversationId = c,
        sync = sync,
        entitlements = EntitlementRepository(fetch = { Fetched(Entitlements(), changed = true) }),
        profiles = { ScreenTestData.negar.copy(id = it) },
        clock = Clock { testScheduler.currentTime },
        diag = Diag.Silent,
    ).also {
        runCurrent()
        it.openProfile()
        runCurrent()
        assertNotNull("the profile is up", it.state.value.profile)
    }

    @Test
    fun thePersonsReportIsTheConversationsOwnAndTheProfileStaysWithItsNotice() = runTest(dispatcher) {
        val vm = thread(sync())
        vm.report(ReportReason.Fake, null, block = false, message = null)
        runCurrent()
        assertEquals(
            ReportRequest(
                target = PEER,
                context = ReportContext.Chat,
                reason = ReportReason.Fake,
                conversationId = c,
                messageIds = listOf("1001", "1002"),
                block = false,
            ),
            reports.single(),
        )
        val state = vm.state.value
        assertEquals(ChatNotice.Reported(state.notice!!.id, blocked = false), state.notice)
        assertFalse(state.left)
        assertNotNull(state.profile)
    }

    @Test
    fun aPhotosReportCarriesThePhotoAloneAndWithABlockLeavesAndClosesTheProfile() = runTest(dispatcher) {
        val sync = sync()
        val vm = thread(sync)
        reportGate = CompletableDeferred()
        vm.reportPhoto("9002", ReportReason.Inappropriate, "  explicit  ", block = true)
        runCurrent()
        assertTrue("busy while it is sent", vm.state.value.busy)
        reportGate!!.complete(Unit)
        runCurrent()
        assertEquals(
            ReportRequest(
                target = PEER,
                context = ReportContext.Photo,
                reason = ReportReason.Inappropriate,
                details = "explicit",
                photoId = "9002",
                block = true,
            ),
            reports.single(),
        )
        assertNull(reports.single().conversationId)
        assertNull(reports.single().messageIds)
        val state = vm.state.value
        assertFalse(state.busy)
        assertTrue(state.left)
        assertNull("the profile goes with the conversation", state.profile)
        assertEquals(ChatNotice.Reported(state.notice!!.id, blocked = true), state.notice)
        // Blocked: the conversation leaves this phone, as from the chat's own report.
        assertNull(sync.conversations.get(ME, c))
    }

    @Test
    fun aPhotosReportWithoutABlockKeepsTheProfileAndAFailureSaysSo() = runTest(dispatcher) {
        val sync = sync()
        val vm = thread(sync)
        vm.reportPhoto("9001", ReportReason.Fake, null, block = false)
        runCurrent()
        assertEquals(ReportContext.Photo, reports.single().context)
        assertEquals("9001", reports.single().photoId)
        assertFalse(vm.state.value.left)
        assertNotNull(vm.state.value.profile)
        assertTrue(vm.state.value.notice is ChatNotice.Reported)
        assertNotNull(sync.conversations.get(ME, c))

        reportError = ApiError.Network(java.io.IOException("offline"))
        vm.reportPhoto("9001", ReportReason.Fake, null, block = true)
        runCurrent()
        val state = vm.state.value
        assertEquals(ChatNotice.ActionFailed(state.notice!!.id, offline = true), state.notice)
        assertFalse("nothing went through: the conversation stays", state.left)
        assertFalse(state.busy)
        assertNotNull(state.profile)
        assertEquals(1, reports.size)
    }

    /** The peer unmatches while the thread is on screen: the conversation stays on the phone, ended, with its messages. */
    private fun TestScope.end(sync: ChatSync, vm: ChatViewModel) {
        vm.visible(true)
        sync.onEvent(RealtimeEvent.ConversationEnded("e1", null, c))
        runCurrent()
        assertTrue("ended", vm.state.value.ended)
        assertFalse(vm.state.value.gone)
    }

    @Test
    fun anEndedConversationIsStillReportedWithTheirMessages() = runTest(dispatcher) {
        val sync = sync()
        val vm = thread(sync)
        end(sync, vm)
        vm.report(ReportReason.Harassment, null, block = false, message = null)
        runCurrent()
        assertEquals(
            ReportRequest(
                target = PEER,
                context = ReportContext.Chat,
                reason = ReportReason.Harassment,
                conversationId = c,
                messageIds = listOf("1001", "1002"),
                block = false,
            ),
            reports.single(),
        )
        val state = vm.state.value
        assertEquals(ChatNotice.Reported(state.notice!!.id, blocked = false), state.notice)
        assertFalse(state.busy)
        assertFalse(state.left)
        assertNotNull("the profile open when it ended stays", state.profile)

        // The photo's report from that profile still goes out on its own.
        vm.reportPhoto("9003", ReportReason.Fake, null, block = false)
        runCurrent()
        assertEquals(ReportContext.Photo, reports.last().context)
        assertEquals("9003", reports.last().photoId)
        vm.visible(false)
    }

    @Test
    fun anEndedConversationIsBlockedAndLeft() = runTest(dispatcher) {
        val sync = sync()
        val vm = thread(sync)
        end(sync, vm)
        vm.block()
        runCurrent()
        assertEquals(listOf(PEER), blocks)
        val state = vm.state.value
        assertFalse("not left busy", state.busy)
        assertTrue(state.left)
        assertNull(state.profile)
        assertNull(sync.conversations.get(ME, c))
        vm.visible(false)
    }

    @Test
    fun anEndedConversationsFailedBlockSaysSoAndStays() = runTest(dispatcher) {
        val sync = sync()
        val vm = thread(sync)
        end(sync, vm)
        blockError = ApiError.Network(java.io.IOException("offline"))
        vm.block()
        runCurrent()
        val state = vm.state.value
        assertEquals(ChatNotice.ActionFailed(state.notice!!.id, offline = true), state.notice)
        assertFalse("not left busy", state.busy)
        assertFalse(state.left)
        assertNotNull(sync.conversations.get(ME, c))
        // A second try goes through.
        vm.block()
        runCurrent()
        assertEquals(listOf(PEER), blocks)
        assertTrue(vm.state.value.left)
        vm.visible(false)
    }

    @Test
    fun aBlockFromTheProfileLeavesTheConversationAndClosesTheProfile() = runTest(dispatcher) {
        val sync = sync()
        val vm = thread(sync)
        vm.block()
        runCurrent()
        assertEquals(listOf(PEER), blocks)
        assertTrue(vm.state.value.left)
        assertNull(vm.state.value.profile)
        assertNull(sync.conversations.get(ME, c))
    }
}
