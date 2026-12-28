package app.core.sync

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.Message
import app.core.model.IncomingRequest
import app.core.model.MessageRequest
import app.core.model.MessageRequestsPage
import app.core.model.PeerSummary
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.model.RequestBox
import app.core.model.RequestStatus
import app.core.model.RequestText
import app.core.model.SentRequest
import app.core.model.Wire
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

/**
 * Message requests as the server answers them: which statuses each box
 * shows, the refusals of a send (the day's cap, the quota, a spent client
 * id) and an accept heard over realtime.
 */
class MessageRequestsRepositoryTest {

    private val at = Instant.parse("2026-11-06T09:14:03.120Z")
    private fun peer(id: PublicUid) = PeerSummary(id, "N")
    private fun request(id: String, peer: PublicUid, status: RequestStatus) = MessageRequest(id, peer(peer), "hi", status, at)

    private class Api(private val pages: Map<RequestBox, MessageRequestsPage>) : ServerApi by unsupportedApi() {
        var sendError: ApiError? = null
        val clientIds = mutableListOf<String>()

        override suspend fun messageRequests(box: RequestBox, cursor: String?): MessageRequestsPage = pages.getValue(box)

        override suspend fun sendMessageRequest(to: PublicUid, body: String, clientId: String): SentRequest {
            clientIds += clientId
            sendError?.let { throw it }
            return SentRequest("1287390234923440099", PeerSummary(to, "N"), body, RequestStatus.Pending, Instant.parse("2026-11-06T09:14:03.120Z"))
        }
    }

    private fun repository(api: ServerApi): MessageRequestsRepository {
        var ids = 0
        return MessageRequestsRepository(api, FakeClock(), newClientId = { "c-${++ids}" }, diag = Diag.Silent)
    }

    /** The server's own example of a problem, from the shared fixtures. */
    private fun serverProblem(name: String): Problem {
        val file = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
            .map { File(it, "server/packages/shared/fixtures/v1/$name.json") }
            .first { it.isFile }
        val text = file.readText()
        val status = Wire.json.parseToJsonElement(text).jsonObject.getValue("status").jsonPrimitive.int
        return Problem.parse(status, text)
    }

    @Test
    fun theSentBoxKeepsWhatWentUnansweredAndTheInboxOnlyWhatWaits() = runTest {
        val api = Api(
            mapOf(
                RequestBox.Inbox to MessageRequestsPage(
                    listOf(request("1", "aaaaaaaaaaaab", RequestStatus.Pending), request("2", "aaaaaaaaaaaac", RequestStatus.Expired)),
                    null,
                ),
                RequestBox.Sent to MessageRequestsPage(
                    listOf(
                        request("3", "aaaaaaaaaaaad", RequestStatus.Pending),
                        // A decline reads as pending to its sender, then as expired: both shown, neither as declined.
                        request("4", "aaaaaaaaaaaae", RequestStatus.Expired),
                        request("5", "aaaaaaaaaaaaf", RequestStatus.Accepted),
                        request("6", "aaaaaaaaaaaag", RequestStatus.Withdrawn),
                    ),
                    null,
                ),
            ),
        )
        val repo = repository(api)
        repo.refresh(RequestBox.Inbox)
        repo.refresh(RequestBox.Sent)
        assertEquals(listOf("1"), repo.inbox.value.items.map { it.id })
        assertEquals(listOf("3", "4"), repo.sent.value.items.map { it.id })
        assertEquals(RequestStatus.Expired, repo.sent.value.items.last().status)
    }

    @Test
    fun theStatusExpiredIsKnownOnTheWire() {
        val decoded = Wire.json.decodeFromString(
            MessageRequest.serializer(),
            """{"id":"1","peer":{"id":"aaaaaaaaaaaab","name":"N","photo":null,"verified":false},"body":"hi","status":"expired","at":"2026-11-06T09:14:03.120Z"}""",
        )
        assertEquals(RequestStatus.Expired, decoded.status)
    }

