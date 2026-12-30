package app.core.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.likes.LikesTotal
import app.core.model.Conversation
import app.core.model.Id
import app.core.model.MessageKind
import app.core.model.OwnProfile
import app.core.model.PublicUid
import app.core.model.ReportReason
import app.core.model.RequestBox
import app.core.net.ApiError
import app.core.push.PushAvailability
import app.core.realtime.RealtimeHealth
import app.core.sync.ChatSync
import app.core.sync.FirstTalk
import app.core.sync.ListSyncState
import app.core.sync.firstTalks
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/** What the chat list shows. */
data class ConversationsUiState(
    val me: PublicUid? = null,
    /** Matches nobody has written in yet: the tray of faces at the top. */
    val newMatches: List<Conversation> = emptyList(),
    /** Conversations with a last message, newest activity first. */
    val conversations: List<Conversation> = emptyList(),
    val typing: Set<Id> = emptySet(),
    /** What waits unsent in a conversation's composer ([Drafts]). */
    val drafts: Map<Id, String> = emptyMap(),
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
    /** How many like the account without it being able to see who; null when there are none, or it can. */
    val hiddenLikes: LikesTotal? = null,
    /** Something to say once about what was done to a row. */
    val notice: ChatNotice? = null,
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
    /** How many like the account without it seeing who; null when it sees them, or nobody does. */
    hiddenLikes: Flow<LikesTotal?> = flowOf(null),
    /** Where half a message waits for the next visit. */
    drafts: Drafts = Drafts(),
    /** The account's own profile as stored on the phone (no request); null when none is. */
    private val ownProfile: suspend () -> OwnProfile? = { null },
) : ViewModel() {

    private val own = MutableStateFlow<OwnProfile?>(null)
    private val notice = MutableStateFlow<ChatNotice?>(null)
    private var noticeIds = 0L
    private var acting = false

    private val pushNoticeDismissed = MutableStateFlow(false)
    private val pulling = MutableStateFlow(false)

    private val rows: Flow<List<Conversation>> = sync.account.flatMapLatest { who ->
        if (who == null) flowOf(emptyList()) else sync.conversations.observeList(who)
    }

    private val status = combine(sync.list, sync.health, pulling) { list, health, pull -> Triple(list, health, pull) }

    private val push = combine(pushAvailability, pushNoticeDismissed) { availability, dismissed ->
        availability == PushAvailability.NO_PLAY_SERVICES && !dismissed
    }

    /** Who writes, and what of the account's own is half written. */
    private val writing = combine(
        sync.typing,
        sync.account.flatMapLatest { who -> if (who == null) flowOf(emptyMap<Id, String>()) else drafts.of(who) },
    ) { typing, half -> typing.keys to half }

    private val firsts = combine(sync.requests.inbox, sync.requests.sent, sync.seenFirsts) { inbox, sent, seen -> firstTalks(inbox.items, sent.items) to seen }

    /** What stands around the rows. */
    private class Around(val list: Triple<ListSyncState, RealtimeHealth, Boolean>, val pushUnavailable: Boolean, val own: OwnProfile?, val likes: LikesTotal?, val notice: ChatNotice?)

    val state: StateFlow<ConversationsUiState> =
        combine(sync.account, rows, writing, firsts, combine(status, push, own, hiddenLikes, notice, ::Around)) { me, all, (typing, half), (firsts, seen), around ->
            val (list, health, pull) = around.list
            ConversationsUiState(
                me = me,
                newMatches = all.filter { it.lastMessage == null },
                conversations = all.filter { it.lastMessage != null },
                typing = typing,
                drafts = half,
                // One's own to someone who is a conversation by now is that conversation.
                firsts = firsts.filter { f -> f.received.isNotEmpty() || all.none { it.peer.id == f.peer.id } },
                seenFirsts = seen,
                loading = all.isEmpty() && !list.readOnce && !list.failed && firsts.isEmpty(),
                refreshing = pull,
                offline = list.offline || health == RealtimeHealth.DEGRADED && list.failed,
                failed = list.failed,
                connection = health,
                pushUnavailable = around.pushUnavailable,
                own = around.own,
                hiddenLikes = around.likes,
                notice = around.notice,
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

    // MARK: - What a row's menu does

    fun setMuted(conversationId: Id, muted: Boolean) = act { sync.setMuted(conversationId, muted).map { } }

    fun unmatch(conversationId: Id) = act { sync.unmatch(conversationId) }

    fun block(peer: PublicUid) = act { sync.block(peer) }

    /** Reports the other person in [conversation]; the newest messages this phone has from them go with it, as from the thread. */
    fun report(conversation: Conversation, reason: ReportReason, details: String?, block: Boolean) = act(reported = block) {
        sync.report(conversation.peer.id, conversation.id, reason, details, evidence(conversation), block).map { }
    }

    /** Reports who wrote [talk]'s first messages: theirs are the evidence, and are declined by it. */
    fun report(talk: FirstTalk, reason: ReportReason, details: String?, block: Boolean) = act(reported = block) {
        val request = talk.received.firstOrNull()
        val sent = if (request != null) {
            sync.requests.report(request, reason, details, block)
        } else {
            sync.report(talk.peer.id, null, reason, details, emptyList(), block).map { }
        }
        if (sent.isSuccess && block) sync.requests.forget(talk.peer.id)
        sent
    }

    fun noticeShown(id: Long) {
        if (notice.value?.id == id) notice.value = null
    }

    private suspend fun evidence(conversation: Conversation): List<Long> {
        val who = sync.account.value ?: return emptyList()
        val theirs = sync.messages.observeNewest(who, conversation.id, EVIDENCE_WINDOW).first()
            .filter { it.senderId == conversation.peer.id && it.kind != MessageKind.Reaction.wire && it.kind != MessageKind.Unsend.wire }
            .mapNotNull { it.serverId }
        // The line the row shows, where the thread itself was never opened on this phone.
        val shown = conversation.lastMessage?.takeIf { it.senderId == conversation.peer.id }?.id?.toLongOrNull()
        return (theirs + listOfNotNull(shown)).distinct().sortedDescending().take(MAX_EVIDENCE).reversed()
    }

    /** One action at a time; [reported]: it was a report, with (true) or without a block, and says so. */
    private fun act(reported: Boolean? = null, block: suspend () -> Result<Unit>) {
        if (acting) return
        acting = true
        viewModelScope.launch {
            val result = try {
                block()
            } finally {
                acting = false
            }
            val id = ++noticeIds
            result
                .onSuccess { if (reported != null) notice.value = ChatNotice.Reported(id, reported) }
                .onFailure { e -> notice.value = ChatNotice.ActionFailed(id, offline = e is ApiError.Network) }
        }
    }

    private companion object {
        const val STOP_AFTER_MS = 5_000L
        const val EVIDENCE_WINDOW = 60
        const val MAX_EVIDENCE = 20
    }
}
