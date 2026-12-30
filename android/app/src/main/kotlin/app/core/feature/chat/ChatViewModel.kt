package app.core.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.cache.ChatMapping
import app.core.cache.SendState
import app.core.common.Clock
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.hints.Beginnings
import app.core.feature.hints.FirstWords
import app.core.feature.hints.ThreadBeginning
import app.core.feature.poem.PoetCouplet
import app.core.media.PickedPhoto
import app.core.media.VoiceCapture
import app.core.media.VoiceEngine
import app.core.media.VoicePlayback
import app.core.model.ChatMedia
import app.core.model.ChatMediaKind
import app.core.model.Conversation
import app.core.model.ConversationSource
import app.core.model.ConversationState
import app.core.model.GifItem
import app.core.model.Id
import app.core.model.MessageCaution
import app.core.model.MessageKind
import app.core.model.MessageMedia
import app.core.model.OwnProfile
import app.core.model.PeerPresence
import app.core.model.ProblemCodes
import app.core.model.ProfileCard
import app.core.model.PublicUid
import app.core.model.ReportReason
import app.core.net.ApiError
import app.core.realtime.RealtimeHealth
import app.core.sync.ChatMessage
import app.core.sync.ChatSync
import app.core.sync.EntitlementRepository
import app.core.sync.OlderRead
import app.core.sync.ThreadRead
import java.io.File
import java.time.Duration
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** Where a message of the account's own is on its way to being seen. */
enum class Delivery { Pending, Failed, Confirm, Sent, Delivered, Read }

/**
 * Whether the line that offers read receipts has a place: the newest own
 * message (not taken back), the one whose meta carries the link, went out
 * («فرستاده شد» or «رسید»). One still on its way or not sent has no link.
 */
internal fun offersReadReceipts(items: List<ChatItem>): Boolean {
    val newestOwn = items.firstOrNull { it is ChatItem.Bubble && it.message.mine && it.unsent == null } as ChatItem.Bubble?
    return newestOwn?.delivery.let { it == Delivery.Sent || it == Delivery.Delivered }
}

/** One row of the transcript, newest first (the list is drawn bottom-up). */
sealed interface ChatItem {
    val key: String

    data class Bubble(
        val message: ChatMessage,
        val delivery: Delivery?,
        /** Emoji reactions on it, one per person; [mine] is the account's own. */
        val reactions: List<String>,
        val mine: String?,
        /** Taken back by its sender, or hidden by moderation: no text is kept. */
        val unsent: Unsent?,
        /** The next older message is from the same person, close in time: the two are one run. */
        val joinsOlder: Boolean,
        /** The next newer message is in the same run: this one is not its newest, so it draws no tail. */
        val joinsNewer: Boolean,
        /** The word of care drawn under it, when one is due ([buildTranscript] decides). */
        val caution: MessageCaution? = null,
        /** For the peer's like note: the reader's own answer or photo it points at ([withLikedQuotes]). */
        val liked: LikedQuote? = null,
    ) : ChatItem {
        override val key: String get() = message.localId
    }

    data class Call(val message: ChatMessage) : ChatItem {
        override val key: String get() = message.localId
    }

    data class Day(val date: LocalDate) : ChatItem {
        override val key: String get() = "day:$date"
    }

    /** Where what waited unread when the thread was opened begins ([withUnread]); [date] is its first message's. */
    data class NewFrom(val count: Int, val date: LocalDate) : ChatItem {
        override val key: String get() = "unread"
    }

    /**
     * The top of a thread: when they matched («۳ روز پیش مچ شدین»). The
     * match day's separator is not drawn under it (m10): the intro places
     * that day already.
     */
    data class Intro(val conversation: Conversation) : ChatItem {
        override val key: String get() = "intro"
    }
}

enum class Unsent { BySender, Removed }

/** Something to say once (a snackbar), then forget. */
sealed interface ChatNotice {
    val id: Long

    data class ActionFailed(override val id: Long, val offline: Boolean) : ChatNotice
    data class Reported(override val id: Long, val blocked: Boolean) : ChatNotice
    data class UnsendFailed(override val id: Long) : ChatNotice
    data class Copied(override val id: Long) : ChatNotice

    /** A voice message could not be fetched or played. */
    data class VoiceFailed(override val id: Long, val offline: Boolean) : ChatNotice

    /** A recording shorter than half a second: not sent. */
    data class RecordingTooShort(override val id: Long) : ChatNotice