    @Test
    fun theDaysCapAndTheQuotaAreTwoDifferentAnswers() = runTest {
        val api = Api(mapOf(RequestBox.Sent to MessageRequestsPage(emptyList(), null)))
        val repo = repository(api)

        api.sendError = ApiError.Http(429, serverProblem("problem-quota"))
        assertEquals(RequestSendResult.OutOfQuota(Instant.parse("2026-11-07T00:00:00.000Z"), canBuy = true), repo.send("aaaaaaaaaaaab", "hi"))

        api.sendError = ApiError.Http(429, serverProblem("problem-rate-limited"))
        assertEquals(RequestSendResult.TooMany(42), repo.send("aaaaaaaaaaaab", "hi"))

        // A client id the server holds for a request to someone else: this attempt failed, the next one has a new id.
        api.sendError = ApiError.Http(409, Problem.of(409, ProblemCodes.CONFLICT))
        assertEquals(RequestSendResult.Failed(offline = false), repo.send("aaaaaaaaaaaab", "hi"))
        api.sendError = null
        assertTrue(repo.send("aaaaaaaaaaaab", "hi") is RequestSendResult.Sent)
        assertEquals(listOf("c-1", "c-2", "c-3", "c-4"), api.clientIds)

        api.sendError = ApiError.Http(409, Problem.of(409, ProblemCodes.ALREADY_REQUESTED))
        // One waits, says the server, and its box shows none: nothing to add to.
        assertEquals(RequestSendResult.AlreadySent, repo.send("aaaaaaaaaaaac", "hi"))
    }

    @Test
    fun aSecondTextGoesIntoTheRequestThatWaits() = runTest {
        val them = "aaaaaaaaaaaab"
        val added = mutableListOf<Pair<String, String>>()
        val api = object : ServerApi by unsupportedApi() {
            var error: ApiError? = null
            override suspend fun sendMessageRequest(to: PublicUid, body: String, clientId: String) =
                SentRequest("50", PeerSummary(to, "N"), body, RequestStatus.Pending, at)

            override suspend fun addRequestText(requestId: String, body: String, clientId: String): SentRequest {
                error?.let { throw it }
                added += requestId to body
                val texts = added.mapIndexed { i, (_, b) -> RequestText("6$i", b, at = at.plusSeconds(i + 1L)) }
                return SentRequest("50", PeerSummary(them, "N"), "hi", RequestStatus.Pending, at, texts)
            }
        }
        val repo = repository(api)
        val one = repo.write(them, "hi")
        val two = repo.write(them, "are you there?")
        assertTrue(repo.deliver(one) is RequestSendResult.Sent)
        assertTrue(repo.deliver(two) is RequestSendResult.Sent)
        assertEquals(listOf("50" to "are you there?"), added)
        assertEquals(listOf("hi", "are you there?"), repo.sent.value.items.single().lines.map { it.body })
        assertTrue(repo.outgoing.value.isEmpty())
        // Each bubble stays the bubble it was.
        assertEquals(mapOf("50" to one, "60" to two), repo.localIds.value)

        // Full: it stays here, not sent, and can be sent again or put away.
        api.error = ApiError.Http(429, Problem.of(429, ProblemCodes.LIMIT_REACHED))
        val three = repo.write(them, "hello?")
        assertEquals(RequestSendResult.Full, repo.deliver(three))
        assertEquals(RequestSendResult.Full, repo.outgoing.value.single().failed)
        repo.discard(three)
        assertTrue(repo.outgoing.value.isEmpty())
    }

    @Test
    fun aRequestHeardAgainWithOneMoreTextIsTheNewest() = runTest {
        val repo = repository(Api(emptyMap()))
        fun heard(id: String, peer: PublicUid, texts: List<RequestText> = emptyList()) =
            IncomingRequest(id, PeerSummary(peer, "N"), "hi", at, texts = texts)
        val more = RequestText("9", "more", at = at.plusSeconds(60))
        repo.onRealtime(heard("1", "aaaaaaaaaaaab"))
        repo.onRealtime(heard("2", "aaaaaaaaaaaac"))
        repo.onRealtime(heard("1", "aaaaaaaaaaaab", listOf(more)))
        assertEquals(listOf("1", "2"), repo.inbox.value.items.map { it.id })
        // The first event, late: the text already here stays.
        repo.onRealtime(heard("1", "aaaaaaaaaaaab"))
        assertEquals(listOf("hi", "more"), repo.inbox.value.items.first().lines.map { it.body })
        val talk = firstTalks(repo.inbox.value.items, emptyList()).first()
        assertEquals("more", talk.last.body)
        assertEquals(1, talk.unread(setOf(firstSeenKey("1"))))
    }

