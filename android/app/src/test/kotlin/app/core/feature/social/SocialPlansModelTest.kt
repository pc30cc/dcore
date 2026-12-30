package app.core.feature.social

import app.core.common.FakeClock
import app.core.model.Id
import app.core.model.MyPlans
import app.core.model.NewPlanBody
import app.core.model.PlanRequest
import app.core.model.PlanRequestResult
import app.core.model.PlanRequestStatus
import app.core.model.PlanRequests
import app.core.model.PlanStatus
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.model.SocialCard
import app.core.model.SocialPlan
import app.core.model.SocialPlansPage
import app.core.model.SocialWaveChat
import app.core.model.SocialWaveResult
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.time.Duration
import java.time.Instant

/**
 * Social plans' screen model: a list the server is still preparing, posting
 * (and what the app refuses before asking), asking to join and the refusals,
 * withdrawing, and the host's answers (an accept opens the chat).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SocialPlansModelTest {

    private val dispatcher = StandardTestDispatcher()
    private val clock = FakeClock()
    private val now: Instant get() = clock.now()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private fun plan(id: Id, mine: Boolean = false, status: PlanStatus = PlanStatus.Open, going: Int = 0, capacity: Int = 3, myRequest: PlanRequestStatus? = null) =
        SocialPlan(
            id = id,
            host = SocialCard(if (mine) "me" else "h$id", "Host"),
            purpose = 1,
            title = "Plan $id",
            startsAt = now.plus(Duration.ofDays(1)),
            capacity = capacity,
            going = going,
            status = status,
            mine = mine,
            myRequest = myRequest,
            pending = if (mine) 1 else null,
        )

    private inner class Api : ServerApi by unsupportedApi() {
        var buildingReads = 0
        val listCalls = mutableListOf<Int?>()
        val posted = mutableListOf<NewPlanBody>()
        val asked = mutableListOf<Pair<Id, String?>>()
        val withdrawn = mutableListOf<Id>()
        val decided = mutableListOf<Triple<Id, PublicUid, Boolean>>()
        val cancelled = mutableListOf<Id>()
        var askAnswer: (Id) -> PlanRequestResult = { PlanRequestResult() }
        var postAnswer: ((NewPlanBody) -> SocialPlan)? = null
        var listFailure: Exception? = null
        var decideFailure: Exception? = null
        var next: String? = null

        /** Who asked to come to this account's plan. */
        var asks = listOf(
            PlanRequest(SocialCard("a", "A"), status = PlanRequestStatus.Accepted, createdAt = now.minusSeconds(600)),
            PlanRequest(SocialCard("b", "B"), message = "Hi", status = PlanRequestStatus.Pending, createdAt = now.minusSeconds(60)),
        )

        override suspend fun socialPlans(purpose: Int?, cursor: String?, limit: Int): SocialPlansPage {
            listCalls += purpose
            listFailure?.let { throw it }
            if (buildingReads > 0) {
                buildingReads--
                return SocialPlansPage(building = true)
            }
            if (cursor != null) return SocialPlansPage(plans = listOf(plan("2"), plan("3")))
            return SocialPlansPage(plans = listOf(plan("1"), plan("2", status = PlanStatus.Full, going = 3)), nextCursor = next)
        }

        /** What the server holds of this account's plans, and a slow line the next read of it takes: it was read before the wait. */
        var hosting = listOf(plan("9", mine = true))
        var slowMine: CompletableDeferred<Unit>? = null
        var slowAsks: CompletableDeferred<Unit>? = null
        var mineReads = 0

        override suspend fun myPlans(): MyPlans {
            mineReads++
            val read = MyPlans(hosting = hosting)
            slowMine?.also { slowMine = null }?.await()
            return read
        }

        override suspend fun createPlan(body: NewPlanBody): SocialPlan {
            posted += body
            return postAnswer?.invoke(body) ?: plan("10", mine = true)
        }

        override suspend fun cancelPlan(id: Id) {
            cancelled += id
        }

        override suspend fun requestPlan(id: Id, message: String?): PlanRequestResult {
            asked += id to message
            return askAnswer(id)
        }

        override suspend fun withdrawPlanRequest(id: Id) {
            withdrawn += id
        }

        override suspend fun planRequests(id: Id): PlanRequests {
            val read = PlanRequests(asks)
            slowAsks?.also { slowAsks = null }?.await()
            return read
        }

        override suspend fun decidePlanRequest(id: Id, user: PublicUid, accept: Boolean): SocialWaveResult {
            decided += Triple(id, user, accept)
            decideFailure?.let { throw it }
            return if (accept) SocialWaveResult(SocialWaveChat("c1")) else SocialWaveResult()
        }
    }

    @Test
    fun aListStillBeingPreparedIsAskedForAgain() = runTest(dispatcher) {
        val api = Api().apply { buildingReads = 2 }
        val model = SocialPlansModel(api, clock)
        model.choosePurpose(4)
        advanceUntilIdle()
        assertEquals(listOf(4, 4, 4), api.listCalls)
        assertEquals(LoadStatus.Ready, model.state.value.status)
        assertEquals(listOf("1", "2"), model.state.value.plans.map { it.id })
    }

    @Test
    fun aListThatCannotBeReadTellsOfflineFromAFailure() = runTest(dispatcher) {
        val api = Api().apply { listFailure = ApiError.Network(IOException("offline")) }
        val model = SocialPlansModel(api, clock)
        model.choosePurpose(null)
        assertEquals(LoadStatus.Loading, model.state.value.status)
        advanceUntilIdle()
        assertEquals(LoadStatus.Offline, model.state.value.status)

        api.listFailure = ApiError.Http(500, Problem.of(500, "internal"))
        model.refresh()
        advanceUntilIdle()
        assertEquals(LoadStatus.Failed, model.state.value.status)

        api.listFailure = null
        model.refresh()
        advanceUntilIdle()
        assertEquals(LoadStatus.Ready, model.state.value.status)
    }

    @Test
    fun readAgainInVainThePlansStayAndThePageSaysWhy() = runTest(dispatcher) {
        val api = Api().apply { next = "2" }
        val model = SocialPlansModel(api, clock)
        model.choosePurpose(null)
        advanceUntilIdle()
        api.listFailure = ApiError.Network(IOException("offline"))
        model.refresh(keep = true)
        assertTrue(model.state.value.refreshing)
        advanceUntilIdle()
        assertFalse(model.state.value.refreshing)
        assertEquals(LoadStatus.Ready, model.state.value.status)
        assertEquals(listOf("1", "2"), model.state.value.plans.map { it.id })
        assertEquals(SocialNotice.Offline, model.state.value.notice)

        // The next page the same: offered again, and no plan stands twice.
        model.more()
        advanceUntilIdle()
        assertTrue(model.state.value.moreFailed)
        api.listFailure = null
        model.more()
        advanceUntilIdle()
        assertEquals(listOf("1", "2", "3"), model.state.value.plans.map { it.id })
        assertFalse(model.state.value.moreFailed)
    }

    @Test
    fun aModeThatEndedIsHandedOverAndNotSaidToHaveGoneWrong() = runTest(dispatcher) {
        val api = Api()
        val model = SocialPlansModel(api, clock)
        model.choosePurpose(null)
        advanceUntilIdle()
        api.listFailure = ApiError.Http(409, Problem.of(409, ProblemCodes.SOCIAL_DISABLED))
        model.refresh(keep = true)
        advanceUntilIdle()
        assertEquals(ModeEnd.Closed, model.state.value.ended)
        assertNull(model.state.value.notice)
        model.endSeen()
        assertNull(model.state.value.ended)

        api.askAnswer = { throw ApiError.Http(409, Problem.of(409, ProblemCodes.SOCIAL_OFF)) }
        model.ask(model.state.value.plans.first(), "")
        advanceUntilIdle()
        assertEquals(ModeEnd.Off, model.state.value.ended)
        assertNull(model.state.value.notice)
    }

    @Test
    fun anAnswerThatCameTooLateReadsEverythingAgain() = runTest(dispatcher) {
        val api = Api().apply { decideFailure = ApiError.Http(409, Problem.of(409, ProblemCodes.CONFLICT)) }
        val model = SocialPlansModel(api, clock)
        model.choosePurpose(null)
        model.loadMine()
        advanceUntilIdle()
        val mine = model.state.value.mine!!.hosting.single()
        model.openRequests(mine)
        advanceUntilIdle()
        val reads = api.listCalls.size
        model.decide(mine, "b", accept = true)
        advanceUntilIdle()
        assertEquals(SocialNotice.PlanChanged, model.state.value.notice)
        assertTrue(model.state.value.deciding.isEmpty())
        assertEquals(reads + 1, api.listCalls.size)
        assertEquals(LoadStatus.Ready, model.state.value.requests?.status)
    }

    /** Whoever asked may have changed their mind before the host answers: the server knows no such ask then. */
    @Test
    fun anAskTakenBackMeanwhileIsSaidAndGone() = runTest(dispatcher) {
        val api = Api().apply { decideFailure = ApiError.Http(404, Problem.of(404, ProblemCodes.NOT_FOUND)) }
        val model = SocialPlansModel(api, clock)
        model.loadMine()
        advanceUntilIdle()
        val mine = model.state.value.mine!!.hosting.single()
        model.openRequests(mine)
        advanceUntilIdle()
        api.asks = api.asks.filter { it.status == PlanRequestStatus.Accepted }
        model.decide(mine, "b", accept = true)
        advanceUntilIdle()
        assertEquals(SocialNotice.PlanChanged, model.state.value.notice)
        assertTrue(model.state.value.deciding.isEmpty())
        assertEquals(listOf("a"), model.state.value.requests?.requests?.map { it.user.id })
    }

    @Test
    fun postingSendsATrimmedBodyAndListsThePlanAsMine() = runTest(dispatcher) {
        val api = Api()
        val model = SocialPlansModel(api, clock)
        val at = now.plus(Duration.ofHours(3))
        var result: Boolean? = null
        model.post(1, "  Hike\non Friday ", "  ", at, 99) { result = it }
        advanceUntilIdle()
        assertEquals(true, result)
        val body = api.posted.single()
        assertEquals("Hike on Friday", body.title)
        assertNull(body.note)
        assertEquals(10, body.capacity)
        assertEquals(at, body.startsAt)
        assertEquals(listOf("10"), model.state.value.mine?.hosting?.map { it.id })
        assertEquals(SocialNotice.PlanPosted, model.state.value.notice)
    }

    @Test
    fun aPlanTooSoonOrTooFarIsNotSent() = runTest(dispatcher) {
        val api = Api()
        val model = SocialPlansModel(api, clock)
        assertFalse(model.startsInTime(now.plus(Duration.ofMinutes(20))))
        assertTrue(model.startsInTime(now.plus(Duration.ofMinutes(30))))
        assertFalse(model.startsInTime(now.plus(Duration.ofDays(15))))
        var result: Boolean? = null
        model.post(1, "Hike", "", now.plus(Duration.ofMinutes(10)), 3) { result = it }
        advanceUntilIdle()
        assertEquals(false, result)
        assertTrue(api.posted.isEmpty())
        assertEquals(SocialNotice.PlanTime, model.state.value.notice)
    }

    private fun contact(vararg members: Pair<String, Any?>) =
        ApiError.Http(422, Problem.of(422, ProblemCodes.LINE_REJECTED, "reason" to "contact", *members))

    @Test
    fun aPlanWithContactDetailsSaysWhyUnderTheFieldThePointerNames() = runTest(dispatcher) {
        val api = Api().apply { postAnswer = { throw contact("pointer" to "/note") } }
        val model = SocialPlansModel(api, clock)
        var result: Boolean? = null
        model.post(1, "Hike", "my id is @someone", now.plus(Duration.ofHours(2)), 3) { result = it }
        advanceUntilIdle()
        assertEquals(false, result)
        assertEquals(PlanRefusal(PlanField.Note), model.state.value.refused)
        // Said in the sheet, not in a snackbar under it.
        assertNull(model.state.value.notice)
        assertFalse(model.state.value.posting)

        // The pointer may come as the refused field of `errors`, and the title is the default.
        val errors = kotlinx.serialization.json.buildJsonObject {
            put("reason", kotlinx.serialization.json.JsonPrimitive("contact"))
            put(
                "errors",
                kotlinx.serialization.json.buildJsonArray {
                    add(kotlinx.serialization.json.buildJsonObject { put("pointer", kotlinx.serialization.json.JsonPrimitive("/title")) })
                },
            )
        }
        api.postAnswer = { throw ApiError.Http(422, Problem(422, ProblemCodes.LINE_REJECTED, members = errors)) }
        model.post(1, "wa.me/98912", "", now.plus(Duration.ofHours(2)), 3)
        advanceUntilIdle()
        assertEquals(PlanRefusal(PlanField.Title), model.state.value.refused)
        api.postAnswer = { throw contact() }
        model.post(1, "wa.me/98912", "", now.plus(Duration.ofHours(2)), 3)
        advanceUntilIdle()
        assertEquals(PlanRefusal(PlanField.Title), model.state.value.refused)

        // Edited: it goes.
        model.clearRefusal()
        assertNull(model.state.value.refused)
    }

    @Test
    fun aPlanRefusedForOtherWordsKeepsItsNotice() = runTest(dispatcher) {
        val api = Api().apply { postAnswer = { throw ApiError.Http(422, Problem.of(422, ProblemCodes.LINE_REJECTED)) } }
        val model = SocialPlansModel(api, clock)
        model.post(1, "Hike", "", now.plus(Duration.ofHours(2)), 3)
        advanceUntilIdle()
        assertEquals(SocialNotice.LineRejected, model.state.value.notice)
        assertNull(model.state.value.refused)
    }

    @Test
    fun aJoinMessageWithContactDetailsSaysWhyUnderIt() = runTest(dispatcher) {
        val api = Api().apply { askAnswer = { throw contact("pointer" to "/message") } }
        val model = SocialPlansModel(api, clock)
        model.choosePurpose(null)
        advanceUntilIdle()
        val plan = model.state.value.plans.first()
        model.ask(plan, "text me on 0912 123 4567")
        advanceUntilIdle()
        assertEquals(PlanRefusal(PlanField.Message, plan.id), model.state.value.refused)
        assertNull(model.state.value.notice)
        assertNull(model.state.value.plans.first().myRequest)
        assertFalse(plan.id in model.state.value.busy)
        // Asking again starts clean.
        api.askAnswer = { PlanRequestResult() }
        model.ask(model.state.value.plans.first(), "see you")
        advanceUntilIdle()
        assertNull(model.state.value.refused)
        assertEquals(SocialNotice.PlanAsked, model.state.value.notice)
    }

    @Test
    fun tooManyOpenPlansSaysSo() = runTest(dispatcher) {
        val api = Api().apply { postAnswer = { throw ApiError.Http(429, Problem.of(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "social_plans")) } }
        val model = SocialPlansModel(api, clock)
        model.post(1, "Hike", "", now.plus(Duration.ofHours(2)), 3)
        advanceUntilIdle()
        assertEquals(SocialNotice.PlansUsedUp, model.state.value.notice)
        assertFalse(model.state.value.posting)
    }

    @Test
    fun askingMarksThePlanAndListsItAsJoined() = runTest(dispatcher) {
        val api = Api()
        val model = SocialPlansModel(api, clock)
        model.choosePurpose(null)
        model.loadMine()
        advanceUntilIdle()
        model.ask(model.state.value.plans.first(), "  see you there ")
        advanceUntilIdle()
        assertEquals(listOf("1" to "see you there"), api.asked)
        assertEquals(PlanRequestStatus.Pending, model.state.value.plans.first().myRequest)
        assertEquals(listOf("1"), model.state.value.mine?.joined?.map { it.id })
        assertEquals(SocialNotice.PlanAsked, model.state.value.notice)

        // Asked once: no second ask while it waits, and taking it back clears it.
        model.ask(model.state.value.plans.first(), "")
        advanceUntilIdle()
        assertEquals(1, api.asked.size)
        model.withdraw(model.state.value.plans.first())
        advanceUntilIdle()
        assertEquals(listOf("1"), api.withdrawn)
        assertNull(model.state.value.plans.first().myRequest)
        assertEquals(emptyList<String>(), model.state.value.mine?.joined?.map { it.id })
    }

    @Test
    fun aFullOrGonePlanIsShownAsSuch() = runTest(dispatcher) {
        val api = Api().apply {
            askAnswer = { id ->
                if (id == "1") throw ApiError.Http(409, Problem.of(409, ProblemCodes.PLAN_FULL)) else throw ApiError.Http(404, Problem.of(404, ProblemCodes.NOT_FOUND))
            }
        }
        val model = SocialPlansModel(api, clock)
        model.choosePurpose(null)
        advanceUntilIdle()
        model.ask(model.state.value.plans.first(), "")
        advanceUntilIdle()
        assertEquals(PlanStatus.Full, model.state.value.plans.first().status)
        assertEquals(SocialNotice.PlanFull, model.state.value.notice)
        model.noticeShown()

        model.ask(plan("3"), "")
        advanceUntilIdle()
        assertEquals(SocialNotice.PlanGone, model.state.value.notice)
    }

    @Test
    fun acceptingCountsTheGuestInAndOpensTheChat() = runTest(dispatcher) {
        val api = Api()
        val model = SocialPlansModel(api, clock)
        val chats = mutableListOf<Id>()
        val collecting = launch { model.chats.collect { chats += it } }
        model.loadMine()
        advanceUntilIdle()
        val mine = model.state.value.mine!!.hosting.single()
        model.openRequests(mine)
        advanceUntilIdle()
        // Waiting asks first.
        assertEquals(listOf("b", "a"), model.state.value.requests?.requests?.map { it.user.id })

        model.decide(mine, "b", accept = true)
        advanceUntilIdle()
        assertEquals(listOf(Triple("9", "b", true)), api.decided)
        assertEquals(listOf("c1"), chats)
        val after = model.state.value.mine!!.hosting.single()
        assertEquals(1, after.going)
        assertEquals(0, after.pending)
        assertEquals(PlanRequestStatus.Accepted, model.state.value.requests?.requests?.first { it.user.id == "b" }?.status)
        collecting.cancel()
    }

    @Test
    fun cancellingMarksThePlanAndClosesItsAsks() = runTest(dispatcher) {
        val api = Api()
        val model = SocialPlansModel(api, clock)
        model.loadMine()
        advanceUntilIdle()
        val mine = model.state.value.mine!!.hosting.single()
        model.openRequests(mine)
        advanceUntilIdle()
        model.cancel(mine)
        advanceUntilIdle()
        assertEquals(listOf("9"), api.cancelled)
        assertEquals(PlanStatus.Cancelled, model.state.value.mine!!.hosting.single().status)
        assertNull(model.state.value.requests)
        assertEquals(SocialNotice.PlanCancelled, model.state.value.notice)
    }

    @Test
    fun aBlockedHostsPlansLeaveTheList() = runTest(dispatcher) {
        val model = SocialPlansModel(Api(), clock)
        model.choosePurpose(null)
        advanceUntilIdle()
        model.removePerson("h1")
        assertEquals(listOf("2"), model.state.value.plans.map { it.id })
    }

    @Test
    fun aBlockedGuestsAskLeavesThePlan() = runTest(dispatcher) {
        val model = SocialPlansModel(Api(), clock)
        model.loadMine()
        advanceUntilIdle()
        model.openRequests(model.state.value.mine!!.hosting.single())
        advanceUntilIdle()

        model.removePerson("b")
        assertEquals(listOf("a"), model.state.value.requests?.requests?.map { it.user.id })
        assertEquals(0, model.state.value.mine!!.hosting.single().pending)

        // Who was already coming does not change how many still ask.
        model.removePerson("a")
        assertTrue(model.state.value.requests!!.requests.isEmpty())
        assertEquals(0, model.state.value.mine!!.hosting.single().pending)
    }

    /** The answer to a post may be lost on its way back: pressed again, the plan that is there already is the one meant. */
    @Test
    fun aPlanWhoseAnswerWasLostIsNotPostedTwice() = runTest(dispatcher) {
        val at = now.plus(Duration.ofHours(3))
        val api = Api()
        api.postAnswer = { body ->
            api.hosting += plan("10", mine = true).copy(title = body.title, startsAt = body.startsAt)
            throw ApiError.Network(IOException("reset"))
        }
        val model = SocialPlansModel(api, clock)
        model.loadMine()
        advanceUntilIdle()
        model.post(1, "Hike", "", at, 3)
        advanceUntilIdle()
        assertEquals(SocialNotice.Offline, model.state.value.notice)

        var result: Boolean? = null
        model.post(1, "Hike", "", at, 3) { result = it }
        advanceUntilIdle()
        assertEquals(true, result)
        assertEquals(1, api.posted.size)
        assertEquals(SocialNotice.PlanPosted, model.state.value.notice)
        assertEquals(listOf("9", "10"), model.state.value.mine?.hosting?.map { it.id }?.sortedBy { it.toInt() })
    }

    @Test
    fun aPlanThatNeverArrivedIsPostedWhenPressedAgain() = runTest(dispatcher) {
        val at = now.plus(Duration.ofHours(3))
        val api = Api().apply { postAnswer = { throw ApiError.Network(IOException("offline")) } }
        val model = SocialPlansModel(api, clock)
        model.post(1, "Hike", "", at, 3)
        advanceUntilIdle()
        api.postAnswer = null
        model.post(1, "Hike", "", at, 3)
        advanceUntilIdle()
        assertEquals(2, api.posted.size)
        assertEquals(SocialNotice.PlanPosted, model.state.value.notice)
    }

    /** Called off and wanted again, or refused by the rules: neither is a plan that is there already. */
    @Test
    fun aPlanCalledOffMayBePostedAgain() = runTest(dispatcher) {
        val at = now.plus(Duration.ofHours(3))
        val api = Api()
        api.hosting = listOf(plan("9", mine = true, status = PlanStatus.Cancelled).copy(title = "Hike", startsAt = at))
        val model = SocialPlansModel(api, clock)
        model.loadMine()
        advanceUntilIdle()
        model.post(1, "Hike", "", at, 3)
        advanceUntilIdle()
        assertEquals(1, api.posted.size)
    }

    /** A read of the own plans that began before the post knows nothing of it. */
    @Test
    fun anOldReadDoesNotTakeAwayThePlanJustPosted() = runTest(dispatcher) {
        val api = Api()
        val line = CompletableDeferred<Unit>()
        api.slowMine = line
        val model = SocialPlansModel(api, clock)
        model.loadMine()
        api.postAnswer = { plan("10", mine = true).also { api.hosting += it } }
        model.post(1, "Hike", "", now.plus(Duration.ofHours(3)), 3)
        advanceUntilIdle()
        line.complete(Unit)
        advanceUntilIdle()
        assertEquals(listOf("9", "10"), model.state.value.mine?.hosting?.map { it.id }?.sortedBy { it.toInt() })
    }

    @Test
    fun anOldReadDoesNotUndoTheAnswerJustGiven() = runTest(dispatcher) {
        val api = Api()
        val model = SocialPlansModel(api, clock)
        model.loadMine()
        advanceUntilIdle()
        val mine = model.state.value.mine!!.hosting.single()
        model.openRequests(mine)
        advanceUntilIdle()
        val line = CompletableDeferred<Unit>()
        api.slowAsks = line
        model.openRequests(mine)
        advanceUntilIdle()
        model.decide(mine, "b", accept = true)
        advanceUntilIdle()
        api.asks = api.asks.map { it.copy(status = PlanRequestStatus.Accepted) }
        line.complete(Unit)
        advanceUntilIdle()
        assertTrue(model.state.value.requests!!.requests.none { it.status == PlanRequestStatus.Pending })
    }
}