    /** The microphone did not open (a call holds it). */
    data class MicrophoneBusy(override val id: Long) : ChatNotice

    /** The microphone's permission was refused: the person can allow it in the phone's settings. */
    data class MicrophoneRefused(override val id: Long) : ChatNotice

    /** The picked photo could not be read (not a picture, or one this phone cannot open): nothing was sent. */
    data class PhotoUnreadable(override val id: Long) : ChatNotice

    /** The plan does not let the account send [kind] here: what was on its way is gone. */
    data class NotInPlan(override val id: Long, val kind: ChatMediaKind) : ChatNotice
}

/** A recording being made: how long it has run and the microphone's level (0..1). */
data class RecordingState(val elapsedMs: Long, val level: Float)

/**
 * What a thread needs to record and play voice messages: the microphone,
 * where a message's sound is, and a fresh player per screen.
 */
class ChatVoice(
    val capture: VoiceCapture,
    val source: suspend (Id, MessageMedia) -> File?,
    val engine: () -> VoiceEngine,
)

/**
 * What a thread needs to send photos: [prepare] turns a picked picture (its
 * content uri, as text) into an outbox file, null when it cannot be read.
 */
class ChatPhotos(val prepare: suspend (String) -> PickedPhoto?)

/** What the thread screen shows. */
data class ChatUiState(
    val me: PublicUid? = null,
    val conversation: Conversation? = null,
    /** The other person now, as last asked: here, or when they were last (nothing while they hide it); null until known. */
    val presence: PeerPresence? = null,
    /** Set in the thread of first messages with someone not matched yet ([FirstChatViewModel]). */
    val first: FirstContact? = null,
    val items: List<ChatItem> = emptyList(),
    /** What waited unread when the thread was opened; null when nothing did. */
    val unread: UnreadAtOpen? = null,
    /** The first read is on its way and nothing is stored. */
    val loading: Boolean = true,
    /** The first read failed and nothing is stored. */
    val loadFailed: Boolean = false,
    val offline: Boolean = false,
    val olderLoading: Boolean = false,
    val olderFailed: Boolean = false,
    /** The server has history before the oldest message loaded. */
    val moreOlder: Boolean = true,
    /** The conversation ended (the server never says why): read-only. */
    val ended: Boolean = false,
    /** Not this account's, or gone: nothing to show. */
    val gone: Boolean = false,
    val typing: Boolean = false,
    /** A message of yours was delivered and the plan has no read receipts: the hint that opens the paywall. */
    val readReceiptsLocked: Boolean = false,
    /** What the plan lets the account send (everything while the entitlements are not known: the server decides). */
    val media: ChatMedia = ChatMedia(),
    val connection: RealtimeHealth = RealtimeHealth.IDLE,
    /** A message the server asked "are you sure?" about, waiting for the answer. */
    val confirm: ChatMessage? = null,
    val profile: ProfileCard? = null,
    val profileLoading: Boolean = false,
    /** Their profile as this phone was shown it before ([KnownCards]); null when it was not. */
    val peerCard: ProfileCard? = null,
    /** The account's own profile as last stored on the phone: what the peer's like notes quote. */
    val own: OwnProfile? = null,
    /** The couplet the two of a match share, at the head of their thread; null until it is read and while the panel keeps it off. */
    val couplet: PoetCouplet? = null,
    /** The other's opening question, and the first words offered over the composer while [starts]. */
    val begins: ThreadBeginning = ThreadBeginning(),
    val busy: Boolean = false,
    /** The conversation was left (unmatched, blocked): the screen closes. */
    val left: Boolean = false,
    val notice: ChatNotice? = null,
) {
    /** Somebody wrote or called here. */
    val spoken: Boolean get() = items.any { it is ChatItem.Bubble || it is ChatItem.Call }

    /** Two who matched, and nobody wrote yet: there is something to begin with. */
    val starts: Boolean
        get() = conversation != null && first == null && !loading && !loadFailed && !ended && !gone && items.any { it is ChatItem.Intro } && !spoken
}