    @Test
    fun anAcceptHeardOverRealtimeEmptiesBothBoxesForThatPerson() = runTest {
        val api = Api(
            mapOf(
                RequestBox.Inbox to MessageRequestsPage(listOf(request("1", "aaaaaaaaaaaab", RequestStatus.Pending)), null),
                RequestBox.Sent to MessageRequestsPage(
                    listOf(request("2", "aaaaaaaaaaaab", RequestStatus.Pending), request("3", "aaaaaaaaaaaac", RequestStatus.Pending)),
                    null,
                ),
            ),
        )
        val repo = repository(api)
        repo.refresh(RequestBox.Inbox)
        repo.refresh(RequestBox.Sent)
        repo.onAccepted("aaaaaaaaaaaab")
        assertTrue(repo.inbox.value.items.isEmpty())
        assertEquals(listOf("3"), repo.sent.value.items.map { it.id })
    }

    @Test
    fun anAcceptWhoseFirstMessageNamesItsDirectionLeavesTheRequestTheOtherWay() = runTest {
        val them = "aaaaaaaaaaaab"
        val api = Api(
            mapOf(
                RequestBox.Inbox to MessageRequestsPage(listOf(request("1", them, RequestStatus.Pending).copy(body = "Hi from them")), null),
                RequestBox.Sent to MessageRequestsPage(listOf(request("2", them, RequestStatus.Pending).copy(body = "Hi from me")), null),
            ),
        )
        val repo = repository(api)
        repo.refresh(RequestBox.Inbox)
        repo.refresh(RequestBox.Sent)
        // This account's request was accepted (its text is the first message, sent by this account).
        repo.onAccepted(them, Message("1001", "c1", ME, body = "Hi from me", at = at))
        assertEquals(emptyList<String>(), repo.sent.value.items.map { it.id })
        assertEquals("theirs stays pending, as the server keeps it", listOf("1"), repo.inbox.value.items.map { it.id })
        // Then theirs, into the same conversation.
        repo.onAccepted(them, Message("1002", "c1", them, body = "Hi from them", at = at))
        assertTrue(repo.inbox.value.items.isEmpty())
    }

    /** A box served a page per cursor, with a log of the cursors asked. */
    private class PagedApi(private val pages: Map<String?, MessageRequestsPage>) : ServerApi by unsupportedApi() {
        val asked = mutableListOf<String?>()
        var error: ApiError? = null

        override suspend fun messageRequests(box: RequestBox, cursor: String?): MessageRequestsPage {
            asked += cursor
            error?.let { throw it }
            return pages.getValue(cursor)
        }
    }

    private fun page(vararg ids: String, next: String?) =
        MessageRequestsPage(ids.map { request(it, "aaaaaaaaaaaab", RequestStatus.Pending) }, next)

    @Test
    fun shortAndEmptyPagesWithACursorAreFollowedUntilOneHasSomethingToShow() = runTest {
        val api = PagedApi(
            mapOf(
                null to page(next = "c1"),
                // Only a request the inbox does not list (an expired one): nothing to show either.
                "c1" to MessageRequestsPage(listOf(request("9", "aaaaaaaaaaaac", RequestStatus.Expired)), "c2"),
                "c2" to page("1", next = "c3"),
                "c3" to page("2", "3", next = null),
            ),
        )
        val repo = repository(api)
        repo.refresh(RequestBox.Inbox)
        assertEquals(listOf(null, "c1", "c2"), api.asked)
        assertEquals(listOf("1"), repo.inbox.value.items.map { it.id })
        assertEquals("c3", repo.inbox.value.nextCursor)
        assertFalse(repo.inbox.value.moreHidden)

        repo.loadMore(RequestBox.Inbox)
        assertEquals(listOf("1", "2", "3"), repo.inbox.value.items.map { it.id })
        assertNull("the end of the box", repo.inbox.value.nextCursor)
        repo.loadMore(RequestBox.Inbox)
        assertEquals("nothing more is asked at the end", 4, api.asked.size)
    }

