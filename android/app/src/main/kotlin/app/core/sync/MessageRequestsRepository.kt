package app.core.sync

import app.core.common.Clock
import app.core.common.Diag
import app.core.model.Conversation
import app.core.model.Id
import app.core.model.IncomingRequest
import app.core.model.Message
import app.core.model.MessageRequest
import app.core.model.PeerSummary
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.model.ReportContext
import app.core.model.ReportReason
import app.core.model.ReportRequest
import app.core.model.RequestBox
import app.core.model.RequestStatus
import app.core.model.RequestText
import app.core.model.SentRequest
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.util.UUID

/** One box of message requests as a screen shows it. */
data class RequestsBox(
    val items: List<MessageRequest> = emptyList(),
    /** Read at least once in this process. */
    val loaded: Boolean = false,
    val loading: Boolean = false,
    val failed: Boolean = false,
    val offline: Boolean = false,
    /** Where the rest of the box starts (the server's `nextCursor`); null at its end. */
    val nextCursor: String? = null,
    val loadingMore: Boolean = false,
    /** The last read of more failed; the rest stays at [nextCursor]. */
    val moreFailed: Boolean = false,
    /**
     * The last read of more went [MessageRequestsRepository.MAX_PAGES] pages
     * without a request to show (every one of their senders is hidden): the
     * rest waits for the person to ask, instead of reading on unasked.
     */
    val moreHidden: Boolean = false,
    /** Requests kept from an earlier read, below what the last one reached: read again, or dropped, on the way down. */
    val stale: Set<Id> = emptySet(),
)

/** What sending a message request came to. */
sealed interface RequestSendResult {
    data class Sent(val request: SentRequest) : RequestSendResult

    /** A pending one to that person already exists (or a recent one was declined: the same answer). */
    data object AlreadySent : RequestSendResult

    /** They matched in the meantime: write in the conversation instead. */
    data object AlreadyMatched : RequestSendResult

    /** Today's free requests, the week's gift and the wallet are used up (`quota_exceeded`, feature `dm`); [canBuy]: more can be bought. */
    data class OutOfQuota(val resetsAt: Instant?, val canBuy: Boolean) : RequestSendResult

    /** The day's hard cap is reached, whatever is left to spend (`rate_limited`): again in [retryAfterSeconds]. */
    data class TooMany(val retryAfterSeconds: Long?) : RequestSendResult

    /** The request holds as many texts as one may: the next waits for their answer (`limit_reached`). */
    data object Full : RequestSendResult

    /** The text was refused by the server's rules. */
    data object Refused : RequestSendResult

    /** That profile is not available (never says why). */
    data object Unavailable : RequestSendResult

    data class Failed(val offline: Boolean) : RequestSendResult
}

/** A first message written here and not on the server yet: on its way, or not sent ([failed] says why). */
data class OutgoingFirst(
    val localId: String,
    val peer: PublicUid,
    val body: String,
    val at: Instant,
    val failed: RequestSendResult? = null,
    /** The request it was sent to join; null for a first message. A retry goes to the same one. */
    val requestId: Id? = null,
)

/** The first messages between the account and [peer], whichever way, not a conversation yet. */
data class FirstTalk(
    val peer: PeerSummary,
    val received: List<MessageRequest>,
    val written: List<MessageRequest>,
) {
    private val newestReceived get() = received.flatMap { it.lines }.maxByOrNull { it.at }
    private val newestWritten get() = written.flatMap { it.lines }.maxByOrNull { it.at }

    /** The newest text is the account's own. */
    val lastIsMine: Boolean get() {
        val theirs = newestReceived ?: return true
        return newestWritten?.let { it.at > theirs.at } ?: false
    }

    val last: RequestText get() = checkNotNull(if (lastIsMine) newestWritten else newestReceived)

    /** How many of theirs were not looked at yet ([seen]: keys of [ChatSync.seenFirsts]). */
    fun unread(seen: Set<String>): Int = received.sumOf { request -> request.lines.count { firstSeenKey(it.id) !in seen } }
}

/** [inbox] and [sent] by person, the newest text first. */
fun firstTalks(inbox: List<MessageRequest>, sent: List<MessageRequest>): List<FirstTalk> {
    val received = inbox.groupBy { it.peer.id }
    val written = sent.groupBy { it.peer.id }
    return (received.keys + written.keys).map { id ->
        val theirs = received[id].orEmpty()
        val mine = written[id].orEmpty()
        FirstTalk((theirs.firstOrNull() ?: mine.first()).peer, theirs, mine)
    }.sortedByDescending { it.last.at }
}

