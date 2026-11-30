package app.core.feature.support

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.feature.support.SupportTestApi.Companion.closedRequest
import app.core.feature.support.SupportTestApi.Companion.message
import app.core.feature.support.SupportTestApi.Companion.offline
import app.core.feature.support.SupportTestApi.Companion.ticket
import app.core.model.ProblemCodes
import app.core.model.SupportMessages
import app.core.model.TicketAuthor
import app.core.model.TicketStatus
import androidx.lifecycle.SavedStateHandle
import app.core.storage.MemorySecretStore
import app.core.sync.SupportInbox
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * A request's thread: the first page and older ones, a message on its way
 * and its retry with the same client id, a request closed meanwhile, the
 * person closing it, news from the team, and a request that is not there.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SupportThreadModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val api = SupportTestApi()
    private val clock = FakeClock()

    private fun TestScope.model(inbox: SupportInbox = SupportInbox(MemorySecretStore(), backgroundScope, Diag.Silent), saved: SavedStateHandle = SavedStateHandle()): SupportThreadModel {
        var ids = 0
        return SupportThreadModel("t1", api, inbox, clock, saved) { "c-${++ids}" }
    }

    /** The newest page as the server sends it: newest first, the request with it. */
    private fun firstPage(vararg bodies: Pair<String, TicketAuthor>, status: TicketStatus = TicketStatus.Answered, next: String? = null) {
        val items = bodies.mapIndexed { i, (body, author) -> message("m${10 + i}", body, author) }.reversed()
        api.messagePages[null] = SupportMessages(items, next, ticket("t1", status = status))
    }

    @Test
    fun theThreadShowsItsMessagesOldestFirstAndOlderOnesOnTop() = runTest(dispatcher) {
        firstPage("I paid" to TicketAuthor.User, "Fixed now" to TicketAuthor.Staff, next = "c1")
        api.messagePages["c1"] = SupportMessages(listOf(message("m2", "Earlier", TicketAuthor.User)))
        val model = model()
        model.open()
        advanceUntilIdle()
        val state = model.state.value
        assertFalse(state.loading)
        assertEquals(TicketStatus.Answered, state.ticket?.status)
        assertEquals(listOf("I paid", "Fixed now"), state.messages.map { it.body })
        assertEquals("c1", state.olderCursor)
        model.loadOlder()
        advanceUntilIdle()
        assertEquals(listOf("Earlier", "I paid", "Fixed now"), model.state.value.messages.map { it.body })
        assertNull(model.state.value.olderCursor)
        assertEquals(listOf("messages:t1:-", "messages:t1:c1"), api.calls)
    }

    @Test
    fun openingTheAnsweredRequestClearsTheDot() = runTest(dispatcher) {
        val inbox = SupportInbox(MemorySecretStore(), backgroundScope, Diag.Silent)
        inbox.onReply("t1")
        firstPage("Fixed now" to TicketAuthor.Staff)
        val model = model(inbox)
        model.open()
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
    }

    @Test
    fun aMessageWaitsThenJoinsTheThreadAndTheRequestIsOpenAgain() = runTest(dispatcher) {
        firstPage("Fixed now" to TicketAuthor.Staff)
        val model = model()
        model.open()
        advanceUntilIdle()
        assertFalse("nothing to send", model.send("   "))
        assertTrue(model.send(" Still free "))
        assertEquals(listOf("Still free"), model.state.value.pending.map { it.body })
        advanceUntilIdle()
        val state = model.state.value
        assertTrue(state.pending.isEmpty())
        assertEquals("Still free", state.messages.last().body)
        assertEquals(TicketStatus.Open, state.ticket?.status)
        assertEquals("send:t1:c-1", api.calls.last())
    }

    @Test
    fun aFailedMessageIsSentAgainWithTheSameClientId() = runTest(dispatcher) {
        firstPage("Fixed now" to TicketAuthor.Staff)
        val model = model()
        model.open()
        advanceUntilIdle()
        api.failures += offline()
        model.send("Still free")
        advanceUntilIdle()
        val failed = model.state.value.pending.single()
        assertTrue(failed.failed)
        model.retry(failed.clientId)
        assertFalse(model.state.value.pending.single().failed)
        advanceUntilIdle()
        assertTrue(model.state.value.pending.isEmpty())
        assertEquals(listOf("send:t1:c-1", "send:t1:c-1"), api.calls.filter { it.startsWith("send") })
    }

    @Test
    fun aRequestClosedMeanwhileIsReadAgainAndShownClosed() = runTest(dispatcher) {
        firstPage("Fixed now" to TicketAuthor.Staff)
        val model = model()
        model.open()
        advanceUntilIdle()
        api.failures += closedRequest
        firstPage("Fixed now" to TicketAuthor.Staff, status = TicketStatus.Closed)
        model.send("One more thing")
        advanceUntilIdle()
        val state = model.state.value
        assertTrue(state.closed)
        assertTrue("the refused message is not left waiting", state.pending.isEmpty())
        assertEquals("the refused words wait for a new request", "One more thing", state.unsent)
        assertEquals(2, api.calls.count { it.startsWith("messages") })
        assertFalse("a closed request takes no message", model.send("Again"))
        // Taken into the new request: gone from here.
        model.unsentTaken()
        assertNull(model.state.value.unsent)
    }

    @Test
    fun messagesNotTakenAndRefusedWordsComeBackAfterTheProcessEnded() = runTest(dispatcher) {
        firstPage("Fixed now" to TicketAuthor.Staff)
        val saved = SavedStateHandle()
        val first = model(saved = saved)
        first.open()
        advanceUntilIdle()
        api.failures += offline()
        first.send("My order is 1234")
        advanceUntilIdle()
        assertTrue(first.state.value.pending.single().failed)
        // The system ends the process; the same saved state builds the thread again.
        val again = model(saved = saved)
        advanceUntilIdle()
        val restored = again.state.value.pending.single()
        assertEquals("My order is 1234", restored.body)
        assertEquals("c-1", restored.clientId)
        assertTrue("shown as not sent, a tap sends it again", restored.failed)
        again.retry(restored.clientId)
        advanceUntilIdle()
        assertEquals("the same client id: never stored twice", listOf("send:t1:c-1", "send:t1:c-1"), api.calls.filter { it.startsWith("send") })
    }

    @Test
    fun closingAsksOnceAndAFailureSaysSo() = runTest(dispatcher) {
        firstPage("Fixed now" to TicketAuthor.Staff)
        val model = model()
        model.open()
        advanceUntilIdle()
        api.failures += offline()
        model.close()
        advanceUntilIdle()
        val notice = model.state.value.notice as SupportThreadNotice.CloseFailed
        assertTrue(notice.offline)
        model.noticeShown(notice.id)
        assertNull(model.state.value.notice)
        model.close()
        advanceUntilIdle()
        assertTrue(model.state.value.closed)
        model.close()
        advanceUntilIdle()
        assertEquals(2, api.calls.count { it.startsWith("close") })
    }

    @Test
    fun newsOfThisRequestReadsItAgainAndKeepsOlderMessages() = runTest(dispatcher) {
        val inbox = SupportInbox(MemorySecretStore(), backgroundScope, Diag.Silent)
        firstPage("I paid" to TicketAuthor.User, next = "c1")
        api.messagePages["c1"] = SupportMessages(listOf(message("m2", "Earlier", TicketAuthor.User)))
        val model = model(inbox)
        model.open()
        advanceUntilIdle()
        model.loadOlder()
        advanceUntilIdle()
        firstPage("I paid" to TicketAuthor.User, "Fixed now" to TicketAuthor.Staff, next = "c1")
        inbox.onReply("other")
        advanceUntilIdle()
        assertEquals("another request's news reads nothing", 2, api.calls.size)
        inbox.onReply("t1")
        advanceUntilIdle()
        assertEquals(listOf("Earlier", "I paid", "Fixed now"), model.state.value.messages.map { it.body })
        assertNull("the older page is still the last", model.state.value.olderCursor)
    }

    @Test
    fun aRequestThatIsNotThereSaysSo() = runTest(dispatcher) {
        api.failures += SupportTestApi.http(404, ProblemCodes.NOT_FOUND)
        val model = model()
        model.open()
        advanceUntilIdle()
        assertTrue(model.state.value.missing)
        assertFalse(model.state.value.failed)
    }

    @Test
    fun aFailedFirstReadOffersToTryAgain() = runTest(dispatcher) {
        api.failures += offline()
        firstPage("Fixed now" to TicketAuthor.Staff)
        val model = model()
        model.open()
        advanceUntilIdle()
        assertTrue(model.state.value.failed)
        assertTrue(model.state.value.offline)
        model.open()
        advanceUntilIdle()
        assertFalse(model.state.value.failed)
        assertEquals(1, model.state.value.messages.size)
    }
}