/**
 * One thread, local-first: the newest messages from the cache at once, the
 * server asked only when something may be missing ([ChatSync.openThread]),
 * older pages as the person scrolls back. Sends go through the outbox in the
 * app's scope, so leaving the screen never strands a bubble.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ChatViewModel(
    private val conversationId: Id,
    private val sync: ChatSync,
    private val entitlements: EntitlementRepository,
    private val profiles: suspend (PublicUid) -> ProfileCard,
    private val clock: Clock = Clock.System,
    /** Recording and playing voice messages; null where the phone cannot (previews, tests). */
    private val voice: ChatVoice? = null,
    private val diag: Diag = Diag.Android,
    /** Sending photos; null where the phone cannot (previews, tests). */
    private val photos: ChatPhotos? = null,
    /** The account's own profile as stored on the phone (no request); null when none is. */
    private val ownProfile: suspend () -> OwnProfile? = { null },
    /** Whether the other person is here, or when they last were; null where it cannot be asked (previews, tests). */
    private val presence: (suspend (Id) -> PeerPresence)? = null,
    /** Profiles this phone was shown already, for the start of a thread; none is asked for. */
    private val knownCards: KnownCards = KnownCards(),
    /** Where half a message waits for the next visit. */
    private val drafts: Drafts = Drafts(),
    /** The couplet of these two ([ChatUiState.couplet]). */
    private val couplet: Flow<PoetCouplet?> = flowOf(null),
    /** What the thread begins with ([ChatUiState.begins]); null: with plain first words and no question. */
    private val beginnings: Beginnings? = null,
) : ViewModel() {

    private val window = MutableStateFlow(WINDOW)
    private val ui = MutableStateFlow(ChatUiState())
    private var noticeIds = 0L
    private var opening: Job? = null

    private val account: StateFlow<PublicUid?> = sync.account

    private val conversation: Flow<Conversation?> = account.flatMapLatest { who ->
        if (who == null) flowOf(null) else sync.conversations.observe(who, conversationId)
    }

    private val rows: Flow<List<ChatMessage>> = combine(account, window) { who, limit -> who to limit }.flatMapLatest { (who, limit) ->
        if (who == null) flowOf(emptyList()) else sync.messages.observeNewest(who, conversationId, limit).map { list -> list.map { ChatMessage.of(it, who) } }
    }

    private val marks: Flow<List<ChatMessage>> = account.flatMapLatest { who ->
        if (who == null) flowOf(emptyList()) else sync.messages.observeMarks(who, conversationId).map { list -> list.map { ChatMessage.of(it, who) } }
    }

    private val hiddenCautions: Flow<Set<Long>> = account.flatMapLatest { who ->
        if (who == null) flowOf(emptySet()) else sync.messages.observeHiddenCautions(who)
    }

    val state: StateFlow<ChatUiState> = combine(
        combine(ui, account, conversation) { base, me, c -> Triple(base, me, c) },
        combine(rows, marks, hiddenCautions) { r, m, h -> Triple(r, m, h) },
        combine(sync.typing, sync.health, entitlements.entitlements) { typing, health, ent -> Triple(typing, health, ent) },
    ) { (base, me, conversation), (rows, marks, hidden), (typing, health, ent) ->
        val ended = base.ended || conversation?.state == ConversationState.Ended
        val readReceipts = ent?.features?.readReceipts == true
        val items = withLikedQuotes(
            buildTranscript(
                rows, marks, conversation ?: base.conversation, readReceipts,
                atTop = !base.olderLoading && !base.moreOlder, me = me, hiddenCautions = hidden,
            ),
            base.own,
        )
        val peer = (conversation ?: base.conversation)?.peer?.id
        base.copy(
            me = me,
            conversation = conversation ?: base.conversation,
            peerCard = if (me != null && peer != null) knownCards.of(me, peer) else null,
            items = withUnread(items, base.unread),
            readReceiptsLocked = ent != null && !readReceipts && !ended && offersReadReceipts(items),
            media = ent?.chatMedia ?: ChatMedia(),
            loading = base.loading && rows.isEmpty(),
            loadFailed = base.loadFailed && rows.isEmpty(),
            ended = ended,
            typing = !ended && (typing[conversationId] ?: 0) > clock.nowMillis(),
            connection = health,
            confirm = rows.firstOrNull { it.mine && it.state == SendState.CONFIRM },
        )
    }.stateIn(viewModelScope, SharingStarted.Eagerly, ChatUiState())

    private val player: ThreadVoicePlayer? = voice?.let {
        ThreadVoicePlayer(viewModelScope, it.source, it.engine(), diag, onFailed = { offline -> notify { id -> ChatNotice.VoiceFailed(id, offline) } })
    }

    /** What was typed here before and not sent. */
    val draft: String get() = account.value?.let { drafts.of(it, conversationId) }.orEmpty()

    /** The thread is left with [text] in its composer. */
    fun left(text: String) {
        account.value?.let { drafts.keep(it, conversationId, text) }
    }

    /** The voice message playing (or paused, or being fetched), by its bubble's key. */
    val playback: StateFlow<VoicePlayback?> = player?.state ?: MutableStateFlow(null)

    /** How fast voice messages play; null where the player has one pace and cannot be taken to a place. */
    val pace: StateFlow<Float?> = player?.pace ?: MutableStateFlow(null)

    private val _recording = MutableStateFlow<RecordingState?>(null)

    /** The recording being made, ticking while it runs. */
    val recording: StateFlow<RecordingState?> = _recording.asStateFlow()
    private var recordingTicker: Job? = null

    /** The read of [ownProfile] under way (declared before `init`, which starts the first). */
    private var ownRead: Job? = null

    /** Asks for [presence] while the screen is in front. */
    private var presenceJob: Job? = null

    init {
        viewModelScope.launch { entitlements.ensure() }
        viewModelScope.launch {
            sync.mediaRefused.collect { refusal ->
                if (refusal.conversationId == conversationId) notify { ChatNotice.NotInPlan(it, refusal.kind) }
            }
        }
        readOwn()
        viewModelScope.launch { couplet.collect { theirs -> ui.update { it.copy(couplet = theirs) } } }
        beginnings?.let(::begin)
        // Failed unsends and reactions are not left lying around: the target
        // shows as it was, and the person is told once.
        viewModelScope.launch {
            marks.collect { list ->
                list.filter { it.mine && it.state == SendState.FAILED }.forEach { row ->
                    sync.discard(row.localId)
                    if (row.kind == MessageKind.Unsend) notify { ChatNotice.UnsendFailed(it) }
                }
            }
        }
        open()
    }

    /**
     * How the thread starts while nobody has written in it: which first words
     * are offered is decided once for this visit, the other's question comes
     * when it comes. In a thread that is under way only a question this phone
     * was shown already keeps its place; none is asked for.
     */
    private fun begin(with: Beginnings) {
        ui.update { it.copy(begins = ThreadBeginning(words = FirstWords.None)) }
        val peer = state.map { now -> now.conversation?.peer?.id?.takeIf { now.first == null && !now.loading && !now.ended && !now.gone } to now.starts }
        viewModelScope.launch {
            peer.distinctUntilChanged().flatMapLatest { (who, starts) -> if (who == null) flowOf(null) else with.question(who, asking = starts) }
                .collect { question -> ui.update { it.copy(begins = it.begins.copy(question = question)) } }
        }
        viewModelScope.launch {
            val since = state.first { it.starts }.conversation?.createdAt ?: return@launch
            val words = with.words(conversationId, since)
            // Only a phone that has forgotten their profile needs them, and unsealing takes a moment the row would wait for.
            val before = if (state.value.peerCard == null) with.before(conversationId) else emptyList()
            ui.update { it.copy(begins = it.begins.copy(words = words, before = before)) }
        }
        viewModelScope.launch {
            state.first { it.spoken }
            with.begun(conversationId)
        }
    }

    /** These first [words] were offered here. */
    fun offered(words: List<String>) {
        viewModelScope.launch { beginnings?.offered(conversationId, words) }
    }

    /** Reads what may be missing (see [ChatSync.openThread]); "try again" calls it too. */
    fun open() {
        if (opening?.isActive == true) return
        opening = viewModelScope.launch {
            ui.update { it.copy(loadFailed = false, offline = false) }
            val who = account.value
            val stored = who?.let { sync.conversations.get(it, conversationId) }
            // Read before the thread is seen: from then on nothing in it is unread.
            if (stored != null && stored.unread > 0 && ui.value.unread == null) {
                ui.update { it.copy(unread = UnreadAtOpen(stored.unread, stored.myReadId ?: 0)) }
            }
            if (who != null && stored == null) {
                // Not in the list yet (a match from a push, or the list was
                // never read): one list read finds it, or it is not ours.
                sync.reconcile("open unknown")
                if (sync.conversations.get(who, conversationId) == null) {
                    ui.update { it.copy(loading = false, gone = true) }
                    return@launch
                }
            }
            when (val result = sync.openThread(conversationId)) {
                is ThreadRead.Read, ThreadRead.UpToDate -> ui.update { it.copy(loading = false) }
                ThreadRead.Gone -> ui.update { it.copy(loading = false, gone = true) }
                ThreadRead.Ended -> ui.update { it.copy(loading = false, ended = true) }
                is ThreadRead.Failed -> ui.update { it.copy(loading = false, loadFailed = true, offline = result.offline) }
            }
            val more = who?.let { sync.messages.syncState(it, conversationId)?.hasMoreBefore } ?: false
            ui.update { it.copy(moreOlder = more) }
        }
    }

    /** The screen is resumed (true) or not: receipts and push suppression follow. */
    fun visible(shown: Boolean) {
        sync.setVisible(conversationId, shown)
        if (shown) readOwn()
        presenceJob?.cancel()
        presenceJob = null
        val ask = presence ?: return
        if (!shown) return
        presenceJob = viewModelScope.launch {
            while (isActive) {
                // Not answered: what was known stays.
                runCatchingUnlessCancelled { ask(conversationId) }.onSuccess { now -> ui.update { it.copy(presence = now) } }
                delay(PRESENCE_MS)
            }
        }
    }

    /**
     * The reader's own profile as last stored, for what the peer's like notes
     * point at; read again on each return to the screen, so an edited answer
     * or a newly signed photo link is the one quoted.
     */
    private fun readOwn() {
        if (ownRead?.isActive == true) return
        ownRead = viewModelScope.launch {
            val own = runCatchingUnlessCancelled { ownProfile() }.getOrNull()
            if (own != null) ui.update { it.copy(own = own) }
        }
    }

    override fun onCleared() {
        cancelRecording()
        player?.stop()
        sync.closed(conversationId)
    }

    /** The screen left the front: a recording is thrown away (never sent unseen), what plays pauses. */
    fun background() {
        cancelRecording()
        player?.pause()
    }

    /** The oldest loaded message came into view. */
    fun nearTop(shownRows: Int) {
        val current = state.value
        if (current.olderLoading) return
        if (shownRows >= window.value) {
            // The cache has more: show more of it.
            window.update { it + WINDOW_STEP }
            return
        }
        if (!current.moreOlder || current.olderFailed) return
        ui.update { it.copy(olderLoading = true, olderFailed = false) }
        viewModelScope.launch {
            when (val result = sync.loadOlder(conversationId)) {
                is OlderRead.Read -> {
                    window.update { it + WINDOW_STEP }
                    ui.update { it.copy(olderLoading = false, moreOlder = result.hasMore) }
                }
                OlderRead.NothingMore -> ui.update { it.copy(olderLoading = false, moreOlder = false) }
                is OlderRead.Failed -> ui.update { it.copy(olderLoading = false, olderFailed = true) }
            }
        }
    }

    fun retryOlder() {
        ui.update { it.copy(olderFailed = false) }
        nearTop(0)
    }

    // MARK: - Composing

    fun send(text: String): Boolean {
        val body = text.trim()
        if (body.isEmpty() || state.value.ended || state.value.gone) return false
        viewModelScope.launch { sync.send(conversationId, body) }
        return true
    }

    fun typed() = sync.typed(conversationId)

    // MARK: - Voice

    /** Whether this phone can record here (the microphone's permission is the screen's to ask). */
    val canRecord: Boolean get() = voice != null

    /** Starts a recording; false when it could not (the person is told). */
    fun startRecording(): Boolean {
        val capture = voice?.capture ?: return false
        val now = state.value
        if (now.ended || now.gone || capture.recording) return false
        if (!allowed(ChatMediaKind.Voice)) return false
        player?.stop()
        if (!capture.start(onMaxReached = { finishRecording() })) {
            notify { ChatNotice.MicrophoneBusy(it) }
            return false
        }
        _recording.value = RecordingState(0, 0f)
        recordingTicker = viewModelScope.launch {
            while (isActive) {
                _recording.value = RecordingState(capture.elapsedMs(), capture.level())
                delay(RECORDING_TICK_MS)
            }
        }
        return true
    }

    /** Stops the recording and sends it (through the outbox, as text is). */
    fun finishRecording() {
        val capture = voice?.capture ?: return
        if (!capture.recording) return
        stopTicker()
        val take = capture.stop()
        if (take == null) {
            notify { ChatNotice.RecordingTooShort(it) }
            return
        }
        viewModelScope.launch { sync.sendVoice(conversationId, take.local, take.mime, take.durationMs) }
    }

    fun cancelRecording() {
        voice?.capture?.cancel()
        stopTicker()
    }

    fun microphoneRefused() = notify { ChatNotice.MicrophoneRefused(it) }

    // MARK: - Photos

    /** Whether photos can be sent from here (the picker is the screen's). */
    val canSendPhotos: Boolean get() = photos != null

    /**
     * Sends the picture at [uri] (a picked content uri): scaled and
     * re-encoded on the phone, then through the outbox, as a recording is.
     */
    fun sendPhoto(uri: String, viewOnce: Boolean = false) {
        val prepare = photos?.prepare ?: return
        val now = state.value
        if (now.ended || now.gone) return
        if (!allowed(ChatMediaKind.Photo)) return
        viewModelScope.launch {
            val picked = prepare(uri)
            if (picked == null) {
                notify { ChatNotice.PhotoUnreadable(it) }
                return@launch
            }
            sync.sendPhoto(conversationId, picked.local, picked.mime, picked.width, picked.height, viewOnce)
        }
    }

    /** The recipient's one look at a view-once photo: its short link, or why there is none. */
    suspend fun openViewOnce(message: ChatMessage): ViewOnceOpen {
        val media = message.media ?: return ViewOnceOpen.Gone
        val mediaId = media.id ?: return ViewOnceOpen.Gone
        val messageId = message.serverId?.toString() ?: return ViewOnceOpen.Gone
        if (message.mine || media.opened) return ViewOnceOpen.Used
        if (media.expired) return ViewOnceOpen.Gone
        return sync.openViewOnce(conversationId, messageId, mediaId).fold(
            onSuccess = { ViewOnceOpen.Ready(it.url) },
            onFailure = { failure ->
                val http = failure as? ApiError.Http
                when {
                    http?.code == ProblemCodes.VIEW_ONCE_OPENED -> ViewOnceOpen.Used
                    http?.code == ProblemCodes.VIEW_ONCE_EXPIRED || http?.status == 404 || http?.status == 410 -> ViewOnceOpen.Gone
                    else -> ViewOnceOpen.Failed
                }
            },
        )
    }

    /** Sends [gif] (picked in the GIF sheet) through the outbox, as text is. */
    fun sendGif(gif: GifItem) {
        val now = state.value
        if (now.ended || now.gone) return
        if (!allowed(ChatMediaKind.Gif)) return
        viewModelScope.launch { sync.sendGif(conversationId, gif) }
    }

    /** The server refused [kind] outside a send (the GIF search): the plan is read again and the person told. */
    fun notInPlan(kind: ChatMediaKind) = sync.notInPlan(conversationId, kind)

    /** Whether the plan, as known, lets [kind] be sent; when it does not, the person is told and nothing starts. */
    private fun allowed(kind: ChatMediaKind): Boolean {
        if (state.value.media.allows(kind)) return true
        notify { ChatNotice.NotInPlan(it, kind) }
        return false
    }

    /** Plays [message], or pauses it when it plays. */
    fun togglePlay(message: ChatMessage) {
        val media = message.media ?: return
        if (message.kind != MessageKind.Voice || voice?.capture?.recording == true) return
        player?.toggle(message.localId, conversationId, media)
    }

    /** Takes [message], playing or paused, to the place [to] of its length (0 to 1). */
    fun seekVoice(message: ChatMessage, to: Float) {
        player?.seek(message.localId, to)
    }

    /** What plays now, and next, plays [pace] times as fast. */
    fun voicePace(pace: Float) {
        player?.pace(pace)
    }

    private fun stopTicker() {
        recordingTicker?.cancel()
        recordingTicker = null
        _recording.value = null
    }

    fun retry(message: ChatMessage) = sync.retry(message.localId)

    fun delete(message: ChatMessage) = sync.discard(message.localId)

    fun sendAnyway(message: ChatMessage) = sync.confirmSend(message.localId)

    /** Sets the account's reaction to [message]; the same emoji again takes it back. */
    fun react(message: ChatMessage, emoji: String, current: String?) {
        val target = message.serverId ?: return
        viewModelScope.launch { sync.react(conversationId, target, if (emoji == current) "" else emoji) }
    }

    fun unsend(message: ChatMessage) {
        val target = message.serverId ?: return
        if (!message.mine) return
        viewModelScope.launch { sync.unsend(conversationId, target) }
    }

    fun copied() = notify { ChatNotice.Copied(it) }

    // MARK: - The conversation

    fun setMuted(muted: Boolean) = act { sync.setMuted(conversationId, muted).map { } }

    fun unmatch() = act(leaves = true) { sync.unmatch(conversationId) }

    /** «نه، مشکلی نیست»: the word of care under [message] goes away for good. */
    fun hideCaution(message: ChatMessage) {
        val who = account.value ?: return
        val id = message.serverId ?: return
        viewModelScope.launch { sync.messages.hideCaution(who, id) }
    }

    fun block() {
        val peer = state.value.conversation?.peer?.id ?: return
        act(leaves = true) { sync.block(peer) }
    }

    /**
     * Reports the person, with [message] as the evidence when the report
     * started from one, else the newest messages from them (at most 20).
     */
    fun report(reason: ReportReason, details: String?, block: Boolean, message: ChatMessage?) {
        val peer = state.value.conversation?.peer?.id ?: return
        val ids = message?.serverId?.let { listOf(it) }
            ?: state.value.items.filterIsInstance<ChatItem.Bubble>()
                .map { it.message }
                .filter { !it.mine && it.serverId != null }
                .take(MAX_EVIDENCE)
                .mapNotNull { it.serverId }
                .reversed()
        sendReport(block) { sync.report(peer, conversationId, reason, details, ids, block) }
    }

    /**
     * Reports one of the person's photos ([photoId], from their profile):
     * the photo is the evidence, no messages go with it. As [report]
     * otherwise: with [block], the conversation is left once it went through.
     */
    fun reportPhoto(photoId: Id, reason: ReportReason, details: String?, block: Boolean) {
        val peer = state.value.conversation?.peer?.id ?: return
        sendReport(block) { sync.reportPhoto(peer, photoId, reason, details, block) }
    }

    /** Sends a report; [block] with a success leaves the conversation. */
    private fun sendReport(block: Boolean, send: suspend () -> Result<Id>) {
        ui.update { it.copy(busy = true) }
        viewModelScope.launch {
            val result = send()
            ui.update { it.settled(left = block && result.isSuccess) }
            result
                .onSuccess { notify { id -> ChatNotice.Reported(id, block) } }
                .onFailure { e -> notify { id -> ChatNotice.ActionFailed(id, offline = e is ApiError.Network) } }
        }
    }

    fun openProfile() {
        val peer = state.value.conversation?.peer?.id ?: return
        if (state.value.profileLoading) return
        ui.update { it.copy(profileLoading = true) }
        viewModelScope.launch {
            val card = runCatching { profiles(peer) }
            card.onSuccess { shown -> account.value?.let { me -> knownCards.keep(me, shown) } }
            ui.update { it.copy(profileLoading = false, profile = card.getOrNull()) }
            card.onFailure { e -> notify { id -> ChatNotice.ActionFailed(id, offline = e is ApiError.Network) } }
        }
    }

    fun closeProfile() = ui.update { it.copy(profile = null) }

    fun noticeShown(id: Long) = ui.update { if (it.notice?.id == id) it.copy(notice = null) else it }

    private fun act(leaves: Boolean = false, block: suspend () -> Result<Unit>) {
        if (ui.value.busy) return
        ui.update { it.copy(busy = true) }
        viewModelScope.launch {
            val result = block()
            ui.update { it.settled(left = leaves && result.isSuccess) }
            result.onFailure { e -> notify { id -> ChatNotice.ActionFailed(id, offline = e is ApiError.Network) } }
        }
    }

    /** The state once an action ended: no longer busy; a conversation [left] closes the profile drawn over it too. */
    private fun ChatUiState.settled(left: Boolean) = copy(busy = false, left = left, profile = if (left) null else profile)

    private fun notify(make: (Long) -> ChatNotice) {
        val notice = make(++noticeIds)
        ui.update { it.copy(notice = notice) }
    }

    private companion object {
        const val RECORDING_TICK_MS = 100L
        const val WINDOW = 60
        const val WINDOW_STEP = 50
        const val MAX_EVIDENCE = 20
    }
}

