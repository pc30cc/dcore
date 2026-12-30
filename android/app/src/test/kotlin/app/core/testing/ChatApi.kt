package app.core.testing

import app.core.model.AuthUser
import app.core.model.AccountStatus
import app.core.model.ChatMediaLink
import app.core.model.ChatMediaTicket
import app.core.model.ChatMediaUploadRequest
import app.core.model.Conversation
import app.core.model.ConversationPeer
import app.core.model.ConversationSource
import app.core.model.ConversationState
import app.core.model.ConversationsPage
import app.core.model.DeviceUpdate
import app.core.model.Id
import app.core.model.Message
import app.core.model.MessageKind
import app.core.model.MessageMedia
import app.core.model.MessagesPage
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.model.ReadCursors
import app.core.model.ReceiptsRequest
import app.core.model.PeerSummary
import app.core.model.RequestStatus
import app.core.model.SendMessageRequest
import app.core.model.SentMessage
import app.core.model.SentRequest
import app.core.model.UploadTarget
import app.core.net.ApiError
import app.core.net.ApiEvent
import app.core.net.Fetched
import app.core.net.ServerApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import java.lang.reflect.Proxy
import java.time.Instant

/** A [ServerApi] whose every route throws: what a fake does not override, a test must not call. */
fun unsupportedApi(): ServerApi = Proxy.newProxyInstance(ServerApi::class.java.classLoader, arrayOf(ServerApi::class.java)) { _, method, _ ->
    throw UnsupportedOperationException("not in this fake: ${method.name}")
} as ServerApi

/**
 * The chat routes, in memory, with a request log: threads with messages,
 * the server's `syncCursor` held back on demand (write-behind lag), and
 * scripted failures.
 */
class ChatApi(val me: String = ME) : ServerApi by unsupportedApi() {

    override val events: Flow<ApiEvent> = emptyFlow()
    override suspend fun hasSession(): Boolean = true
    override suspend fun sessionUser(): AuthUser = AuthUser(me, AccountStatus.Active, 30)

    val log = mutableListOf<String>()
    val threads = linkedMapOf<Id, MutableList<Message>>()
    val conversations = linkedMapOf<Id, Conversation>()
    var listChanged = true

    /**
     * Messages still in the server's write-behind (a batch held by a slow
     * worker): not in any page yet, and the pages' `syncCursor` stays below
     * the oldest of them, as the server's watermark does.
     */
    val held = mutableSetOf<Long>()

    /** Thrown by the next message read (then cleared). */
    var nextReadError: ApiError? = null

    /** Thrown by every send while set. */
    var sendError: ApiError? = null

    /** The next send is made on the server, and its answer is lost on the way back. */
    var loseNextAnswer = false

    /** The `X-Write-Lag-Ms` every page reports. */
    var writeLagMs: Long? = null

    /** The server's clock, for the messages a send makes. */
    var now: () -> Instant = { Instant.parse("2026-11-06T10:00:00Z") }
    val sent = mutableListOf<SendMessageRequest>()
    val receipts = mutableListOf<Pair<Id, ReceiptsRequest>>()

    /** Thrown by the next receipts, one each (a 429 for one sent too soon, a 404 for an ended conversation). */
    val receiptErrors = ArrayDeque<ApiError>()
    val devices = mutableListOf<DeviceUpdate>()
    var typing = 0
    private var nextId = 2_000_000_000_000_000_000L
    private val byClientId = mutableMapOf<String, Message>()

    fun conversation(id: Id, last: Message? = null, unread: Int = 0, peer: String = PEER) = Conversation(
        id = id,
        peer = ConversationPeer(peer, "Negar"),
        state = ConversationState.Active,
        source = ConversationSource.Like,
        createdAt = Instant.parse("2026-11-01T10:00:00Z"),
        lastMessage = last,
        unread = unread,
    ).also { conversations[id] = it }

    fun message(conversationId: Id, id: Long, from: String = PEER, body: String = "m$id", kind: MessageKind = MessageKind.Text, refId: Id? = null) =
        Message(id.toString(), conversationId, from, kind = kind, body = body, refId = refId, at = Instant.parse("2026-11-06T09:00:00Z").plusSeconds(id % 100_000))

