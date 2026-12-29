package app.core.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.cache.SendState
import app.core.model.Conversation
import app.core.model.ConversationPeer
import app.core.model.ConversationSource
import app.core.model.ConversationState
import app.core.model.Entitlements
import app.core.model.Id
import app.core.model.MessageKind
import app.core.model.MessageRequest
import app.core.model.PeerPresence
import app.core.model.ProblemCodes
import app.core.model.ProfileCard
import app.core.model.PublicUid
import app.core.model.ReportReason
import app.core.model.RequestBox
import app.core.model.RequestStatus
import app.core.model.RequestText
import app.core.net.ApiError
import app.core.sync.ChatErrors
import app.core.sync.ChatMessage
import app.core.sync.ChatSync
import app.core.sync.EntitlementRepository
import app.core.sync.FirstTalk
import app.core.sync.MessageRequestsRepository
import app.core.sync.OutgoingFirst
import app.core.sync.RequestSendResult
import app.core.sync.firstTalks
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * What is particular to a thread of first messages, with someone not matched
 * yet: [theirs], they wrote and an answer accepts; else the account wrote,
 * and [left] is how many more it can send now (null: no limit, or not known).
 */
data class FirstContact(
    val theirs: Boolean,
    val left: Int? = null,
    /** The request holds all the texts it may: the next waits for their answer. */
    val full: Boolean = false,
)

