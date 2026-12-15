package app.core.sync

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.cache.CacheDatabaseHolder
import app.core.cache.ChatStore
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.chat.CautionKeys
import app.core.model.Id
import app.core.model.PublicUid
import app.core.model.ReportContext
import app.core.model.ReportReason
import app.core.model.ReportRequest
import app.core.net.ServerApi
import app.core.testing.ChatApi
import app.core.testing.ChatApi.Companion.ME
import app.core.testing.ChatApi.Companion.PEER
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A report or block from a call goes out with the call's context and id,
 * to the person the call was with (named by the call, else by its
 * conversation in the cache); the cautions put away outside a thread are
 * kept per account.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(AndroidJUnit4::class)
class ChatSafetyFromCallTest {

    private val dispatcher = StandardTestDispatcher()
    private val chat = ChatApi()
    private val reports = mutableListOf<ReportRequest>()
    private val blocks = mutableListOf<PublicUid>()
    private val api: ServerApi = object : ServerApi by chat {
        override suspend fun report(request: ReportRequest): Id {
            reports += request
            return "rep1"
        }

        override suspend fun block(target: PublicUid) {
            blocks += target
        }
    }
    private val c = "1287390234923400001"

    private inner class Harness(test: TestScope) {
        val clock = Clock { test.testScheduler.currentTime }
        val holder = CacheDatabaseHolder(ApplicationProvider.getApplicationContext(), name = null, diag = Diag.Silent) {
            it.setQueryCoroutineContext(dispatcher).allowMainThreadQueries()
        }
        val store = ChatStore(holder, Diag.Silent)
        val sync = ChatSync(
            api = api,
            conversations = ConversationRepository(api, store, clock, Diag.Silent),
            messages = MessageRepository(api, store, clock, diag = Diag.Silent),
            requests = MessageRequestsRepository(api, clock, diag = Diag.Silent),
            scope = test.backgroundScope,
            clearStore = store::clearAll,
            keepOnly = store::keepOnly,
            clock = clock,
            diag = Diag.Silent,
        )
    }

    private suspend fun TestScope.harness(): Harness {
        val h = Harness(this)
        h.holder.get()
        h.sync.setAccount(ME, active = true)
        runCurrent()
        return h
    }

    @Test
    fun aCallReportCarriesTheCallAndItsConversation() = runTest(dispatcher) {
        val h = harness()
        val sent = h.sync.reportCall(c, "call-7", PEER, ReportReason.Harassment, "  shouted  ", block = false)
        assertEquals("rep1", sent.getOrNull())
        assertEquals(
            ReportRequest(target = PEER, context = ReportContext.Call, reason = ReportReason.Harassment, details = "shouted", conversationId = c, callId = "call-7"),
            reports.single(),
        )
        assertNull(reports.single().photoId)
    }

    @Test
    fun withoutTheCallsPeerTheCachedConversationNamesThem() = runTest(dispatcher) {
        val h = harness()
        // Nothing cached and nobody named: nothing is sent.
        assertTrue(h.sync.reportCall(c, "call-8", null, ReportReason.Spam, null, block = false).isFailure)
        assertTrue(reports.isEmpty())

        h.sync.conversations.upsert(ME, chat.conversation(c))
        runCurrent()
        val sent = h.sync.reportCall(c, "call-8", null, ReportReason.Spam, null, block = true)
        runCurrent()
        assertTrue(sent.isSuccess)
        val request = reports.single()
        assertEquals(PEER, request.target)
        assertEquals(ReportContext.Call, request.context)
        assertEquals("call-8", request.callId)
        assertEquals(true, request.block)
        // A report with a block takes the conversation off this phone, as from the chat.
        assertNull(h.sync.conversations.get(ME, c))
    }

    @Test
    fun aBlockFromACallBlocksThePersonOnIt() = runTest(dispatcher) {
        val h = harness()
        h.sync.conversations.upsert(ME, chat.conversation(c))
        runCurrent()
        assertTrue(h.sync.blockFromCall(c, null).isSuccess)
        runCurrent()
        assertEquals(listOf(PEER), blocks)
        assertNull(h.sync.conversations.get(ME, c))
        assertTrue(h.sync.blockFromCall("unknown", null).isFailure)
    }

    @Test
    fun theCallsOwnPeerIsTheTargetStoredOrNot() = runTest(dispatcher) {
        val h = harness()
        // A caller this phone has not stored (an older match, a fresh sign-in): the call names them.
        assertTrue(h.sync.blockFromCall(c, "bstranger00001").isSuccess)
        runCurrent()
        assertEquals(listOf("bstranger00001"), blocks)
        // Stored too: the call's own peer is the one reported.
        h.sync.conversations.upsert(ME, chat.conversation(c))
        runCurrent()
        assertTrue(h.sync.reportCall(c, "call-9", "bstranger00001", ReportReason.Spam, null, block = false).isSuccess)
        assertEquals("bstranger00001", reports.single().target)
    }

    @Test
    fun cautionsPutAwayOutsideAThreadAreKeptForTheAccount() = runTest(dispatcher) {
        val h = harness()
        assertEquals(emptySet<String>(), h.sync.hiddenCautionKeys.first())
        h.sync.hideCaution(CautionKeys.request("r1"))
        runCurrent()
        assertEquals(setOf("request:r1"), h.sync.hiddenCautionKeys.first())
    }
}