    /** Adds [count] messages from the peer to [conversationId], ids from [first] up. */
    fun fill(conversationId: Id, first: Long, count: Int): List<Message> {
        val list = threads.getOrPut(conversationId) { mutableListOf() }
        val added = (0 until count).map { message(conversationId, first + it) }
        list += added
        list.sortBy { it.id.toLong() }
        conversations[conversationId]?.let { conversations[conversationId] = it.copy(lastMessage = list.lastOrNull()) }
        return added
    }

    private fun page(conversationId: Id, items: List<Message>, hasMore: Boolean): MessagesPage {
        val newest = items.maxOfOrNull { it.id.toLong() }
        val watermark = held.minOrNull()?.minus(1)
        val sync = when {
            newest == null -> null
            watermark == null -> newest
            else -> minOf(newest, watermark)
        }
        // History rows carry no client id: only a send's answer and its realtime copy do.
        return MessagesPage(items.map { it.copy(clientId = null) }, hasMore, syncCursor = sync?.toString(), readCursors = ReadCursors(), writeLagMs = writeLagMs)
    }

    private fun readable(conversationId: Id): List<Message> {
        nextReadError?.let {
            nextReadError = null
            throw it
        }
        if (conversationId !in threads && conversationId !in conversations) throw ApiError.Http(404, Problem.of(404, "not_found"))
        return threads[conversationId].orEmpty().filter { it.id.toLong() !in held }
    }

    override suspend fun messagesBefore(conversationId: Id, before: Id?, limit: Int): MessagesPage {
        log += "before:$conversationId:${before ?: "-"}"
        val all = readable(conversationId).filter { before == null || it.id.toLong() < before.toLong() }
        val items = all.takeLast(limit)
        return page(conversationId, items, hasMore = all.size > items.size)
    }

    override suspend fun messagesAfter(conversationId: Id, after: Id, limit: Int): MessagesPage {
        log += "after:$conversationId:$after"
        val all = readable(conversationId).filter { it.id.toLong() > after.toLong() }
        val items = all.take(limit)
        return page(conversationId, items, hasMore = all.size > items.size)
    }