/**
 * The thread with someone not matched yet, by who they are ([peerId]) or,
 * from a notification, by the request that came ([requestId]). It looks and
 * writes like any other thread. An answer to theirs accepts it; once a
 * conversation with them exists, [opened] names it and the screen moves there.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class FirstChatViewModel(
    peerId: PublicUid?,
    private val requestId: Id?,
    private val sync: ChatSync,
    private val entitlements: EntitlementRepository,
    private val profiles: suspend (PublicUid) -> ProfileCard,
) : ViewModel() {

    private val peer = MutableStateFlow(peerId)
    private val ui = MutableStateFlow(ChatUiState())
    private val seenTalk = MutableStateFlow<FirstTalk?>(null)
    private var noticeIds = 0L
    private var shown = false
    private var leaving = false

    private val _outOfMessages = Channel<Unit>(Channel.CONFLATED)

    /** Today's first messages and the pack are used up: the packs are offered. */
    val outOfMessages: Flow<Unit> = _outOfMessages.receiveAsFlow()

    private val _seenRequests = Channel<List<Id>>(Channel.CONFLATED)

    /** The requests on screen: their notifications go. */
    val seenRequests: Flow<List<Id>> = _seenRequests.receiveAsFlow()

    private val _opened = Channel<Id>(Channel.CONFLATED)

    /** The conversation this became. */
    val opened: Flow<Id> = _opened.receiveAsFlow()

    private val talk: Flow<FirstTalk?> = combine(peer, sync.requests.inbox, sync.requests.sent) { who, inbox, sent ->
        firstTalks(inbox.items.filter { it.peer.id == who }, sent.items.filter { it.peer.id == who }).firstOrNull()
    }

    private val conversation: Flow<Conversation?> = combine(sync.account, peer) { me, who -> me to who }.flatMapLatest { (me, who) ->
        if (me == null || who == null) flowOf(null)
        else combine(sync.conversations.observeList(me), flowOf(who)) { list, id -> list.firstOrNull { it.peer.id == id } }
    }

    private val writing = combine(sync.requests.outgoing, sync.requests.localIds, sync.hiddenCautionKeys) { out, ids, hidden -> Triple(out, ids, hidden) }

    val state: StateFlow<ChatUiState> = combine(
        combine(ui, talk, seenTalk) { base, now, before -> base to (now ?: before) },
        writing,
        combine(sync.account, sync.health, entitlements.entitlements) { me, health, ent -> Triple(me, health, ent) },
    ) { (base, talk), (outgoing, localIds, hidden), (me, health, ent) ->
        if (talk == null || me == null) return@combine base.copy(me = me, connection = health)
        val rows = firstRows(talk, outgoing.filter { it.peer == talk.peer.id }, localIds, me)
        val put = rows.mapNotNull { m -> m.serverId?.takeIf { CautionKeys.request(it.toString()) in hidden } }.toSet()
        val conversation = asConversation(talk)
        base.copy(
            me = me,
            conversation = conversation,
            items = buildTranscript(rows, emptyList(), conversation, readReceipts = false, atTop = false, me = me, hiddenCautions = put),
            presence = PeerPresence(talk.peer.online, talk.peer.lastSeenAt),
            loading = false,
            loadFailed = false,
            gone = false,
            moreOlder = false,
            connection = health,
            first = FirstContact(
                theirs = talk.received.isNotEmpty(),
                left = messagesLeft(ent),
                full = talk.received.isEmpty() &&
                    talk.written.any { it.status == RequestStatus.Pending && it.lines.size >= MessageRequestsRepository.MAX_TEXTS },
            ),
        )
    }.stateIn(viewModelScope, SharingStarted.Eagerly, ChatUiState())

    init {
        viewModelScope.launch { entitlements.refresh() }
        viewModelScope.launch { talk.collect { now -> if (now != null) { seenTalk.value = now; markSeen(now) } } }
        viewModelScope.launch {
            // Theirs still waiting keeps this thread, whatever else there is with them: its answer is given here.
            combine(conversation, talk) { c, t -> c?.takeIf { t == null || t.received.isEmpty() } }.collect { if (it != null && !leaving) _opened.trySend(it.id) }
        }
        viewModelScope.launch {
            var out = emptySet<String>()
            sync.requests.outgoing.collect { list ->
                val mine = list.filter { it.peer == peer.value }
                val refused = mine.filter { it.failed is RequestSendResult.OutOfQuota }.mapTo(HashSet()) { it.localId }
                if ((refused - out).isNotEmpty()) _outOfMessages.trySend(Unit)
                out = refused
            }
        }
        viewModelScope.launch {
            // What is left moves with every text sent.
            sync.requests.localIds.collect { if (it.isNotEmpty()) entitlements.refresh() }
        }
        open()
    }

    private var opening: Job? = null
    private var watching: Job? = null
    private var onScreen = emptySet<Id>()

    /** Reads both boxes again: who they are now, when they were last here, and what they wrote. */
    fun open() {
        opening = viewModelScope.launch {
            ui.update { it.copy(loadFailed = false, offline = false, loading = true) }
            read(RequestBox.Inbox)
            if (peer.value == null) peer.value = sync.requests.seek(RequestBox.Inbox) { it.id == requestId }?.peer?.id
            read(RequestBox.Sent)
            // Further down than the first page of either box.
            peer.value?.let { who ->
                if (talk.first() == null) sync.requests.seek(RequestBox.Inbox) { it.peer.id == who } ?: sync.requests.seek(RequestBox.Sent) { it.peer.id == who }
            }
            val inbox = sync.requests.inbox.value
            val sent = sync.requests.sent.value
            // A person looked for further down and not reached is not a person gone.
            val failed = inbox.failed || sent.failed || (talk.first() == null && (inbox.moreFailed || sent.moreFailed))
            ui.update { it.copy(loading = false, loadFailed = failed, offline = inbox.offline, gone = !failed && talk.first() == null) }
        }
    }

    /** Reads [which] from its top, and down to theirs when that is where it is. */
    private suspend fun read(which: RequestBox) {
        sync.requests.refresh(which)
        val who = peer.value ?: return
        val box = (if (which == RequestBox.Inbox) sync.requests.inbox else sync.requests.sent).value
        if (box.items.any { it.peer.id == who && it.id in box.stale }) sync.requests.seek(which) { it.peer.id == who }
    }

    fun visible(value: Boolean) {
        shown = value
        watching?.cancel()
        if (!value) {
            sync.setFirstsVisible(onScreen, shown = false)
            return
        }
        seenTalk.value?.let(::markSeen)
        watching = viewModelScope.launch {
            // What came while nobody listened; then, as in any thread, when they were last here.
            if (opening?.isActive != true) {
                read(RequestBox.Inbox)
                read(RequestBox.Sent)
            }
            while (isActive) {
                delay(PRESENCE_MS)
                read(if (seenTalk.value?.received.isNullOrEmpty()) RequestBox.Sent else RequestBox.Inbox)
            }
        }
    }

    private fun markSeen(talk: FirstTalk) {
        if (!shown || talk.received.isEmpty()) return
        onScreen = talk.received.mapTo(HashSet()) { it.id }
        sync.setFirstsVisible(onScreen, shown = true)
        sync.firstsSeen(talk.received.flatMap { r -> r.lines.map { it.id } })
        _seenRequests.trySend(talk.received.map { it.id })
    }

    /** Sends [text], or false when it stays in the field: the packs are offered, or their answer comes first. */
    fun send(text: String): Boolean {
        val who = peer.value ?: return false
        val first = state.value.first ?: return false
        if (text.isBlank() || ui.value.busy) return false
        if (!first.theirs) {
            if (first.full) return false
            if (first.left == 0) {
                _outOfMessages.trySend(Unit)
                return false
            }
        }
        sync.writeFirst(who, text)
        return true
    }

    fun retry(message: ChatMessage) = sync.retryFirst(message.localId)

    fun delete(message: ChatMessage) = sync.requests.discard(message.localId)

    fun accept() {
        val who = peer.value ?: return
        act { sync.acceptFirsts(who).map { } }
    }

    fun decline() = leaveAfter { talk -> each(talk.received) { sync.requests.decline(it.id) } }

    fun withdraw() = leaveAfter { talk -> each(talk.written) { sync.requests.withdraw(it.id) } }

    fun block() = leaveAfter { talk -> sync.block(talk.peer.id) }

    fun report(reason: ReportReason, details: String?, block: Boolean) {
        val talk = seenTalk.value ?: return
        val request = talk.received.firstOrNull()
        if (ui.value.busy) return
        // Reporting theirs declines it (its texts are the evidence), so the thread is over either way.
        val leaves = block || request != null
        leaving = leaves
        ui.update { it.copy(busy = true) }
        viewModelScope.launch {
            val sent = if (request != null) {
                sync.requests.report(request, reason, details, block)
            } else {
                sync.report(talk.peer.id, null, reason, details, emptyList(), block).map { }
            }
            if (sent.isSuccess && block) sync.requests.forget(talk.peer.id)
            settle(sent, leaves)
            sent.onSuccess { notify { ChatNotice.Reported(it, block) } }
        }
    }

    fun reportPhoto(photoId: Id, reason: ReportReason, details: String?, block: Boolean) {
        val talk = seenTalk.value ?: return
        if (ui.value.busy) return
        leaving = block
        ui.update { it.copy(busy = true) }
        viewModelScope.launch {
            val sent = sync.reportPhoto(talk.peer.id, photoId, reason, details, block).map { }
            settle(sent, block)
            sent.onSuccess { notify { ChatNotice.Reported(it, block) } }
        }
    }

    fun openProfile() {
        val who = peer.value ?: return
        if (ui.value.profileLoading) return
        ui.update { it.copy(profileLoading = true) }
        viewModelScope.launch {
            val card = runCatching { profiles(who) }
            ui.update { it.copy(profileLoading = false, profile = card.getOrNull()) }
            card.onFailure { e -> notify { ChatNotice.ActionFailed(it, offline = e is ApiError.Network) } }
        }
    }

    fun closeProfile() = ui.update { it.copy(profile = null) }

    fun copied() = notify { ChatNotice.Copied(it) }

    fun hideCaution(message: ChatMessage) {
        message.serverId?.let { sync.hideCaution(CautionKeys.request(it.toString())) }
    }

    fun noticeShown(id: Long) = ui.update { if (it.notice?.id == id) it.copy(notice = null) else it }

    private suspend fun each(requests: List<MessageRequest>, one: suspend (MessageRequest) -> Result<Unit>): Result<Unit> {
        for (request in requests) one(request).onFailure { return Result.failure(it) }
        return Result.success(Unit)
    }

    private fun leaveAfter(block: suspend (FirstTalk) -> Result<Unit>) {
        val talk = seenTalk.value ?: return
        if (ui.value.busy) return
        leaving = true
        act(leaves = true) { block(talk) }
    }

    private fun act(leaves: Boolean = false, block: suspend () -> Result<Unit>) {
        if (ui.value.busy) return
        ui.update { it.copy(busy = true) }
        viewModelScope.launch { settle(block(), leaves) }
    }

    private fun settle(result: Result<Unit>, leaves: Boolean) {
        val left = leaves && result.isSuccess
        if (left) peer.value?.let(sync.requests::abandon) else leaving = false
        ui.update { it.copy(busy = false, left = left, profile = if (left) null else it.profile) }
        result.onFailure { e -> notify { ChatNotice.ActionFailed(it, offline = e is ApiError.Network) } }
    }

    private fun notify(make: (Long) -> ChatNotice) {
        val notice = make(++noticeIds)
        ui.update { it.copy(notice = notice) }
    }
}

