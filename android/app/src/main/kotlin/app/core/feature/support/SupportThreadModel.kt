package app.core.feature.support

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.common.Clock
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Id
import app.core.model.ProblemCodes
import app.core.model.SupportMessage
import app.core.model.SupportTicket
import app.core.model.TicketStatus
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.sync.SupportInbox
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.util.UUID

/** A message of the person's on its way: shown at the end until the server has it, with a retry once it failed. */
data class PendingSupportMessage(val clientId: String, val body: String, val at: Instant, val failed: Boolean = false)

/** Something the thread says once, then forgets. */
sealed interface SupportThreadNotice {
    val id: Long

    data class CloseFailed(override val id: Long, val offline: Boolean) : SupportThreadNotice
    data class RateLimited(override val id: Long) : SupportThreadNotice
}

data class SupportThreadState(
    val ticket: SupportTicket? = null,
    /** Oldest first. */
    val messages: List<SupportMessage> = emptyList(),
    val pending: List<PendingSupportMessage> = emptyList(),
    /** Where the older messages start; null when the first message is here. */
    val olderCursor: String? = null,
    val loading: Boolean = true,
    val failed: Boolean = false,
    val offline: Boolean = false,
    /** Not this account's request, or gone (the retention deleted it). */
    val missing: Boolean = false,
    val loadingOlder: Boolean = false,
    val olderFailed: Boolean = false,
    val closing: Boolean = false,
    val notice: SupportThreadNotice? = null,
    /** What the person wrote that a closed request did not take: it goes into the new request they start from here. */
    val unsent: String? = null,
) {
    val closed: Boolean get() = ticket?.status == TicketStatus.Closed
}

/**
 * One request's thread (`GET /v1/support/tickets/:id/messages`, newest
 * first, the first page carrying the request and marking the team's answers
 * seen). Read when it opens and again when the request changes
 * ([SupportInbox.news]), keeping older pages already shown. A message goes
 * with its own client id, kept with it while it waits: a retry of a failed
 * one sends the same id, so it is never stored twice. A closed request takes
 * no message (409 `ticket_closed`): the thread reads it again and shows it
 * closed, and the refused words wait in [SupportThreadState.unsent] for the
 * new request. Messages not yet taken (on their way or failed) are kept in
 * [saved]: after the system ended the process they come back as failed, to
 * send again with their own client ids.
 */
