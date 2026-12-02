package app.core.feature.support

import androidx.lifecycle.SavedStateHandle
import app.core.common.Diag
import app.core.feature.support.SupportTestApi.Companion.limit
import app.core.feature.support.SupportTestApi.Companion.offline
import app.core.feature.support.SupportTestApi.Companion.ticket
import app.core.model.SupportTickets
import app.core.model.TicketStatus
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
 * The requests list and the new request sheet: states, paging, the dot, and
 * a filing that is never made twice.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SupportModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val api = SupportTestApi()

    private fun TestScope.inbox() = SupportInbox(MemorySecretStore(), backgroundScope, Diag.Silent)

    @Test
    fun theListReadsItsFirstPageThenTheNext() = runTest(dispatcher) {
        api.ticketPages[null] = SupportTickets(listOf(ticket("t3"), ticket("t2")), nextCursor = "c1")
        api.ticketPages["c1"] = SupportTickets(listOf(ticket("t1")))
        val model = SupportListModel(api, inbox())
        assertFalse(model.state.value.loaded)
        model.refresh()
        advanceUntilIdle()
        assertEquals(listOf("t3", "t2"), model.state.value.items.map { it.id })
        assertEquals("c1", model.state.value.nextCursor)
        model.loadMore()
        advanceUntilIdle()
        assertEquals(listOf("t3", "t2", "t1"), model.state.value.items.map { it.id })
        assertNull(model.state.value.nextCursor)
        assertEquals(listOf("tickets:-", "tickets:c1"), api.calls)
    }

    @Test
    fun aListWithNothingUnreadClearsTheDotAndOneWithAnAnswerKeepsIt() = runTest(dispatcher) {
        val inbox = inbox()
        inbox.onReply("t1")
        api.ticketPages[null] = SupportTickets(listOf(ticket("t1", status = TicketStatus.Answered, unread = 1)))
        val model = SupportListModel(api, inbox)
        model.refresh()
        advanceUntilIdle()
        assertTrue(inbox.unread.value)
        api.ticketPages[null] = SupportTickets(listOf(ticket("t1", status = TicketStatus.Answered)))
        model.refresh()
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
    }

    @Test
    fun anAnswerHeardWhileTheListIsOnItsWayKeepsTheDot() = runTest(dispatcher) {
        val inbox = inbox()
        api.ticketPages[null] = SupportTickets(listOf(ticket("t1", status = TicketStatus.Open)))
        // The page left the server before the answer was saved: it shows nothing unread, the answer is still unseen.
        var heard = false
        api.duringTickets = {
            if (!heard) {
                heard = true
                api.ticketPages[null] = SupportTickets(listOf(ticket("t1", status = TicketStatus.Answered, unread = 1)))
                inbox.onReply("t1")
            }
        }
        val model = SupportListModel(api, inbox)
        model.refresh()
        advanceUntilIdle()
        // The stale page cleared nothing; the read the answer's news asked for shows it unread.
        assertTrue(inbox.unread.value)
        assertEquals(listOf("tickets:-", "tickets:-"), api.calls)
        // Once it is read, a page with nothing unread and nothing heard meanwhile clears the dot.
        api.ticketPages[null] = SupportTickets(listOf(ticket("t1", status = TicketStatus.Answered)))
        model.refresh()
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
    }

    @Test
    fun aPageWithAnUnreadAnswerLightsTheDotEvenPastTheFirst() = runTest(dispatcher) {
        val inbox = inbox()
        api.ticketPages[null] = SupportTickets(listOf(ticket("t3"), ticket("t2")), nextCursor = "c1")
        // An old request reopened and answered: it sits on the second page.
        api.ticketPages["c1"] = SupportTickets(listOf(ticket("t1", status = TicketStatus.Answered, unread = 1)))
        val model = SupportListModel(api, inbox)
        model.refresh()
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
        model.loadMore()
        advanceUntilIdle()
        assertTrue(inbox.unread.value)
    }

    @Test
    fun aFirstPageWithNothingUnreadKeepsTheDotWhenTheServerSaysAnOlderRequestHasAnAnswer() = runTest(dispatcher) {
        val inbox = inbox()
        inbox.onReply("t1")
        // The answer is on an old request past the first page; the server says so on the first page.
        api.ticketPages[null] = SupportTickets(listOf(ticket("t3"), ticket("t2")), nextCursor = "c1", anyUnread = true)
        val model = SupportListModel(api, inbox)
        model.refresh()
        advanceUntilIdle()
        assertTrue(inbox.unread.value)
        // Once nothing is unseen anywhere, the first page clears it.
        api.ticketPages[null] = SupportTickets(listOf(ticket("t3"), ticket("t2")), nextCursor = "c1", anyUnread = false)
        model.refresh()
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
    }

    @Test
    fun aFirstPageFromAServerWithoutTheFlagKeepsTheDotWhileMorePagesFollow() = runTest(dispatcher) {
        val inbox = inbox()
        inbox.onReply("t1")
        api.ticketPages[null] = SupportTickets(listOf(ticket("t3"), ticket("t2")), nextCursor = "c1")
        val model = SupportListModel(api, inbox)
        model.refresh()
        advanceUntilIdle()
        assertTrue("an answer may sit past this page", inbox.unread.value)
        // The whole list on one page with nothing unread: nothing can be past it.
        api.ticketPages[null] = SupportTickets(listOf(ticket("t3"), ticket("t2")))
        model.refresh()
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
    }

    @Test
    fun aFailedReadSaysOfflineAndATryAgainReads() = runTest(dispatcher) {
        api.failures += offline()
        api.ticketPages[null] = SupportTickets(listOf(ticket("t1")))
        val model = SupportListModel(api, inbox())
        model.refresh()
        advanceUntilIdle()
        assertTrue(model.state.value.failed)
        assertTrue(model.state.value.offline)
        assertTrue(model.state.value.items.isEmpty())
        model.refresh()
        advanceUntilIdle()
        assertFalse(model.state.value.failed)
        assertEquals(listOf("t1"), model.state.value.items.map { it.id })
    }

    @Test
    fun aChangeHeardWhileReadingReadsAgainAfterIt() = runTest(dispatcher) {
        val inbox = inbox()
        api.ticketPages[null] = SupportTickets(listOf(ticket("t1")))
        val model = SupportListModel(api, inbox)
        advanceUntilIdle()
        model.refresh()
        // An answer arrives before the first read returns: one more read, not two at once.
        inbox.onReply("t1")
        model.refresh()
        advanceUntilIdle()
        assertEquals(listOf("tickets:-", "tickets:-"), api.calls)
        // An answer later reads it again.
        inbox.onReply("t1")
        advanceUntilIdle()
        assertEquals(3, api.calls.size)
    }

    @Test
    fun aNewRequestKeepsItsClientIdAcrossRetriesAndOpensItsThread() = runTest(dispatcher) {
        var ids = 0
        val model = NewRequestModel(api, SavedStateHandle()) { "c-${++ids}" }
        model.start()
        assertFalse("a topic and a message are needed", model.state.value.canSend)
        model.choose("billing")
        model.subject("  Plan  ")
        assertFalse(model.state.value.canSend)
        model.body("I paid but the plan still shows free.")
        assertTrue(model.state.value.canSend)

        api.failures += offline()
        model.send()
        advanceUntilIdle()
        assertEquals(NewRequestError.Offline, model.state.value.error)
        model.send()
        advanceUntilIdle()
        assertEquals(listOf("open:billing:c-2", "open:billing:c-2"), api.calls)
        assertEquals("t-new", model.state.value.opened)
        assertNull(model.state.value.error)

        // The next sheet has its own client id.
        model.openedShown()
        model.start()
        assertEquals(NewRequestState(), model.state.value)
        model.choose("bug")
        model.body("Photos do not upload")
        model.send()
        advanceUntilIdle()
        assertEquals("open:bug:c-3", api.calls.last())
    }

    @Test
    fun theNewRequestSheetComesBackWholeAfterTheProcessEndedWithItsClientId() = runTest(dispatcher) {
        val saved = SavedStateHandle()
        var ids = 0
        val first = NewRequestModel(api, saved) { "c-${++ids}" }
        first.start()
        first.choose("billing")
        first.subject("Order")
        first.body("My order number is 1234.")
        // The system ends the process while the person copies something in another app; the same saved state builds the sheet again.
        val again = NewRequestModel(api, saved) { "fresh-${++ids}" }
        assertEquals(NewRequestState(category = "billing", subject = "Order", body = "My order number is 1234."), again.state.value)
        again.send()
        advanceUntilIdle()
        assertEquals("the first sheet's client id: a resend is the same request", listOf("open:billing:c-2"), api.calls)
    }

    @Test
    fun aNewRequestCanStartWithTheWordsAClosedRequestDidNotTake() {
        val model = NewRequestModel(api, SavedStateHandle()) { "c" }
        model.start(body = "One more thing about the refund")
        assertEquals("One more thing about the refund", model.state.value.body)
        assertNull(model.state.value.category)
    }

    @Test
    fun theSubjectIsSentTrimmedAndLeftOutWhenEmpty() = runTest(dispatcher) {
        val subjects = mutableListOf<String?>()
        api.opened = { category, _, subject, _ -> subjects += subject; ticket("t-new", category = category) }
        val model = NewRequestModel(api, SavedStateHandle()) { "c" }
        model.choose("other")
        model.subject("  Plan  ")
        model.body(" Hello ")
        model.send()
        advanceUntilIdle()
        model.start()
        model.choose("other")
        model.subject("   ")
        model.body("Hello")
        model.send()
        advanceUntilIdle()
        assertEquals(listOf("Plan", null), subjects)
    }

    @Test
    fun tooManyOpenRequestsSaySoAndRateLimitsToo() = runTest(dispatcher) {
        val model = NewRequestModel(api, SavedStateHandle()) { "c" }
        model.choose("account")
        model.body("Another one")
        api.failures += limit
        model.send()
        advanceUntilIdle()
        assertEquals(NewRequestError.Limit, model.state.value.error)
        assertNull(model.state.value.opened)
        assertFalse(model.state.value.sending)

        api.failures += SupportTestApi.http(429, app.core.model.ProblemCodes.RATE_LIMITED)
        model.send()
        advanceUntilIdle()
        assertEquals(NewRequestError.RateLimited, model.state.value.error)

        // Editing clears the line.
        model.body("Another one, edited")
        assertNull(model.state.value.error)
    }
}
