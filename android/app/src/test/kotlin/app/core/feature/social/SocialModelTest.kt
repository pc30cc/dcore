package app.core.feature.social

import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.PublicUid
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
            return SocialPeoplePage(cards = listOf(SocialCard("a", "A"), SocialCard("b", "B")))
        }

        override suspend fun socialMap(west: Double, south: Double, east: Double, north: Double): SocialMap {
            boxes += listOf(west, south, east, north)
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
    }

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
        api.saveAnswer = { throw ApiError.Http(422, Problem.of(422, SocialModel.LINE_REJECTED)) }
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
        api.saveAnswer = { throw ApiError.Http(422, Problem.of(422, SocialModel.LINE_REJECTED, "reason" to "contact", "pointer" to "/line")) }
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
        api.waveAnswer = { throw ApiError.Http(409, Problem.of(409, SocialModel.ALREADY_WAVED)) }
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
        api.waveAnswer = { throw ApiError.Http(409, Problem.of(409, SocialModel.SOCIAL_OFF)) }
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