class SupportThreadModel(
    private val ticketId: Id,
    private val api: ServerApi,
    private val inbox: SupportInbox,
    private val clock: Clock,
    private val saved: SavedStateHandle,
    private val newClientId: () -> String = { UUID.randomUUID().toString() },
) : ViewModel() {

    private val _state = MutableStateFlow(SupportThreadState(pending = restorePending(), unsent = saved.get<String>(KEY_UNSENT)))
    val state: StateFlow<SupportThreadState> = _state.asStateFlow()

    private var reading: Job? = null
    private var again = false
    private var noticeIds = 0L

    init {
        viewModelScope.launch { inbox.news.collect { if (it == ticketId) open() } }
        viewModelScope.launch { state.collect { keep(it) } }
    }

    /** The messages not yet taken and the refused words, as [saved] keeps them. */
    private fun keep(state: SupportThreadState) {
        saved[KEY_PENDING_IDS] = ArrayList(state.pending.map { it.clientId })
        saved[KEY_PENDING_BODIES] = ArrayList(state.pending.map { it.body })
        saved[KEY_UNSENT] = state.unsent
    }

    /** Messages kept from before the process ended: failed, to be sent again by a tap (the same client id). */
    private fun restorePending(): List<PendingSupportMessage> {
        val ids = saved.get<ArrayList<String>>(KEY_PENDING_IDS).orEmpty()
        val bodies = saved.get<ArrayList<String>>(KEY_PENDING_BODIES).orEmpty()
        val now = clock.now()
        return ids.zip(bodies) { id, body -> PendingSupportMessage(id, body, now, failed = true) }
    }

    /** The refused words went into a new request. */
    fun unsentTaken() = _state.update { it.copy(unsent = null) }

    /** Reads the newest page (at the start, on news, after a failure, on a closed refusal). */
    fun open() {
        if (reading?.isActive == true) {
            again = true
            return
        }
        reading = viewModelScope.launch {
            do {
                again = false
                read()
            } while (again)
        }
    }

    private suspend fun read() {
        _state.update { it.copy(loading = it.ticket == null, failed = false) }
        runCatchingUnlessCancelled { api.supportMessages(ticketId) }
            .onSuccess { page ->
                _state.update { s ->
                    val newest = page.items.asReversed()
                    // Older pages already shown stay; the first page replaces what it covers.
                    val kept = s.messages.filter { m -> newest.none { it.id == m.id } && (newest.isEmpty() || byId.compare(m, newest.first()) < 0) }
                    s.copy(
                        ticket = page.ticket ?: s.ticket,
                        messages = kept + newest,
                        olderCursor = if (s.messages.isEmpty() || kept.isEmpty()) page.nextCursor else s.olderCursor,
                        loading = false,
                        failed = false,
                        offline = false,
                        missing = false,
                    )
                }
                inbox.opened(ticketId)
            }
            .onFailure { e ->
                val missing = e is ApiError.Http && e.status == 404
                _state.update { it.copy(loading = false, failed = !missing, offline = e is ApiError.Network, missing = missing) }
            }
    }

    /** The top of the thread is on screen: the page before it, once. */
    fun loadOlder() {
        val current = _state.value
        val cursor = current.olderCursor ?: return
        if (current.loadingOlder) return
        _state.update { it.copy(loadingOlder = true, olderFailed = false) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.supportMessages(ticketId, cursor) }
                .onSuccess { page ->
                    _state.update { s ->
                        val known = s.messages.mapTo(HashSet()) { it.id }
                        s.copy(
                            messages = page.items.asReversed().filter { it.id !in known } + s.messages,
                            olderCursor = page.nextCursor,
                            loadingOlder = false,
                        )
                    }
                }
                .onFailure { _state.update { it.copy(loadingOlder = false, olderFailed = true) } }
        }
    }

    /** Sends [text]; false when there is nothing to send or the request is closed. */
    fun send(text: String): Boolean {
        val body = text.trim()
        val current = _state.value
        if (body.isEmpty() || current.ticket == null || current.closed) return false
        val pending = PendingSupportMessage(newClientId(), body, clock.now())
        _state.update { it.copy(pending = it.pending + pending) }
        deliver(pending)
        return true
    }

    /** A failed message, again with its own client id. */
    fun retry(clientId: String) {
        val pending = _state.value.pending.firstOrNull { it.clientId == clientId && it.failed } ?: return
        _state.update { s -> s.copy(pending = s.pending.map { if (it.clientId == clientId) it.copy(failed = false) else it }) }
        deliver(pending.copy(failed = false))
    }

    private fun deliver(pending: PendingSupportMessage) {
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.sendSupportMessage(ticketId, pending.body, pending.clientId) }
                .onSuccess { sent ->
                    _state.update { s ->
                        s.copy(
                            ticket = sent.ticket ?: s.ticket,
                            messages = if (s.messages.any { it.id == sent.message.id }) s.messages else (s.messages + sent.message).sortedWith(byId),
                            pending = s.pending.filterNot { it.clientId == pending.clientId },
                        )
                    }
                }
                .onFailure { e ->
                    if (e is ApiError.Http && e.code == ProblemCodes.TICKET_CLOSED) {
                        // Closed meanwhile (by the team, or for quiet): read it as it is now; the words wait for a new request.
                        _state.update { s ->
                            s.copy(
                                pending = s.pending.filterNot { it.clientId == pending.clientId },
                                unsent = listOfNotNull(s.unsent, pending.body).joinToString("\n\n"),
                            )
                        }
                        open()
                        return@onFailure
                    }
                    _state.update { s ->
                        s.copy(
                            pending = s.pending.map { if (it.clientId == pending.clientId) it.copy(failed = true) else it },
                            notice = if (e is ApiError.Http && e.status == 429) SupportThreadNotice.RateLimited(++noticeIds) else s.notice,
                        )
                    }
                }
        }
    }

    /** «مشکلم حل شد»: the person closes the request. */
    fun close() {
        if (_state.value.closing || _state.value.closed) return
        _state.update { it.copy(closing = true) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.closeSupportTicket(ticketId) }
                .onSuccess { ticket -> _state.update { it.copy(ticket = ticket, closing = false) } }
                .onFailure { e -> _state.update { it.copy(closing = false, notice = SupportThreadNotice.CloseFailed(++noticeIds, e is ApiError.Network)) } }
        }
    }

    fun noticeShown(id: Long) = _state.update { if (it.notice?.id == id) it.copy(notice = null) else it }

    private companion object {
        /** Ids are time-ordered numbers written as text: a longer one is later. */
        val byId: Comparator<SupportMessage> = compareBy<SupportMessage>({ it.id.length }, { it.id })
        const val KEY_PENDING_IDS = "support.thread.pendingIds"
        const val KEY_PENDING_BODIES = "support.thread.pendingBodies"
        const val KEY_UNSENT = "support.thread.unsent"
    }
}