/** How many first messages the account can send now: today's and the wallet's; null when unlimited or not known. */
internal fun messagesLeft(ent: Entitlements?): Int? {
    val dm = ent?.quotas?.dm ?: return null
    return if (dm.unlimited) null else dm.left + ent.wallet.dm
}

/** The thread's header and rules, as a conversation would have them. */
private fun asConversation(talk: FirstTalk) = Conversation(
    id = talk.peer.id,
    peer = ConversationPeer(talk.peer.id, talk.peer.name, talk.peer.photo, talk.peer.verified, online = talk.peer.online),
    state = ConversationState.Active,
    source = ConversationSource.Request,
    createdAt = (talk.received + talk.written).minOf { it.at },
)

/**
 * Every text both ways and what was written here, newest first. What is on
 * its way is never older than what was sent (the phone's clock may be behind
 * the server's); what was not sent stays where it was written, in its day.
 */
internal fun firstRows(talk: FirstTalk, outgoing: List<OutgoingFirst>, localIds: Map<Id, String>, me: PublicUid): List<ChatMessage> {
    fun row(text: RequestText, mine: Boolean) = ChatMessage(
        localId = localIds[text.id] ?: "r:${text.id}", serverId = text.id.toLongOrNull(), clientId = null, conversationId = talk.peer.id,
        senderId = if (mine) me else talk.peer.id, mine = mine, kind = MessageKind.Text, body = text.body, refId = null, media = null, call = null,
        at = text.at, state = SendState.SENT, errorCode = null, caution = if (mine) null else text.caution,
    )
    val sent = talk.received.flatMap { r -> r.lines.map { row(it, mine = false) } } + talk.written.flatMap { r -> r.lines.map { row(it, mine = true) } }
    // Sent already, and still leaving the list of what is on its way: once, as the sent one.
    val known = sent.mapTo(HashSet()) { it.localId }
    val newest = sent.maxOfOrNull { it.at }
    val waiting = outgoing.filter { it.localId !in known }.map { item ->
        ChatMessage(
            localId = item.localId, serverId = null, clientId = item.localId, conversationId = talk.peer.id, senderId = me, mine = true,
            kind = MessageKind.Text, body = item.body, refId = null, media = null, call = null,
            at = if (item.failed == null && newest != null && item.at < newest) newest else item.at,
            state = if (item.failed == null) SendState.PENDING else SendState.FAILED, errorCode = item.failed?.let(::failureCode),
        )
    }
    return (waiting.reversed() + sent).sortedByDescending { it.at }
}

private fun failureCode(result: RequestSendResult): String = when (result) {
    is RequestSendResult.OutOfQuota -> ProblemCodes.QUOTA_EXCEEDED
    RequestSendResult.Full -> ProblemCodes.LIMIT_REACHED
    is RequestSendResult.TooMany -> ProblemCodes.RATE_LIMITED
    RequestSendResult.Refused -> ProblemCodes.TEXT_REFUSED
    RequestSendResult.Unavailable -> ProblemCodes.NOT_FOUND
    is RequestSendResult.Failed -> if (result.offline) ChatErrors.NETWORK else ChatErrors.OTHER
    else -> ChatErrors.OTHER
}