    @Test
    fun aReadFollowsAtMostFivePagesOfHiddenSendersThenWaitsToBeAsked() = runTest {
        val api = PagedApi((0 until 12).associate { i -> (if (i == 0) null else "c$i") to page(next = "c${i + 1}") })
        val repo = repository(api)
        repo.refresh(RequestBox.Inbox)
        assertEquals(MessageRequestsRepository.MAX_PAGES, api.asked.size)
        assertTrue(repo.inbox.value.items.isEmpty())
        assertEquals("c5", repo.inbox.value.nextCursor)
        assertTrue("the screen offers more instead of reading on", repo.inbox.value.moreHidden)

        repo.loadMore(RequestBox.Inbox)
        assertEquals(2 * MessageRequestsRepository.MAX_PAGES, api.asked.size)
        assertEquals("c10", repo.inbox.value.nextCursor)
    }

    @Test
    fun aFailedReadOfMoreKeepsWhatIsShownAndWhereTheRestStarts() = runTest {
        val api = PagedApi(mapOf(null to page("1", next = "c1"), "c1" to page("2", next = null)))
        val repo = repository(api)
        repo.refresh(RequestBox.Inbox)
        api.error = ApiError.Network(java.io.IOException("down"))
        repo.loadMore(RequestBox.Inbox)
        assertEquals(listOf("1"), repo.inbox.value.items.map { it.id })
        assertEquals("c1", repo.inbox.value.nextCursor)
        assertTrue(repo.inbox.value.moreFailed)
        assertFalse(repo.inbox.value.loadingMore)

        api.error = null
        repo.loadMore(RequestBox.Inbox)
        assertEquals(listOf("1", "2"), repo.inbox.value.items.map { it.id })
        assertFalse(repo.inbox.value.moreFailed)
    }

    @Test
    fun aSecondAskForThePartAlreadyReadAndARepeatedCursorReadNothingTwice() = runTest {
        val api = PagedApi(mapOf(null to page("1", next = "c1"), "c1" to page("2", next = "c1")))
        val repo = repository(api)
        repo.refresh(RequestBox.Inbox)
        repo.loadMore(RequestBox.Inbox, seen = "c1")
        assertEquals(listOf("1", "2"), repo.inbox.value.items.map { it.id })
        assertNull("a cursor handed back unchanged ends the box", repo.inbox.value.nextCursor)
        repo.loadMore(RequestBox.Inbox, seen = "c1")
        assertEquals(listOf(null, "c1"), api.asked)
    }

    @Test
    fun aRequestAlreadyShownIsNotRepeatedByALaterPage() = runTest {
        val api = PagedApi(mapOf(null to page("1", next = "c1"), "c1" to page("2", "3", next = null)))
        val repo = repository(api)
        repo.refresh(RequestBox.Inbox)
        // It arrived over realtime meanwhile, at the top.
        repo.onRealtime(app.core.model.IncomingRequest("3", peer("aaaaaaaaaaaab"), "hi", at))
        repo.loadMore(RequestBox.Inbox)
        assertEquals(listOf("3", "1", "2"), repo.inbox.value.items.map { it.id })
    }

    @Test
    fun aRefreshKeepsWhatWasReadFurtherDownAndASearchReadsOn() = runTest {
        val api = PagedApi(mapOf(null to page("30", "29", next = "c1"), "c1" to page("20", next = "c2"), "c2" to page("10", next = null)))
        val repo = repository(api)
        repo.refresh(RequestBox.Inbox)
        assertEquals("10", repo.seek(RequestBox.Inbox) { it.id == "10" }?.id)
        assertEquals(listOf(null, "c1", "c2"), api.asked)
        repo.refresh(RequestBox.Inbox)
        assertEquals(listOf("30", "29", "20", "10"), repo.inbox.value.items.map { it.id })
        assertNull(repo.seek(RequestBox.Inbox) { it.id == "5" })
    }

