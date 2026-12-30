package app.core.feature.social

import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.model.Id
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.model.ReportContext
import app.core.model.ReportReason
import app.core.model.ReportRequest
import app.core.model.SocialCard
import app.core.model.SocialMap
import app.core.model.SocialMapCell
import app.core.model.SocialMapTiles
import app.core.model.SocialPeoplePage
import app.core.model.SocialProfile
import app.core.model.SocialProfileBody
import app.core.model.SocialWaveChat
import app.core.model.SocialWaveResult
import app.core.model.Wire
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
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

/**
 * Social mode's screen model: the set-up's body, a list the server is still
 * preparing, the map asked for only once it settles, and waves (sent, back
 * into a chat, refused).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SocialModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private fun card(id: PublicUid, wavedAtYou: Boolean = false) = SocialCard(id = id, name = id, purposes = listOf(1), wavedAtYou = wavedAtYou)

    private class Api : ServerApi by unsupportedApi() {
        var profile = SocialProfile()
        val saved = mutableListOf<SocialProfileBody>()
        var buildingReads = 0
        val peopleCalls = mutableListOf<Pair<String?, Int?>>()
        val boxes = mutableListOf<List<Double>>()
        val waves = mutableListOf<PublicUid>()
        var waveAnswer: (PublicUid) -> SocialWaveResult = { SocialWaveResult() }
        var saveAnswer: ((SocialProfileBody) -> SocialProfile)? = null
        var peopleFailure: Exception? = null
        var wavesFailure: Exception? = null
        var mapFailure: Exception? = null
        var hideFailure: Exception? = null
        var safetyFailure: Exception? = null
        val told = mutableListOf<String>()

        /** A slow line: what the team is told gets through once it is completed. */
        var slow: CompletableDeferred<Unit>? = null
        var next: String? = null

        override suspend fun socialProfile(): SocialProfile = profile

        override suspend fun updateSocialProfile(body: SocialProfileBody): SocialProfile {
            saved += body
            return saveAnswer?.invoke(body) ?: SocialProfile(body.on, body.purposes, body.line, body.onMap).also { profile = it }
        }

        override suspend fun socialPeople(cell: String?, purpose: Int?, cursor: String?, limit: Int): SocialPeoplePage {
            peopleCalls += cell to purpose
            peopleFailure?.let { throw it }
            if (buildingReads > 0) {
                buildingReads--
                return SocialPeoplePage(building = true)
            }
            if (cursor != null) return SocialPeoplePage(cards = listOf(SocialCard("b", "B"), SocialCard("c", "C")))
            return SocialPeoplePage(cards = listOf(SocialCard("a", "A"), SocialCard("b", "B")), nextCursor = next)
        }

        override suspend fun socialMap(west: Double, south: Double, east: Double, north: Double): SocialMap {
            boxes += listOf(west, south, east, north)
            mapFailure?.let { throw it }
            return SocialMap(cells = listOf(SocialMapCell("872cf3016ffffff", 35.69, 51.39, 3)))
        }

        override suspend fun socialWaves(cursor: String?, limit: Int): SocialPeoplePage {
            wavesFailure?.let { throw it }
            return SocialPeoplePage(cards = listOf(SocialCard("w", "W", wavedAtYou = true)))
        }

        override suspend fun wave(to: PublicUid): SocialWaveResult {
            waves += to
            return waveAnswer(to)
        }

        override suspend fun report(request: ReportRequest): Id {
            safetyFailure?.let { throw it }
            told += "report ${request.target}"
            return "1"
        }

        override suspend fun block(target: PublicUid) {
            slow?.await()
            safetyFailure?.let { throw it }
            told += "block $target"
        }

        override suspend fun hideWave(from: PublicUid) {
            hideFailure?.let { throw it }
        }
    }

    private val offline = ApiError.Network(IOException("offline"))
    private val off = ApiError.Http(409, Problem.of(409, ProblemCodes.SOCIAL_OFF))
    private val closed = ApiError.Http(409, Problem.of(409, ProblemCodes.SOCIAL_DISABLED))

    @Test
    fun theSetUpSendsTrimmedChoicesAndALineOnlyWhenThereIsOne() = runTest(dispatcher) {
        val api = Api()
        val model = SocialModel(api)
        model.load()
        advanceUntilIdle()
        assertEquals(false, model.state.value.profile?.on)

        var done: Boolean? = null
        model.save(true, listOf(4, 1, 4, 2, 5), "  Friday hikes  ", onMap = false) { done = it }
        advanceUntilIdle()
        assertEquals(SocialProfileBody(on = true, purposes = listOf(4, 1, 2), line = "Friday hikes", onMap = false), api.saved.single())
        assertEquals(true, done)
        assertEquals(true, model.state.value.profile?.on)
        // Turning it on reads the people near.
        assertEquals(listOf<Pair<String?, Int?>>(null to null), api.peopleCalls)

        model.save(true, listOf(1), "   ", onMap = true)
        advanceUntilIdle()
        assertNull(api.saved.last().line)
    }

    @Test
    fun aRejectedLineIsSaidAndNothingChanges() = runTest(dispatcher) {
        val api = Api()
        api.saveAnswer = { throw ApiError.Http(422, Problem.of(422, ProblemCodes.LINE_REJECTED)) }
        val model = SocialModel(api)
        model.load()
        advanceUntilIdle()
        var done: Boolean? = null
        model.save(true, listOf(1), "bad words", onMap = true) { done = it }
        advanceUntilIdle()
        assertEquals(false, done)
        assertEquals(SocialNotice.LineRejected, model.state.value.notice)
        assertEquals(false, model.state.value.profile?.on)
        assertFalse(model.state.value.saving)
    }

    @Test
    fun aLineWithContactDetailsSaysWhyAndNothingChanges() = runTest(dispatcher) {
        val api = Api()
        api.saveAnswer = { throw ApiError.Http(422, Problem.of(422, ProblemCodes.LINE_REJECTED, "reason" to "contact", "pointer" to "/line")) }
        val model = SocialModel(api)
        model.load()
        advanceUntilIdle()
        var done: Boolean? = null
        model.save(true, listOf(1), "call 0912 123 4567", onMap = true) { done = it }
        advanceUntilIdle()
        assertEquals(false, done)
        assertEquals(SocialNotice.LineContact, model.state.value.notice)
        assertEquals(false, model.state.value.profile?.on)
    }

    @Test
    fun nobodyIsKeptInByALineTheRulesNoLongerTake() = runTest(dispatcher) {
        val api = Api()
        api.profile = SocialProfile(on = true, purposes = listOf(1), line = "banned since")
        api.saveAnswer = { body -> if (body.line != null) throw ApiError.Http(422, Problem.of(422, ProblemCodes.LINE_REJECTED)) else SocialProfile(body.on, body.purposes, null, body.onMap) }
        val model = SocialModel(api)
        model.load()
        advanceUntilIdle()
        var done: Boolean? = null
        model.save(false, listOf(1), "banned since", onMap = true) { done = it }
        advanceUntilIdle()
        assertEquals(true, done)
        assertEquals(false, model.state.value.profile?.on)
        assertNull(model.state.value.notice)

        // Turning it on with that line is still refused, and said.
        model.save(true, listOf(1), "banned since", onMap = true) { done = it }
        advanceUntilIdle()
        assertEquals(false, done)
        assertEquals(SocialNotice.LineRejected, model.state.value.notice)
    }

    @Test
    fun aListBeingPreparedIsAskedForAgainUntilItIsReady() = runTest(dispatcher) {
        val api = Api()
        api.buildingReads = 2
        val model = SocialModel(api)
        model.refreshPeople()
        advanceTimeBy(100)
        assertEquals(LoadStatus.Loading, model.state.value.people.status)
        advanceUntilIdle()
        assertEquals(3, api.peopleCalls.size)
        assertEquals(LoadStatus.Ready, model.state.value.people.status)
        assertEquals(listOf("a", "b"), model.state.value.people.cards.map { it.id })

        // Never ready: it gives up after its tries.
        api.buildingReads = 10
        model.refreshPeople()
        advanceUntilIdle()
        assertEquals(3 + SocialModel.BUILD_TRIES, api.peopleCalls.size)
        assertEquals(LoadStatus.Failed, model.state.value.people.status)
    }

    @Test
    fun aListThatCannotBeReadTellsOfflineFromAFailure() = runTest(dispatcher) {
        val api = Api()
        val model = SocialModel(api)
        val cell = SocialMapCell("872cf3016ffffff", 35.69, 51.39, 3)

        api.peopleFailure = ApiError.Network(IOException("offline"))
        model.refreshPeople()
        model.openCell(cell)
        api.wavesFailure = ApiError.Network(IOException("offline"))
        model.loadWaves()
        advanceUntilIdle()
        assertEquals(LoadStatus.Offline, model.state.value.people.status)
        assertEquals(LoadStatus.Offline, model.state.value.cellPeople?.status)
        assertEquals(LoadStatus.Offline, model.state.value.waves.status)

        api.peopleFailure = ApiError.Http(500, Problem.of(500, "internal"))
        model.refreshPeople()
        model.openCell(cell)
        api.wavesFailure = ApiError.Http(500, Problem.of(500, "internal"))
        model.loadWaves()
        advanceUntilIdle()
        assertEquals(LoadStatus.Failed, model.state.value.people.status)
        assertEquals(LoadStatus.Failed, model.state.value.cellPeople?.status)
        assertEquals(LoadStatus.Failed, model.state.value.waves.status)

        // Back online, «دوباره» reads the first page.
        api.peopleFailure = null
        model.refreshPeople()
        advanceUntilIdle()
        assertEquals(LoadStatus.Ready, model.state.value.people.status)
        assertEquals(listOf("a", "b"), model.state.value.people.cards.map { it.id })
    }

    @Test
    fun theMapIsReadOnceItStopsMoving() = runTest(dispatcher) {
        val api = Api()
        val model = SocialModel(api)
        model.mapMoved(51.0, 35.0, 52.0, 36.0)
        advanceTimeBy(100)
        model.mapMoved(51.1, 35.1, 52.1, 36.1)
        advanceTimeBy(100)
        model.mapMoved(51.2, 35.2, 52.2, 36.2)
        advanceUntilIdle()
        assertEquals(listOf(listOf(51.2, 35.2, 52.2, 36.2)), api.boxes)
        assertEquals(3, model.state.value.map?.cells?.single()?.count)
    }

    @Test
    fun aMapThatCannotBeReadSaysWhyAndOneThatIsThereStays() = runTest(dispatcher) {
        val api = Api()
        api.mapFailure = offline
        val model = SocialModel(api)
        model.mapMoved(51.0, 35.0, 52.0, 36.0)
        assertEquals(LoadStatus.Loading, model.state.value.mapStatus)
        advanceUntilIdle()
        assertEquals(LoadStatus.Offline, model.state.value.mapStatus)

        api.mapFailure = null
        model.mapMoved(51.0, 35.0, 52.0, 36.0)
        advanceUntilIdle()
        assertEquals(LoadStatus.Ready, model.state.value.mapStatus)

        // Dragged on without a connection: what is there is still there.
        api.mapFailure = offline
        model.mapMoved(53.0, 35.0, 54.0, 36.0)
        advanceUntilIdle()
        assertEquals(LoadStatus.Ready, model.state.value.mapStatus)
        assertEquals(3, model.state.value.map?.cells?.single()?.count)
    }

    @Test
    fun readAgainInVainThePeopleStayAndThePageSaysWhy() = runTest(dispatcher) {
        val api = Api()
        val model = SocialModel(api)
        model.refreshPeople()
        advanceUntilIdle()
        api.peopleFailure = offline
        model.refreshPeople(keep = true)
        assertTrue(model.state.value.people.refreshing)
        advanceUntilIdle()
        assertFalse(model.state.value.people.refreshing)
        assertEquals(listOf("a", "b"), model.state.value.people.cards.map { it.id })
        assertEquals(SocialNotice.Offline, model.state.value.notice)
    }

    @Test
    fun aPageThatDoesNotComeIsOfferedAgainAndNobodyStandsTwice() = runTest(dispatcher) {
        val api = Api()
        api.next = "2"
        val model = SocialModel(api)
        model.refreshPeople()
        advanceUntilIdle()
        api.peopleFailure = offline
        model.morePeople()
        assertTrue(model.state.value.people.loadingMore)
        advanceUntilIdle()
        assertTrue(model.state.value.people.moreFailed)
        assertFalse(model.state.value.people.loadingMore)

        api.peopleFailure = null
        model.morePeople()
        advanceUntilIdle()
        assertEquals(listOf("a", "b", "c"), model.state.value.people.cards.map { it.id })
        assertNull(model.state.value.people.nextCursor)
        assertFalse(model.state.value.people.moreFailed)
    }

    @Test
    fun aHiddenWaveIsGoneAtOnceAndBackOnlyIfTheServerWouldNot() = runTest(dispatcher) {
        val api = Api()
        val model = SocialModel(api)
        model.loadWaves()
        advanceUntilIdle()
        val waver = model.state.value.waves.cards.single()
        model.hideWave(waver)
        assertTrue(model.state.value.waves.cards.isEmpty())
        advanceUntilIdle()
        assertTrue(model.state.value.waves.cards.isEmpty())
        assertNull(model.state.value.notice)

        // A page that was written before the server knew does not bring it back.
        model.loadWaves()
        advanceUntilIdle()
        assertTrue(model.state.value.waves.cards.isEmpty())

        api.hideFailure = offline
        model.hideWave(waver)
        advanceUntilIdle()
        assertEquals(listOf("w"), model.state.value.waves.cards.map { it.id })
        assertEquals(SocialNotice.Offline, model.state.value.notice)
    }

    @Test
    fun whoeverIsReportedOrBlockedLeavesOnceTheServerHasIt() = runTest(dispatcher) {
        val api = Api()
        val model = SocialModel(api)
        model.refreshPeople()
        advanceUntilIdle()
        val left = mutableListOf<String>()
        fun near() = model.state.value.people.cards.map { it.id }
        fun report(block: Boolean) = ReportRequest(target = "a", context = ReportContext.Social, reason = ReportReason.Fake, block = block)

        // Nobody is to think that something was reported which was not.
        api.safetyFailure = offline
        model.report(card("a"), report(block = false)) { left += "a" }
        advanceUntilIdle()
        assertEquals(listOf("a", "b"), near())
        assertEquals(SocialNotice.Offline, model.state.value.notice)
        assertTrue(left.isEmpty())

        api.safetyFailure = null
        model.report(card("a"), report(block = false)) { left += "a" }
        advanceUntilIdle()
        assertEquals(listOf("b"), near())
        assertEquals(SocialNotice.Reported, model.state.value.notice)

        model.block(card("b")) { left += "b" }
        advanceUntilIdle()
        assertTrue(near().isEmpty())
        assertEquals(SocialNotice.Blocked, model.state.value.notice)
        assertEquals(listOf("a", "b"), left)
        assertEquals(listOf("report a", "block b"), api.told)

        model.report(card("a"), report(block = true))
        advanceUntilIdle()
        assertEquals(SocialNotice.ReportedAndBlocked, model.state.value.notice)
    }

    @Test
    fun aReportGetsThereEvenIfThePageIsLeft() = runTest(dispatcher) {
        val api = Api().apply { slow = CompletableDeferred() }
        val page = ViewModelStore()
        val model = ViewModelProvider(page, viewModelFactory { initializer { SocialModel(api) } })[SocialModel::class.java]
        model.block(card("a"))
        runCurrent()
        page.clear()
        api.slow!!.complete(Unit)
        advanceUntilIdle()
        assertEquals(listOf("block a"), api.told)
    }

    @Test
    fun aModeThatEndedIsNotSaidToHaveGoneWrong() = runTest(dispatcher) {
        val api = Api()
        api.profile = SocialProfile(on = true, purposes = listOf(1))
        val model = SocialModel(api)
        model.load()
        model.refreshPeople()
        advanceUntilIdle()

        // Turned off elsewhere, learned by a wave and by a pull.
        api.waveAnswer = { throw off }
        model.wave(card("a"))
        advanceUntilIdle()
        assertEquals(false, model.state.value.profile?.on)
        assertFalse("a" in model.state.value.saidHello)
        assertNull(model.state.value.notice)

        // Closed by the panel, learned by a pull.
        api.peopleFailure = closed
        model.refreshPeople(keep = true)
        advanceUntilIdle()
        assertTrue(model.state.value.closed)
        assertNull(model.state.value.notice)
    }

    @Test
    fun aMeetingIsSeenBeforeItsChat() = runTest(dispatcher) {
        val api = Api()
        api.waveAnswer = { SocialWaveResult(SocialWaveChat("1287390234923488001")) }
        val model = SocialModel(api)
        model.wave(card("b", wavedAtYou = true))
        // Waved at from the first touch, and met once the server says so.
        assertTrue("b" in model.state.value.saidHello)
        assertNull(model.state.value.met)
        advanceUntilIdle()
        assertEquals("b", model.state.value.met?.id)
        model.metSeen()
        assertNull(model.state.value.met)
        assertTrue("b" in model.state.value.saidHello)
    }

    @Test
    fun aWaveBackOpensTheChatAndARefusalSaysWhy() = runTest(dispatcher) {
        val api = Api()
        val model = SocialModel(api)
        val opened = mutableListOf<String>()
        backgroundScope.launch(dispatcher) { model.chats.collect { opened += it } }

        // A first wave: said, and the button shows it was sent.
        model.wave(card("a"))
        model.wave(card("a"))
        advanceUntilIdle()
        assertEquals(listOf("a"), api.waves)
        assertTrue("a" in model.state.value.waved)
        assertEquals(SocialNotice.Waved, model.state.value.notice)
        model.noticeShown()

        // Back to someone who waved first: the conversation opens.
        api.waveAnswer = { SocialWaveResult(SocialWaveChat("1287390234923488001")) }
        model.wave(card("b", wavedAtYou = true))
        advanceUntilIdle()
        runCurrent()
        assertEquals(listOf("1287390234923488001"), opened)
        assertNull(model.state.value.notice)

        // Today's waves used up: said, and the person can be waved at tomorrow.
        api.waveAnswer = { throw ApiError.Http(429, Problem.of(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "social_waves")) }
        model.wave(card("c"))
        advanceUntilIdle()
        assertEquals(SocialNotice.WavesUsedUp, model.state.value.notice)
        assertFalse("c" in model.state.value.waved)
        assertFalse("c" in model.state.value.waving)

        // Already waved (another phone): shown as sent, nothing said.
        model.noticeShown()
        api.waveAnswer = { throw ApiError.Http(409, Problem.of(409, ProblemCodes.ALREADY_WAVED)) }
        model.wave(card("d"))
        advanceUntilIdle()
        assertTrue("d" in model.state.value.waved)
        assertNull(model.state.value.notice)
    }

    @Test
    fun theModeTurnedOffElsewhereShowsTheSetUpAgain() = runTest(dispatcher) {
        val api = Api()
        api.profile = SocialProfile(on = true, purposes = listOf(1))
        val model = SocialModel(api)
        model.load()
        advanceUntilIdle()
        api.waveAnswer = { throw ApiError.Http(409, Problem.of(409, ProblemCodes.SOCIAL_OFF)) }
        model.wave(card("a"))
        advanceUntilIdle()
        assertEquals(false, model.state.value.profile?.on)
    }

    @Test
    fun aTileTemplateIsFilledAndOnlyAnHttpsOneIsUsed() {
        val tiles = SocialMapTiles("https://{s}.tiles.example.com/{z}/{x}/{y}.png", "© Example", 18)
        assertTrue(tiles.usable)
        assertEquals("https://b.tiles.example.com/11/1340/810.png", tiles.url(11, 1340, 810).replace(Regex("https://[abc]\\."), "https://b."))
        assertFalse(SocialMapTiles("http://tiles.example.com/{z}/{x}/{y}.png", "© Example").usable)
        assertFalse(SocialMapTiles("https://tiles.example.com/{z}/{x}.png", "© Example").usable)
        assertFalse(SocialMapTiles("https://tiles.example.com/{z}/{x}/{y}.png", " ").usable)
    }

    @Test
    fun theMercatorProjectionRoundTrips() {
        val world = 256.0 * 2048
        for ((lat, lng) in listOf(35.6892 to 51.3890, 41.0082 to 28.9784, -33.8688 to 151.2093, 0.0 to 0.0)) {
            val x = Mercator.x(lng, world)
            val y = Mercator.y(lat, world)
            assertEquals(lng, Mercator.lng(x, world), 1e-9)
            assertEquals(lat, Mercator.lat(y, world), 1e-9)
        }
        val box = MapCamera(35.7, 51.4, 11.0).bounds(1080f, 1920f, 256f * 2.625f)
        assertTrue(box[0] < 51.4 && box[2] > 51.4 && box[1] < 35.7 && box[3] > 35.7)
    }

    @Test
    fun aLineTheTeamRemovedCarriesItsReasonUntilAnotherIsWritten() {
        val removed = Wire.json.decodeFromString(
            SocialProfile.serializer(),
            """{"on":true,"purposes":[1],"onMap":true,"lineRejectReason":"Contact details"}""",
        )
        assertEquals("Contact details", removed.lineRejectReason)
        assertNull(removed.line)
        val rewritten = Wire.json.decodeFromString(SocialProfile.serializer(), """{"on":true,"purposes":[1],"line":"Coffee?","onMap":true}""")
        assertNull(rewritten.lineRejectReason)
    }
}
