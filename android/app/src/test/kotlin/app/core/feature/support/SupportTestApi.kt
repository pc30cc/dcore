package app.core.feature.support

import app.core.model.Id
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.SupportMessage
import app.core.model.SupportMessageBody
import app.core.model.SupportMessages
import app.core.model.SupportTicket
import app.core.model.SupportTickets
import app.core.model.TicketAuthor
import app.core.model.TicketStatus
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import java.io.IOException
import java.time.Instant

/** A support server in memory for the models' tests: what each call answers next, and every call made. */
internal class SupportTestApi : ServerApi by unsupportedApi() {

    val calls = mutableListOf<String>()

    /** Pages of the list by cursor (null: the first). */
    val ticketPages = mutableMapOf<String?, SupportTickets>()

    /** Pages of a thread by cursor (null: the first). */
    val messagePages = mutableMapOf<String?, SupportMessages>()

    /** What the next calls throw, in order, before answering. */
    val failures = ArrayDeque<Throwable>()

    var opened: (category: String, body: String, subject: String?, clientId: String?) -> SupportTicket = { category, _, subject, _ ->
        ticket("t-new", category = category, subject = subject)
    }

    var sent: (ticketId: Id, body: String, clientId: String?) -> SupportMessageBody = { ticketId, body, _ ->
        SupportMessageBody(message("m${90 + calls.size}", body, TicketAuthor.User), ticket(ticketId, status = TicketStatus.Open))
    }

    var closed: (ticketId: Id) -> SupportTicket = { ticketId -> ticket(ticketId, status = TicketStatus.Closed, closedAt = T0) }

    /** Runs while a list read is on its way (what happens meanwhile). */
    var duringTickets: () -> Unit = {}

    private fun next() {
        failures.removeFirstOrNull()?.let { throw it }
    }

    override suspend fun supportTickets(cursor: String?): SupportTickets {
        calls += "tickets:${cursor ?: "-"}"
        // The page as it was when the read left; what happens meanwhile shows in the next read.
        val page = ticketPages[cursor] ?: SupportTickets()
        duringTickets()
        next()
        return page
    }

    override suspend fun openSupportTicket(category: String, body: String, subject: String?, clientId: String?): SupportTicket {
        calls += "open:$category:$clientId"
        next()
        return opened(category, body, subject, clientId)
    }

    override suspend fun supportMessages(ticketId: Id, cursor: String?): SupportMessages {
        calls += "messages:$ticketId:${cursor ?: "-"}"
        next()
        return messagePages[cursor] ?: SupportMessages()
    }

    override suspend fun sendSupportMessage(ticketId: Id, body: String, clientId: String?): SupportMessageBody {
        calls += "send:$ticketId:$clientId"
        next()
        return sent(ticketId, body, clientId)
    }

    override suspend fun closeSupportTicket(ticketId: Id): SupportTicket {
        calls += "close:$ticketId"
        next()
        return closed(ticketId)
    }

    companion object {
        val T0: Instant = Instant.parse("2026-11-06T09:00:00Z")

        fun ticket(
            id: Id,
            category: String = "billing",
            subject: String? = null,
            status: TicketStatus = TicketStatus.Open,
            unread: Int = 0,
            closedAt: Instant? = null,
        ) = SupportTicket(id, category, subject, status, createdAt = T0, updatedAt = T0, closedAt = closedAt, unread = unread)

        fun message(id: Id, body: String, author: TicketAuthor = TicketAuthor.Staff, at: Instant = T0) = SupportMessage(id, author, body, at)

        fun offline(): ApiError = ApiError.Network(IOException("offline"))

        fun http(status: Int, code: String, vararg members: Pair<String, Any?>): ApiError = ApiError.Http(status, Problem.of(status, code, *members))

        val limit: ApiError get() = http(422, ProblemCodes.LIMIT_REACHED, "limit" to 3)
        val closedRequest: ApiError get() = http(409, ProblemCodes.TICKET_CLOSED)
    }
}