    @Test
    fun whatWasReadFurtherDownIsReadAgainOrDroppedOnTheWayDown() = runTest {
        val pages = mutableMapOf(null to page("30", next = "c1"), "c1" to page("20", "10", next = null))
        val repo = repository(PagedApi(pages))
        repo.refresh(RequestBox.Inbox)
        repo.loadMore(RequestBox.Inbox)
        // Meanwhile, unheard: one more text in 20, and 10 answered on another phone.
        val more = page("20", next = null).items.single().copy(texts = listOf(RequestText("21", "more", at = at)))
        pages["c1"] = MessageRequestsPage(listOf(more), null)
        repo.refresh(RequestBox.Inbox)
        assertEquals(setOf("20", "10"), repo.inbox.value.stale)
        assertEquals(1, repo.seek(RequestBox.Inbox) { it.id == "20" }?.texts?.size)
        assertEquals(listOf("30", "20"), repo.inbox.value.items.map { it.id })
        assertTrue(repo.inbox.value.stale.isEmpty())
    }

    @Test
    fun aTextWhoseAnswerWasLostIsAskedAgainOfTheSameRequest() = runTest {
        val them = "aaaaaaaaaaaab"
        val asked = mutableListOf<Pair<String, String>>()
        var error: ApiError? = ApiError.Network(java.io.IOException("lost"))
        val api = object : ServerApi by unsupportedApi() {
            override suspend fun sendMessageRequest(to: PublicUid, body: String, clientId: String) =
                SentRequest("50", PeerSummary(to, "N"), body, RequestStatus.Pending, at)

            override suspend fun addRequestText(requestId: String, body: String, clientId: String): SentRequest {
                asked += requestId to clientId
                error?.let { throw it }
                return SentRequest("50", PeerSummary(them, "N"), "hi", RequestStatus.Accepted, at, listOf(RequestText("60", body, at = at)))
            }
        }
        val repo = repository(api)
        repo.deliver(repo.write(them, "hi"))
        val two = repo.write(them, "there?")
        assertEquals(RequestSendResult.Failed(offline = true), repo.deliver(two))
        // They accepted: the request has left the box, and the retry still knows where it went.
        repo.onAccepted(them)
        error = null
        assertTrue(repo.deliver(two) is RequestSendResult.Sent)
        assertEquals(listOf("50" to two, "50" to two), asked)
        assertTrue("an accepted request is not in the box", repo.sent.value.items.isEmpty())
        assertTrue(repo.outgoing.value.isEmpty())
    }

    @Test
    fun whatComesWhileABoxIsReadIsNotUndoneByTheOlderAnswer() = runTest {
        lateinit var repo: MessageRequestsRepository
        val seen = at.plusSeconds(30)
        val known = request("1", "aaaaaaaaaaaab", RequestStatus.Pending).let { it.copy(peer = it.peer.copy(lastSeenAt = seen)) }
        var during: () -> Unit = {}
        val api = object : ServerApi by unsupportedApi() {
            override suspend fun messageRequests(box: RequestBox, cursor: String?): MessageRequestsPage {
                during()
                return MessageRequestsPage(listOf(known), null)
            }
        }
        repo = repository(api)
        repo.refresh(RequestBox.Inbox)
        during = { repo.onRealtime(IncomingRequest("1", peer("aaaaaaaaaaaab"), "hi", at, texts = listOf(RequestText("9", "more", at = at)))) }
        repo.refresh(RequestBox.Inbox)
        val item = repo.inbox.value.items.single()
        assertEquals(listOf("hi", "more"), item.lines.map { it.body })
        assertEquals("when they were last here is still known", seen, item.peer.lastSeenAt)
    }

    private companion object {
        const val ME = "aaaaaaaaaaaaa"
    }
}