/** The key a text of theirs is kept under once it was looked at. */
internal fun firstSeenKey(textId: Id): String = "first-seen:$textId"

/**
 * Message requests: a first message to someone the account has not matched,
 * which the recipient accepts (it becomes a conversation), declines (the
 * sender is never told) or reports.
 *
 * Kept in memory for the process: the inbox is read the first time the chat
 * list shows it, realtime adds what arrives after, and a pull refreshes it.
 * The rest of a box comes a page at a time from the end of the list
 * ([loadMore]). The server pages over the requests it scanned, so a page can
 * be short, or empty, with more after it (a hidden sender is left out of it):
 * one read follows the cursor until a page has something to show, the box
 * ends, or [MAX_PAGES] pages were read.
 */
class MessageRequestsRepository(
    private val api: ServerApi,
    private val clock: Clock = Clock.System,
    private val newClientId: () -> String = { UUID.randomUUID().toString() },
    private val diag: Diag = Diag.Android,
) {
    private val lock = Mutex()
    private val _inbox = MutableStateFlow(RequestsBox())
    private val _sent = MutableStateFlow(RequestsBox())
    val inbox: StateFlow<RequestsBox> = _inbox.asStateFlow()
    val sent: StateFlow<RequestsBox> = _sent.asStateFlow()

    private val _outgoing = MutableStateFlow<List<OutgoingFirst>>(emptyList())
    private val _localIds = MutableStateFlow<Map<Id, String>>(emptyMap())

    /** What was written here and is not on the server yet, oldest first; kept while the process lives. */
    val outgoing: StateFlow<List<OutgoingFirst>> = _outgoing.asStateFlow()

    /** Texts sent from here, by server id: the id their bubble had before, so it stays the same bubble. */
    val localIds: StateFlow<Map<Id, String>> = _localIds.asStateFlow()

    /** One text at a time, in the order they were written. */
    private val delivering = Mutex()

    private fun box(which: RequestBox) = if (which == RequestBox.Inbox) _inbox else _sent

    /** Reads [which] once per process (and again on [refresh]). */
    suspend fun ensure(which: RequestBox) {
        if (!box(which).value.loaded && !box(which).value.loading) refresh(which)
    }

    /**
     * Reads [which] from its top again. What was read further down stays (an
     * open thread may be one of those), and so does what was sent or heard
     * while the answer was on its way: the answer may be older than that.
     */
    suspend fun refresh(which: RequestBox) = lock.withLock {
        val flow = box(which)
        val before = flow.value.items.associateBy { it.id }
        flow.update { it.copy(loading = true, failed = false, offline = false) }
        try {
            val read = pages(which, from = null)
            flow.update { box ->
                val items = merged(box.items, before, read)
                val answered = read.items.mapTo(HashSet()) { it.id }
                val stale = items.filter { it === before[it.id] && it.id !in answered }.mapTo(HashSet()) { it.id }
                RequestsBox(items, loaded = true, nextCursor = read.next, moreHidden = read.hidden, stale = stale)
            }
        } catch (e: CancellationException) {
            flow.update { it.copy(loading = false) }
            throw e
        } catch (e: ApiError) {
            diag.info(AREA, "requests (${which.wire}) not read: ${e.code ?: e.javaClass.simpleName}")
            flow.update { it.copy(loading = false, failed = true, offline = e is ApiError.Network) }
        }
    }

    private fun merged(now: List<MessageRequest>, before: Map<Id, MessageRequest>, read: PagesRead): List<MessageRequest> {
        val gone = before.keys - now.mapTo(HashSet()) { it.id }
        val answered = read.items.associateBy { it.id }
        val meanwhile = now.filter { it !== before[it.id] && it.texts.size >= (answered[it.id]?.texts?.size ?: 0) }
        val top = read.items.filter { r -> r.id !in gone && meanwhile.none { it.id == r.id } }
        val end = read.items.lastOrNull()?.id?.toLongOrNull()
        val further = if (read.next == null || end == null) emptyList()
        else now.filter { r -> r.id !in answered && r !in meanwhile && (r.id.toLongOrNull() ?: end) < end }
        return meanwhile + top + further
    }

    /**
     * The first request of [which] that [match]es, reading on down the box
     * while it is not there or only from an earlier read, up to
     * [SEEK_READS] times.
     */
    suspend fun seek(which: RequestBox, match: (MessageRequest) -> Boolean): MessageRequest? {
        repeat(SEEK_READS) {
            val now = box(which).value
            now.items.firstOrNull { it.id !in now.stale && match(it) }?.let { return it }
            if (box(which).value.nextCursor == null) return null
            loadMore(which)
            if (box(which).value.moreFailed) return null
        }
        return box(which).value.items.firstOrNull(match)
    }

    /**
     * The next part of [which], from where the last read stopped; nothing when
     * the box ended, or when [seen] (the cursor the screen asked from) is no
     * longer where it stands (a second ask for the same part, or a refresh).
     */
    suspend fun loadMore(which: RequestBox, seen: String? = null) = lock.withLock {
        val flow = box(which)
        val from = flow.value.nextCursor ?: return@withLock
        if (seen != null && seen != from) return@withLock
        flow.update { it.copy(loadingMore = true, moreFailed = false) }
        try {
            val read = pages(which, from)
            flow.update { box ->
                // Already shown (realtime puts new ones on top): not twice.
                val known = box.items.mapTo(HashSet()) { it.id }
                val answered = read.items.associateBy { it.id }
                val end = read.items.lastOrNull()?.id?.toLongOrNull()
                // Kept from an earlier read and passed now: as the answer has it, or gone when it has not.
                val passed = box.stale.filterTo(HashSet()) { read.next == null || (end != null && (it.toLongOrNull() ?: end) >= end) }
                box.copy(
                    items = box.items.mapNotNull { item ->
                        val fresh = answered[item.id]
                        when {
                            fresh != null && fresh.texts.size >= item.texts.size -> fresh
                            item.id in passed && fresh == null -> null
                            else -> item
                        }
                    } + read.items.filterNot { it.id in known },
                    stale = box.stale - passed,
                    nextCursor = read.next,
                    loadingMore = false,
                    moreHidden = read.hidden,
                )
            }
        } catch (e: CancellationException) {
            flow.update { it.copy(loadingMore = false) }
            throw e
        } catch (e: ApiError) {
            diag.info(AREA, "more requests (${which.wire}) not read: ${e.code ?: e.javaClass.simpleName}")
            flow.update { it.copy(loadingMore = false, moreFailed = true) }
        }
    }

    private class PagesRead(val items: List<MessageRequest>, val next: String?, val hidden: Boolean)

    /**
     * Pages of [which] from [from] until one shows something, the box ends or
     * [MAX_PAGES] were read. A cursor the server hands back unchanged ends
     * the box (it would only ever read the same page again).
     */
    private suspend fun pages(which: RequestBox, from: String?): PagesRead {
        val items = ArrayList<MessageRequest>()
        var cursor = from
        var reads = 0
        while (true) {
            val page = api.messageRequests(which, cursor)
            reads++
            items += page.items.filter { it.status in shown(which) }
            val next = page.nextCursor?.takeIf { it != cursor }
            if (next == null || items.isNotEmpty() || reads >= MAX_PAGES) {
                return PagesRead(items, next, hidden = items.isEmpty() && next != null)
            }
            cursor = next
        }
    }

    /**
     * What a box shows: the inbox what waits for an answer; the sent box
     * also what went unanswered (the server shows a declined request to its
     * sender as pending, then as expired, never as declined).
     */
    private fun shown(which: RequestBox): Set<RequestStatus> =
        if (which == RequestBox.Inbox) setOf(RequestStatus.Pending) else setOf(RequestStatus.Pending, RequestStatus.Expired)

    /**
     * A request between this account and [peer] became a conversation
     * (`conversation` with reason `accepted`, on either side or on another
     * phone). Its [first] message (the request's text, from its sender) says
     * which: the inbox's request when [peer] sent it, the sent box's when this
     * account did. A request the other way stays: the server keeps it
     * pending, and accepting it adds its text to the same conversation.
     * Without a first message to tell, both boxes drop [peer]'s requests.
     */
    fun onAccepted(peer: PublicUid, first: Message? = null) {
        val which = when (first?.senderId) {
            null -> null
            peer -> _inbox
            else -> _sent
        }
        if (which == null) {
            _inbox.update { box -> box.copy(items = box.items.filterNot { it.peer.id == peer }) }
            _sent.update { box -> box.copy(items = box.items.filterNot { it.peer.id == peer }) }
            return
        }
        which.update { box ->
            val theirs = box.items.filter { it.peer.id == peer }
            // The one with that text when there is one; else every request of that direction with them.
            val accepted = theirs.filter { r -> r.lines.any { it.body == first?.body } }.ifEmpty { theirs }.mapTo(HashSet()) { it.id }
            box.copy(items = box.items.filterNot { it.id in accepted })
        }
    }

    /** A request that just arrived over realtime, or came again with one more text: it is the newest now. */
    fun onRealtime(request: IncomingRequest) {
        val item = MessageRequest(request.id, request.from, request.body, RequestStatus.Pending, request.at, request.caution, request.texts)
        _inbox.update { box ->
            // Two events out of order: the one with more texts stands.
            if (box.items.any { it.id == item.id && it.texts.size > item.texts.size }) box
            else box.copy(stale = box.stale - item.id, items = listOf(item.seenAs(box.items)) + box.items.filterNot { it.id == item.id })
        }
    }

    /** Only the boxes carry when they were last here: an answer or an event without it leaves what was known. */
    private fun MessageRequest.seenAs(known: List<MessageRequest>): MessageRequest {
        if (peer.online || peer.lastSeenAt != null) return this
        val was = known.firstOrNull { it.id == id }?.peer ?: return this
        return copy(peer = peer.copy(online = was.online, lastSeenAt = was.lastSeenAt))
    }

    /** Nothing more of [peer] here (a block). */
    fun forget(peer: PublicUid) {
        _inbox.update { box -> box.copy(items = box.items.filterNot { it.peer.id == peer }) }
        _sent.update { box -> box.copy(items = box.items.filterNot { it.peer.id == peer }) }
        _outgoing.update { list -> list.filterNot { it.peer == peer } }
    }

    // MARK: - Writing

    /** Puts [body] to [peer] on its way; [deliver] takes it there. */
    fun write(peer: PublicUid, body: String): String {
        val id = newClientId()
        _outgoing.update { it + OutgoingFirst(id, peer, body.trim(), Instant.ofEpochMilli(clock.nowMillis())) }
        return id
    }

    /** Sends the text written as [localId]; what it came to, null when it is gone (sent already, or taken back). */
    suspend fun deliver(localId: String): RequestSendResult? = delivering.withLock {
        val item = _outgoing.value.firstOrNull { it.localId == localId } ?: return@withLock null
        mark(localId, null)
        send(item.peer, item.body, clientId = localId, bubble = localId, joined = item.requestId).also { result ->
            if (result is RequestSendResult.Sent) discard(localId) else mark(localId, result)
        }
    }

    fun discard(localId: String) { take(localId) }

    /** Drops what was written to [peer] and not sent: they were turned down, or the message taken back. */
    fun abandon(peer: PublicUid) = _outgoing.update { list -> list.filterNot { it.peer == peer } }

    /** Drops the account's own requests to [peer]: they are in a conversation by now. */
    fun settled(peer: PublicUid) = _sent.update { box -> box.copy(items = box.items.filterNot { it.peer.id == peer }) }

    /** Takes the text written as [localId] out of here; false when something else had already. */
    fun take(localId: String): Boolean =
        _outgoing.getAndUpdate { list -> list.filterNot { it.localId == localId } }.any { it.localId == localId }

    fun mark(localId: String, failed: RequestSendResult?) =
        _outgoing.update { list -> list.map { if (it.localId == localId) it.copy(failed = failed) else it } }

    private fun drop(which: RequestBox, id: Id) {
        box(which).update { it.copy(items = it.items.filterNot { r -> r.id == id }) }
    }

    /** Accepts: the request becomes a conversation (its body is the first message). */
    suspend fun accept(id: Id): Result<Conversation> = attempt {
        api.acceptMessageRequest(id).also { drop(RequestBox.Inbox, id) }
    }.onFailure { if ((it as? ApiError.Http)?.status == 404) drop(RequestBox.Inbox, id) }

    /** Declines; the sender is never told. */
    suspend fun decline(id: Id): Result<Unit> = attempt {
        api.declineMessageRequest(id)
        drop(RequestBox.Inbox, id)
    }.onFailure { if ((it as? ApiError.Http)?.status == 404) drop(RequestBox.Inbox, id) }

    /** The sender takes it back. */
    suspend fun withdraw(id: Id): Result<Unit> = attempt {
        api.withdrawMessageRequest(id)
        drop(RequestBox.Sent, id)
    }.onFailure { if ((it as? ApiError.Http)?.status == 404) drop(RequestBox.Sent, id) }

    /**
     * Reports the sender for this request (with a block when [block]), then
     * declines it so it leaves the inbox. The request's text is the evidence;
     * there is no conversation to point at.
     */
    suspend fun report(request: MessageRequest, reason: ReportReason, details: String?, block: Boolean): Result<Unit> = attempt {
        api.report(
            ReportRequest(
                target = request.peer.id,
                context = ReportContext.Chat,
                reason = reason,
                details = details?.takeIf { it.isNotBlank() },
                block = block,
            ),
        )
        runCatching { api.declineMessageRequest(request.id) }
        drop(RequestBox.Inbox, request.id)
    }

    /** The account's own request to [peer] that still waits. */
    private fun waiting(peer: PublicUid): MessageRequest? =
        _sent.value.items.firstOrNull { it.peer.id == peer && it.status == RequestStatus.Pending }

    /**
     * Writes to [to]: a first message, or one more text in the one that waits
     * for their answer. One client id per text the person writes.
     */
    suspend fun send(to: PublicUid, body: String, clientId: String = newClientId()): RequestSendResult = send(to, body, clientId, bubble = null, joined = null)

    private suspend fun send(to: PublicUid, body: String, clientId: String, bubble: String?, joined: Id?): RequestSendResult {
        // Sent before, maybe: only the request it went to knows, whatever became of it since.
        (joined ?: waiting(to)?.id)?.let { return join(bubble, it, body, clientId) }
        val first = post(bubble) { api.sendMessageRequest(to, body.trim(), clientId) }
        if (first != RequestSendResult.AlreadySent) return first
        // One waits that this phone has not read (written on another phone, or before this start).
        refresh(RequestBox.Sent)
        val known = seek(RequestBox.Sent) { it.peer.id == to && it.status == RequestStatus.Pending } ?: return first
        return join(bubble, known.id, body, clientId)
    }

    private suspend fun join(bubble: String?, requestId: Id, body: String, clientId: String): RequestSendResult {
        _outgoing.update { list -> list.map { if (it.localId == bubble) it.copy(requestId = requestId) else it } }
        val result = post(bubble) { api.addRequestText(requestId, body.trim(), clientId) }
        // That request is over without it: the next try starts afresh.
        if (result == RequestSendResult.Unavailable) _outgoing.update { list -> list.map { if (it.localId == bubble) it.copy(requestId = null) else it } }
        return result
    }

    private suspend fun post(bubble: String?, call: suspend () -> SentRequest): RequestSendResult =
        try {
            val sent = call()
            if (bubble != null) _localIds.update { it + ((sent.texts.lastOrNull()?.id ?: sent.id) to bubble) }
            _sent.update { box ->
                // Over already (a text sent again after they accepted): it is in the conversation, not here.
                val item = listOf(MessageRequest(sent.id, sent.to, sent.body, sent.status, sent.at, texts = sent.texts).seenAs(box.items))
                box.copy(stale = box.stale - sent.id, items = item.filter { it.status in shown(RequestBox.Sent) } + box.items.filterNot { it.id == sent.id })
            }
            RequestSendResult.Sent(sent)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError.Http) {
            when {
                e.code == ProblemCodes.ALREADY_REQUESTED -> RequestSendResult.AlreadySent
                e.code == ProblemCodes.ALREADY_MATCHED -> RequestSendResult.AlreadyMatched
                e.code == ProblemCodes.QUOTA_EXCEEDED -> RequestSendResult.OutOfQuota(e.problem.resetsAt, e.problem.canBuy == true)
                e.code == ProblemCodes.LIMIT_REACHED -> RequestSendResult.Full
                e.status == 429 -> RequestSendResult.TooMany(e.problem.retryAfterSeconds)
                e.code == ProblemCodes.TEXT_REFUSED || e.code == ProblemCodes.MESSAGE_REFUSED || e.code == ProblemCodes.FIELD_INVALID ->
                    RequestSendResult.Refused
                e.status == 404 -> RequestSendResult.Unavailable
                else -> RequestSendResult.Failed(offline = false)
            }
        } catch (e: ApiError) {
            RequestSendResult.Failed(offline = e is ApiError.Network)
        }

    /** Another account signed in, or nobody. */
    fun clear() {
        _inbox.value = RequestsBox()
        _sent.value = RequestsBox()
        _outgoing.value = emptyList()
        _localIds.value = emptyMap()
    }

    private suspend fun <T> attempt(block: suspend () -> T): Result<T> =
        try {
            Result.success(block())
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            Result.failure(e)
        }

    companion object {
        private const val AREA = "Requests"

        /** The texts one request may hold (the server's rule: its first and nine more). */
        const val MAX_TEXTS = 10

        /** Pages one read follows past empty ones before it waits to be asked. */
        const val MAX_PAGES = 5

        /** Reads one search down a box makes at most. */
        const val SEEK_READS = 10
    }
}
