package app.core.feature.support

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Id
import app.core.model.ProblemCodes
import app.core.model.SupportTicket
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.sync.SupportInbox
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

/** The account's requests as the list shows them. */
data class SupportListState(
    val items: List<SupportTicket> = emptyList(),
    val nextCursor: String? = null,
    /** A first page arrived at least once. */
    val loaded: Boolean = false,
    val loading: Boolean = false,
    val failed: Boolean = false,
    val offline: Boolean = false,
    val loadingMore: Boolean = false,
    val moreFailed: Boolean = false,
)

/**
 * The requests list (`GET /v1/support/tickets`, newest filed first): read
 * when the screen comes to the front and when a request changes ([SupportInbox.news]),
 * one read at a time (a change heard during one reads again after it); the
 * next page when its end comes into view. A first page whose `anyUnread`
 * (any request, past that page too) is false clears the dot, unless an
 * answer was heard while it was on its way (the page is older than it); one
 * that says true, or any page with an unread answer, lights it. Without
 * `anyUnread` (an older server) a first page with nothing unread clears the
 * dot only when it is the last page.
 */
class SupportListModel(private val api: ServerApi, private val inbox: SupportInbox) : ViewModel() {

    private val _state = MutableStateFlow(SupportListState())
    val state: StateFlow<SupportListState> = _state.asStateFlow()

    private var reading: Job? = null
    private var again = false

    init {
        viewModelScope.launch { inbox.news.collect { refresh() } }
    }

    fun refresh() {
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
        // A retry shows its reading again, not the last failure.
        _state.update { it.copy(loading = true, failed = false, offline = false) }
        val since = inbox.mark()
        runCatchingUnlessCancelled { api.supportTickets() }
            .onSuccess { page ->
                _state.update {
                    it.copy(items = page.items, nextCursor = page.nextCursor, loaded = true, loading = false, failed = false, offline = false, moreFailed = false)
                }
                // The server says whether any request has an unseen answer, past this page too; an older
                // server does not, so with more pages to come an answer may sit past this one: the dot stays.
                val unread = page.anyUnread ?: page.items.any { it.unread > 0 }
                when {
                    unread -> inbox.raise()
                    page.anyUnread == null && page.nextCursor != null -> Unit
                    else -> inbox.seen(since)
                }
            }
            .onFailure { e -> _state.update { it.copy(loading = false, failed = true, offline = e is ApiError.Network) } }
    }

    /** The end of the list is on screen and the server has more. */
    fun loadMore() {
        val current = _state.value
        val cursor = current.nextCursor ?: return
        if (current.loadingMore || current.loading) return
        _state.update { it.copy(loadingMore = true, moreFailed = false) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.supportTickets(cursor) }
                .onSuccess { page ->
                    _state.update { s ->
                        // A refresh that ran meanwhile started the list again: this page no longer follows it.
                        if (s.nextCursor != cursor) return@update s.copy(loadingMore = false)
                        val known = s.items.mapTo(HashSet()) { it.id }
                        s.copy(items = s.items + page.items.filter { it.id !in known }, nextCursor = page.nextCursor, loadingMore = false)
                    }
                    // An older request reopened and answered sits past the first page: the dot again.
                    if (page.items.any { it.unread > 0 }) inbox.raise()
                }
                .onFailure { _state.update { it.copy(loadingMore = false, moreFailed = true) } }
        }
    }
}

/** Why a new request was not sent. */
enum class NewRequestError { Limit, RateLimited, Offline, Failed }

data class NewRequestState(
    val category: String? = null,
    val subject: String = "",
    val body: String = "",
    val sending: Boolean = false,
    val error: NewRequestError? = null,
    /** The request just filed: its thread opens. */
    val opened: Id? = null,
) {
    val canSend: Boolean get() = category != null && body.isNotBlank() && !sending
}

/**
 * The new request sheet: a topic, an optional subject, the message. One
 * client id per sheet, sent again with every retry, so a send whose answer
 * was lost never files a second request. A refusal for too many open
 * requests says so; the person replies there or closes one. What is
 * written and the client id are kept in [saved], so the sheet comes back
 * whole after the system ended the process (the person went to another app
 * to copy an order number), and a resend after that is still the same
 * request.
 */
class NewRequestModel(
    private val api: ServerApi,
    private val saved: SavedStateHandle,
    private val newClientId: () -> String = { UUID.randomUUID().toString() },
) : ViewModel() {

    private val _state = MutableStateFlow(
        NewRequestState(category = saved.get<String>(KEY_CATEGORY), subject = saved.get<String>(KEY_SUBJECT).orEmpty(), body = saved.get<String>(KEY_BODY).orEmpty()),
    )
    val state: StateFlow<NewRequestState> = _state.asStateFlow()

    private var clientId: String = saved.get<String>(KEY_CLIENT_ID) ?: newClientId().also { saved[KEY_CLIENT_ID] = it }

    /** A new sheet, with its own client id (kept while one is on its way): empty, or with [body] (a message a closed request did not take). */
    fun start(body: String = "") {
        if (_state.value.sending) return
        clientId = newClientId()
        saved[KEY_CLIENT_ID] = clientId
        _state.value = NewRequestState(body = body)
        keep()
    }

    fun choose(category: String) = change { it.copy(category = category, error = null) }

    fun subject(text: String) = change { it.copy(subject = text.take(SUBJECT_MAX), error = null) }

    fun body(text: String) = change { it.copy(body = text, error = null) }

    private fun change(transform: (NewRequestState) -> NewRequestState) {
        _state.update(transform)
        keep()
    }

    private fun keep() {
        val now = _state.value
        saved[KEY_CATEGORY] = now.category
        saved[KEY_SUBJECT] = now.subject
        saved[KEY_BODY] = now.body
    }

    fun send() {
        val current = _state.value
        val category = current.category ?: return
        if (!current.canSend) return
        _state.update { it.copy(sending = true, error = null) }
        viewModelScope.launch {
            val subject = current.subject.trim().takeIf { it.isNotEmpty() }
            runCatchingUnlessCancelled { api.openSupportTicket(category, current.body.trim(), subject, clientId) }
                .onSuccess { ticket -> _state.update { it.copy(sending = false, opened = ticket.id) } }
                .onFailure { e -> _state.update { it.copy(sending = false, error = errorOf(e)) } }
        }
    }

    /** The thread opened. */
    fun openedShown() = _state.update { it.copy(opened = null) }

    companion object {
        const val SUBJECT_MAX = 120
        const val BODY_MAX = 4_000
        private const val KEY_CATEGORY = "support.new.category"
        private const val KEY_SUBJECT = "support.new.subject"
        private const val KEY_BODY = "support.new.body"
        private const val KEY_CLIENT_ID = "support.new.clientId"
    }
}

internal fun errorOf(e: Throwable): NewRequestError = when {
    e is ApiError.Network -> NewRequestError.Offline
    e is ApiError.Http && e.code == ProblemCodes.LIMIT_REACHED -> NewRequestError.Limit
    e is ApiError.Http && (e.status == 429 || e.code == ProblemCodes.RATE_LIMITED) -> NewRequestError.RateLimited
    else -> NewRequestError.Failed
}
