package app.core.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.model.Conversation
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Id
import app.core.model.OwnProfile
import app.core.model.PublicUid
import app.core.model.RequestBox
import app.core.push.PushAvailability
import app.core.realtime.RealtimeHealth
import app.core.sync.ChatSync
import app.core.sync.FirstTalk
import app.core.sync.firstTalks
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/** What the chat list shows. */
data class ConversationsUiState(
    val me: PublicUid? = null,
    /** Matches nobody has written in yet: the row of faces at the top. */
    val newMatches: List<Conversation> = emptyList(),
    /** Conversations with a last message, newest activity first. */
    val conversations: List<Conversation> = emptyList(),
    val typing: Set<Id> = emptySet(),
    /** First messages with people not matched yet, whichever way, by person. */
    val firsts: List<FirstTalk> = emptyList(),
    /** Which of theirs were looked at ([ChatSync.seenFirsts]). */
    val seenFirsts: Set<String> = emptySet(),
    /** Nothing stored yet, and the first read is on its way. */
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    /** The last read failed for lack of a network; what is shown is what the phone has. */
    val offline: Boolean = false,
    val failed: Boolean = false,
    val connection: RealtimeHealth = RealtimeHealth.IDLE,
    /** No push on this phone (no Google Play services): news arrives only while the app is open. */
    val pushUnavailable: Boolean = false,
    /** The account's own profile as stored on the phone: which of its items a like note points at. */
    val own: OwnProfile? = null,
) {
    val empty: Boolean get() = newMatches.isEmpty() && conversations.isEmpty() && firsts.isEmpty()
}

/**
 * The chat list, read from the cache; realtime and the sync keep it current.
 * The screen itself never polls: it asks only when the person pulls.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ConversationsViewModel(
    private val sync: ChatSync,
    pushAvailability: Flow<PushAvailability>,
    /** The account's own profile as stored on the phone (no request); null when none is. */
    private val ownProfile: suspend () -> OwnProfile? = { null },
) : ViewModel() {

    private val own = MutableStateFlow<OwnProfile?>(null)

    private val pushNoticeDismissed = MutableStateFlow(false)
    private val pulling = MutableStateFlow(false)

    private val rows: Flow<List<Conversation>> = sync.account.flatMapLatest { who ->
        if (who == null) flowOf(emptyList()) else sync.conversations.observeList(who)
    }

    private val status = combine(sync.list, sync.health, pulling) { list, health, pull -> Triple(list, health, pull) }

    private val push = combine(pushAvailability, pushNoticeDismissed) { availability, dismissed ->
        availability == PushAvailability.NO_PLAY_SERVICES && !dismissed
    }

    private val firsts = combine(sync.requests.inbox, sync.requests.sent, sync.seenFirsts) { inbox, sent, seen -> firstTalks(inbox.items, sent.items) to seen }

    val state: StateFlow<ConversationsUiState> =
        combine(sync.account, rows, sync.typing, firsts, combine(status, push, own) { s, p, o -> Triple(s, p, o) }) { me, all, typing, (firsts, seen), rest ->
            val (st, pushUnavailable, ownProfile) = rest
            val (list, health, pull) = st
            ConversationsUiState(
                me = me,
                newMatches = all.filter { it.lastMessage == null },
                conversations = all.filter { it.lastMessage != null },
                typing = typing.keys,
                // One's own to someone who is a conversation by now is that conversation.
                firsts = firsts.filter { f -> f.received.isNotEmpty() || all.none { it.peer.id == f.peer.id } },
                seenFirsts = seen,
                loading = all.isEmpty() && !list.readOnce && !list.failed && firsts.isEmpty(),
                refreshing = pull,
                offline = list.offline || health == RealtimeHealth.DEGRADED && list.failed,
                failed = list.failed,
                connection = health,
                pushUnavailable = pushUnavailable,
                own = ownProfile,
            )
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_AFTER_MS), ConversationsUiState())

    /** The screen is shown: the first messages both ways are read once per process, the stored own profile each time. */
    fun shown() {
        viewModelScope.launch { sync.requests.ensure(RequestBox.Inbox) }
        viewModelScope.launch { sync.requests.ensure(RequestBox.Sent) }
        viewModelScope.launch { runCatchingUnlessCancelled { ownProfile() }.getOrNull()?.let { own.value = it } }
    }

    fun refresh() {
        if (pulling.value) return
        pulling.value = true
        viewModelScope.launch {
            try {
                sync.refreshList()
                sync.requests.refresh(RequestBox.Inbox)
                sync.requests.refresh(RequestBox.Sent)
            } finally {
                pulling.value = false
            }
        }
    }

    /** The end of the list came into view: the next page, if there is one. */
    fun nearEnd() {
        val who = sync.account.value ?: return
        viewModelScope.launch {
            if (sync.conversations.hasMore(who)) sync.conversations.loadMore(who)
        }
        for ((which, box) in listOf(RequestBox.Inbox to sync.requests.inbox.value, RequestBox.Sent to sync.requests.sent.value)) {
            val from = box.nextCursor ?: continue
            if (box.loading || box.loadingMore || box.moreFailed || box.moreHidden) continue
            viewModelScope.launch { sync.requests.loadMore(which, seen = from) }
        }
    }

    fun dismissPushNotice() {
        pushNoticeDismissed.value = true
    }

    private companion object {
        const val STOP_AFTER_MS = 5_000L
    }
}