/**
 * The transcript, newest first (the list is drawn bottom-up), from the rows
 * of a thread ([rows], newest first) and the marks on them ([marks]:
 * reactions and unsends).
 *
 * The read mark is shown only with [readReceipts] (the plan's feature):
 * without it a message read by the other person reads "delivered" at most,
 * whatever pointer the phone holds. A day separator follows the oldest
 * message of each day; the introduction closes the top only once nothing
 * older exists ([atTop]).
 */
internal fun buildTranscript(
    rows: List<ChatMessage>,
    marks: List<ChatMessage>,
    conversation: Conversation?,
    readReceipts: Boolean,
    atTop: Boolean,
    me: PublicUid?,
    zone: ZoneId = ZoneId.systemDefault(),
    hiddenCautions: Set<Long> = emptySet(),
): List<ChatItem> {
    // Harsh words are asked about under each such message; money, a link or contact details only under the newest of each.
    // A like note carries its caution as a text does.
    val cautioned = HashSet<MessageCaution>()
    val reactions = HashMap<Long, LinkedHashMap<String, String>>()
    val unsent = HashMap<Long, Unsent>()
    val senderOf = rows.mapNotNull { m -> m.serverId?.let { it to m.senderId } }.toMap()
    for (mark in marks) {
        if (mark.state == SendState.FAILED) continue
        val target = mark.refId ?: continue
        when (mark.kind) {
            MessageKind.Reaction -> {
                val byPerson = reactions.getOrPut(target) { LinkedHashMap() }
                val emoji = mark.body.orEmpty()
                if (emoji.isEmpty()) byPerson.remove(mark.senderId) else byPerson[mark.senderId] = emoji
            }
            MessageKind.Unsend -> {
                val sender = senderOf[target]
                unsent[target] = if (sender == null || sender == mark.senderId) Unsent.BySender else Unsent.Removed
            }
            else -> Unit
        }
    }
    val peerRead = ChatMapping.idOf(conversation?.peerReadId)?.takeIf { readReceipts } ?: 0
    val peerDelivered = maxOf(ChatMapping.idOf(conversation?.peerDeliveredId) ?: 0, peerRead)
    val out = ArrayList<ChatItem>(rows.size + 8)
    for ((i, m) in rows.withIndex()) {
        val older = rows.getOrNull(i + 1)
        val newer = rows.getOrNull(i - 1)
        val day = m.at.atZone(zone).toLocalDate()
        if (m.kind == MessageKind.Call) {
            out += ChatItem.Call(m)
        } else {
            val id = m.serverId
            val delivery = if (!m.mine) null else when (m.state) {
                SendState.PENDING -> Delivery.Pending
                SendState.FAILED -> Delivery.Failed
                SendState.CONFIRM -> Delivery.Confirm
                SendState.SENT -> when {
                    id != null && id <= peerRead -> Delivery.Read
                    id != null && id <= peerDelivered -> Delivery.Delivered
                    else -> Delivery.Sent
                }
            }
            val people = id?.let { reactions[it] }.orEmpty()
            val gone = id?.let { unsent[it] }
            val caution = m.caution?.takeIf { c ->
                !m.mine && (m.kind == MessageKind.Text || m.kind == MessageKind.LikeNote) && id != null && gone == null && id !in hiddenCautions &&
                    c != MessageCaution.Unknown && (c == MessageCaution.Harsh || cautioned.add(c))
            }
            out += ChatItem.Bubble(
                message = m,
                delivery = delivery,
                reactions = people.values.toList(),
                mine = me?.let { people[it] },
                unsent = gone,
                joinsOlder = older != null && joins(m, older, zone),
                joinsNewer = newer != null && joins(newer, m, zone),
                caution = caution,
            )
        }
        val olderDay = older?.at?.atZone(zone)?.toLocalDate()
        if (olderDay != day) out += ChatItem.Day(day)
    }
    if (atTop && conversation != null) {
        val matchDay = conversation.createdAt.atZone(zone).toLocalDate()
        // «۳ روز پیش مچ شدین» says the day; a thread begun by a request says none, so it keeps its date.
        val introNamesDay = conversation.source != ConversationSource.Request
        if (introNamesDay && (out.lastOrNull() as? ChatItem.Day)?.date == matchDay) out.removeAt(out.lastIndex)
        out += ChatItem.Intro(conversation)
    }
    return out
}

/** Two neighbours drawn as one run: same person, same kind of bubble, within a few minutes of the same day. */
private fun joins(newer: ChatMessage, older: ChatMessage, zone: ZoneId): Boolean =
    newer.senderId == older.senderId &&
        older.kind != MessageKind.Call && newer.kind != MessageKind.Call &&
        Duration.between(older.at, newer.at).abs().toMinutes() < RUN_MINUTES &&
        older.at.atZone(zone).toLocalDate() == newer.at.atZone(zone).toLocalDate()

private const val RUN_MINUTES = 5L

/** How often an open thread asks when they were last here. */
internal const val PRESENCE_MS = 60_000L