    override suspend fun sendMessage(conversationId: Id, request: SendMessageRequest): SentMessage {
        log += "send:$conversationId"
        sent += request
        sendError?.let { throw it }
        byClientId[request.clientId]?.let { return SentMessage(it, replayed = true) }
        // A voice or photo message names its upload; the server answers with the recording's id, type and
        // length, or the photo's id, type, size and blurhash.
        val media = request.mediaId?.let {
            if (request.kind == MessageKind.Image && request.viewOnce == true) {
                // A view-once photo has no size or blurhash.
                MessageMedia(id = it, mime = "image/webp", viewOnce = true)
            } else if (request.kind == MessageKind.Image) {
                MessageMedia(id = it, mime = "image/webp", w = 800, h = 1600, blurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj")
            } else {
                MessageMedia(id = it, mime = "audio/mp4", durationMs = voiceLengths[it])
            }
        }
        val message = Message((nextId++).toString(), conversationId, me, request.clientId, request.kind, request.body, request.refId, media = media, at = now())
        byClientId[request.clientId] = message
        threads.getOrPut(conversationId) { mutableListOf() } += message
        if (loseNextAnswer) {
            loseNextAnswer = false
            throw ApiError.Network(java.io.IOException("answer lost"))
        }
        return SentMessage(message, replayed = false)
    }

    /** Recordings' lengths by media id, from their tickets. */
    val voiceLengths = mutableMapOf<Id, Long>()
    val mediaRequests = mutableListOf<ChatMediaUploadRequest>()

    /** Thrown by every ticket while set. */
    var mediaError: ApiError? = null
    private var nextMediaId = 1_287_390_234_923_417_850L

    override suspend fun startChatMedia(conversationId: Id, request: ChatMediaUploadRequest): ChatMediaTicket {
        log += "media:$conversationId"
        mediaRequests += request
        mediaError?.let { throw it }
        val id = (nextMediaId++).toString()
        request.durationMs?.let { voiceLengths[id] = it }
        return ChatMediaTicket(id, UploadTarget(url = "https://storage.example.com/m/$conversationId/$id?X-Amz-Signature=put", headers = mapOf("Content-Type" to request.mime)))
    }

    override suspend fun chatMediaLink(conversationId: Id, mediaId: Id): ChatMediaLink {
        log += "media-link:$mediaId"
        mediaError?.let { throw it }
        return ChatMediaLink("https://storage.example.com/m/$conversationId/$mediaId?X-Amz-Signature=get", null)
    }

    /** View-once photos opened (by media id), and those past their window. */
    val viewOnceOpened = mutableSetOf<Id>()
    val viewOnceExpired = mutableSetOf<Id>()

    override suspend fun openViewOnce(conversationId: Id, mediaId: Id): ChatMediaLink {
        log += "open:$mediaId"
        mediaError?.let { throw it }
        if (mediaId in viewOnceExpired) throw ApiError.Http(410, Problem.of(410, "view_once_expired"))
        if (!viewOnceOpened.add(mediaId)) throw ApiError.Http(410, Problem.of(410, "view_once_opened"))
        return ChatMediaLink("https://storage.example.com/vo/$conversationId/$mediaId?X-Amz-Signature=get", null)
    }

    /** The server's records of sends ran out (`idem:msg` lives 15 minutes): a client id is new to it again. */
    fun forgetSendRecords() = byClientId.clear()

    /**
     * Requests from the peer whose conversation already exists (one each way, the other one accepted first):
     * request id to (conversation, its text). Accepting one adds the text to that conversation, read by the
     * one who accepted, and answers (201) with it.
     */
    val acceptInto = mutableMapOf<Id, Pair<Id, String>>()

    /** Client ids of first messages the server wrote though its answer was lost: it knows them again. */
    val writtenFirsts = mutableSetOf<String>()

    /** Only to someone already in a conversation, which the server refuses unless it wrote that very one before. */
    override suspend fun sendMessageRequest(to: PublicUid, body: String, clientId: String): SentRequest {
        log += "request:$to"
        check(conversations.values.any { it.peer.id == to }) { "no conversation with $to" }
        if (clientId in writtenFirsts) return SentRequest("1287390234923440077", PeerSummary(to, "Negar"), body, RequestStatus.Accepted, now())
        throw ApiError.Http(409, Problem.of(409, ProblemCodes.ALREADY_MATCHED))
    }

    override suspend fun acceptMessageRequest(requestId: Id): Conversation {
        log += "accept:$requestId"
        val (conversationId, body) = acceptInto.remove(requestId) ?: throw ApiError.Http(404, Problem.of(404, "not_found"))
        val list = threads.getOrPut(conversationId) { mutableListOf() }
        val id = (list.maxOfOrNull { it.id.toLong() } ?: 1_000L) + 1
        val first = message(conversationId, id, body = body)
        list += first
        val conversation = conversations.getValue(conversationId).copy(lastMessage = first, unread = 0, myReadId = first.id)
        conversations[conversationId] = conversation
        listChanged = true
        return conversation
    }

    override suspend fun sendReceipts(conversationId: Id, receipts: ReceiptsRequest) {
        log += "receipts:$conversationId"
        receiptErrors.removeFirstOrNull()?.let { throw it }
        this.receipts += conversationId to receipts
    }

    override suspend fun sendTyping(conversationId: Id) {
        log += "typing:$conversationId"
        typing++
    }

    override suspend fun conversations(cursor: String?, limit: Int): Fetched<ConversationsPage> {
        log += "conversations"
        val page = ConversationsPage(conversations.values.toList(), null)
        val changed = listChanged
        listChanged = false
        return Fetched(page, changed)
    }

    override suspend fun unmatch(conversationId: Id) {
        log += "unmatch:$conversationId"
        conversations.remove(conversationId)
        listChanged = true
    }

    override suspend fun updateDevice(update: DeviceUpdate) {
        log += "devices.current"
        devices += update
    }

    companion object {
        const val ME = "aaaaaaaaaaaaa"
        const val PEER = "cn5wy6l3naf5b"
    }
}
