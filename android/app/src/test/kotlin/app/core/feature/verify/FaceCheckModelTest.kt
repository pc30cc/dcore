package app.core.feature.verify

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModelStore
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.feature.verify.FaceApi.Companion.offline
import app.core.feature.verify.FaceApi.Companion.refusal
import app.core.model.PhotoStatus
import app.core.model.ProblemCodes
import app.core.model.Verification
import app.core.model.VerificationPrompt
import app.core.model.VerificationStatus
import app.core.model.VerificationTicket
import app.core.model.VerificationUpload
import app.core.storage.MemorySecretStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.currentTime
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
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.Duration
import kotlin.coroutines.EmptyCoroutineContext

/**
 * The face check's page as its state machine: what costs one of the day's
 * starts and what does not, every answer of the server at every step, the
 * film deleted on every way out, and what an ended process comes back to.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class FaceCheckModelTest {

    @get:Rule val folder = TemporaryFolder()

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val clock = FakeClock()
    private val api = FaceApi(clock)
    private val storage = FaceStorage()
    private val marks = FaceMarks(MemorySecretStore())
    private val dir by lazy { File(folder.root, FaceClips.FOLDER) }
    private var configReads = 0

    /** What one run of the app holds; another one is the app after its process ended. */
    private inner class App(scope: CoroutineScope) {
        val own = OwnFaceCheck(api, marks, clock) { configReads++ }
        private val clips = FaceClips(dir, scope, Diag.Silent, io = EmptyCoroutineContext)
        private val sender = FaceSender(api, storage, clock, Diag.Silent, io = EmptyCoroutineContext)

        fun page(saved: SavedStateHandle = SavedStateHandle()) = FaceCheckModel(api, own, sender, clips, clock, saved)
    }

    private fun TestScope.app() = App(backgroundScope)

    private fun TestScope.settle() {
        advanceUntilIdle()
        runCurrent()
    }

    private val FaceCheckModel.place: FacePlace get() = ui.value.place

    private fun FaceCheckModel.page(): FacePage = ui.value.page(clock.now())

    private fun films(): List<String> = dir.list().orEmpty().toList()

    /** Starts: what the day has three of. */
    private fun starts(): Int = api.log.count { it == "start" }

    /** Through the camera to a film that can be looked at. */
    private fun TestScope.film(model: FaceCheckModel, camera: FakeCamera = FakeCamera()) {
        if (model.place !is FacePlace.Filming) model.toCamera()
        model.ready()
        settle()
        model.film(camera, seconds = 4)
        settle()
    }

    private fun TestScope.filmed(app: App = app(), saved: SavedStateHandle = SavedStateHandle()): FaceCheckModel {
        val model = app.page(saved)
        settle()
        film(model)
        assertTrue(model.place is FacePlace.Looking)
        assertEquals(1, films().size)
        return model
    }

    /** The page goes for good, as its entry leaves the back stack. */
    private fun TestScope.leave(model: FaceCheckModel) {
        ViewModelStore().apply { put("face", model) }.clear()
        settle()
    }

    /** What Android hands to the process after this one. */
    private fun SavedStateHandle.afterDeath() = SavedStateHandle(keys().associateWith { get<Any?>(it) })

    // MARK: - Starting

    @Test
    fun nothingIsStartedBeforeTheTapInFrontOfTheCamera() = runTest(dispatcher) {
        val model = app().page()
        settle()
        assertEquals(FacePage.Why(superLike = false), model.page())
        model.toCamera()
        settle()
        assertEquals("in front of the camera, and nothing has been asked", 0, starts())
        model.ready()
        model.ready()
        settle()
        assertEquals("two taps are one start", 1, starts())
        assertEquals(FacePlace.Filming(Shot.Counting(3), take = 1), model.place)
    }

    @Test
    fun aLostAnswerIsNeverAskedForAgainWithoutATap() = runTest(dispatcher) {
        api.refuse("start", offline())
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        assertEquals(FacePlace.Filming(Shot.Framing), model.place)
        assertEquals(FaceTrouble.Offline, model.ui.value.trouble)
        advanceTimeBy(Duration.ofHours(1).toMillis())
        settle()
        assertEquals(1, starts())
        model.ready()
        settle()
        assertEquals(2, starts())
        assertNull(model.ui.value.trouble)
    }

    @Test
    fun goingBackAndComingAgainWhileTheMovementsAreOnTheirWayPaysOnce() = runTest(dispatcher) {
        api.slowStart = CompletableDeferred()
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        assertEquals(FacePlace.Filming(Shot.Asking), model.place)
        model.back()
        model.toCamera()
        model.ready()
        settle()
        assertEquals("the one on its way answers this tap too", 1, starts())
        assertEquals(FacePlace.Filming(Shot.Asking), model.place)
        api.slowStart?.complete(Unit)
        settle()
        assertEquals(FacePlace.Filming(Shot.Counting(3), take = 1), model.place)
        assertEquals(1, starts())
    }

    @Test
    fun aStartThatFailsAnswersEveryTapThatWaitedForIt() = runTest(dispatcher) {
        api.slowStart = CompletableDeferred()
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        model.back()
        model.toCamera()
        model.ready()
        settle()
        api.slowStart?.completeExceptionally(offline())
        settle()
        assertEquals("the second tap starts nothing behind the error of the first", 1, starts())
        assertEquals(FacePlace.Filming(Shot.Framing), model.place)
        assertEquals(FaceTrouble.Offline, model.ui.value.trouble)
        api.slowStart = null
        model.ready()
        settle()
        assertEquals("another tap does", 2, starts())
        assertEquals(FacePlace.Filming(Shot.Counting(3), take = 1), model.place)
    }

    @Test
    fun movementsThatArriveAfterThePageWasLeftWaitForItsReturn() = runTest(dispatcher) {
        api.slowStart = CompletableDeferred()
        val app = app()
        val model = app.page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        leave(model)
        api.slowStart?.complete(Unit)
        settle()
        val again = app.page()
        settle()
        assertTrue(again.ui.value.underWay)
        film(again)
        assertEquals("the server counted that start", 1, starts())
    }

    @Test
    fun whoLeftWhileTheMovementsWereOnTheirWaySaysAgainWhenToFilm() = runTest(dispatcher) {
        api.slowStart = CompletableDeferred()
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        // Another app is in front now.
        model.cut()
        api.slowStart?.complete(Unit)
        settle()
        assertEquals("nobody stands there: no countdown begins by itself", Shot.Framing, (model.place as FacePlace.Filming).shot)
        assertTrue(model.ui.value.underWay)
        assertNull("nothing was cut off", model.ui.value.trouble)
        film(model)
        assertTrue(model.place is FacePlace.Looking)
        assertEquals(1, starts())
    }

    @Test
    fun aStartThatIsRefusedSaysWhy() = runTest(dispatcher) {
        for ((error, trouble) in listOf(refusal(429, ProblemCodes.RATE_LIMITED) to FaceTrouble.TooFast, refusal(503, ProblemCodes.SERVICE_UNAVAILABLE) to FaceTrouble.Busy, refusal(500, "internal") to FaceTrouble.Busy)) {
            api.refuse("start", error)
            val model = app().page()
            settle()
            model.toCamera()
            model.ready()
            settle()
            assertEquals("the camera stays", FacePlace.Filming(Shot.Framing), model.place)
            assertEquals(trouble, model.ui.value.trouble)
        }
    }

    @Test
    fun withoutAnApprovedMainPhotoTheWayIsToThePhotos() = runTest(dispatcher) {
        api.refuse("start", refusal(422, ProblemCodes.MAIN_PHOTO_REQUIRED))
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        assertEquals(FacePlace.NoPhoto, model.place)
        // Back from the photos with one that is approved now.
        model.look()
        settle()
        assertEquals(FacePlace.Standing, model.place)
        assertEquals(FacePage.Why(superLike = false), model.page())
    }

    @Test
    fun aRefusedPhotoIsReadAgainSoThePageSaysWhatIsTrueOfIt() = runTest(dispatcher) {
        val model = app().page()
        settle()
        assertEquals(MainPhoto.Approved, model.ui.value.mainPhoto)
        // Another photo came first meanwhile, on another phone, and the team has not seen it.
        api.profile = FaceApi.ownProfile(PhotoStatus.Review)
        api.refuse("start", refusal(422, ProblemCodes.MAIN_PHOTO_REQUIRED))
        model.toCamera()
        model.ready()
        settle()
        assertEquals(FacePlace.NoPhoto, model.place)
        assertEquals("not «put one there»: it is there", MainPhoto.InReview, model.ui.value.mainPhoto)
    }

    @Test
    fun aPhotoThatIsKnownToBeMissingAsksForNoCamera() = runTest(dispatcher) {
        api.profile = FaceApi.ownProfile(PhotoStatus.Review)
        val waiting = app().page()
        settle()
        assertEquals(FacePage.NoPhoto(waiting = true), waiting.page())
        assertFalse(waiting.mayFilm())
        assertEquals(FacePlace.NoPhoto, waiting.place)

        api.refuse("me", offline())
        val unknown = app().page()
        settle()
        assertTrue("not known is no reason to refuse: the server says", unknown.mayFilm())
    }

    @Test
    fun theDaysStartsUsedUpSaysWhenTheNextOneOpens() = runTest(dispatcher) {
        val opens = clock.now().plusSeconds(3 * 3_600)
        api.refuse("start", refusal(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "face_check", "resetsAt" to opens, "canBuy" to false))
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        assertEquals(FacePlace.Standing, model.place)
        assertEquals(FacePage.TooMany(opens), model.page())
        clock.advance(3 * 3_600_000L + 1)
        assertEquals("it opens by itself", FacePage.Why(superLike = false), model.page())
    }

    @Test
    fun aPhoneWhoseClockIsAheadIsToldToWaitInsteadOfComingBackToTheStart() = runTest(dispatcher) {
        // By its clock the day is open again, by the server's it is not: without a word every «شروع» would lead back here.
        api.refuse("start", refusal(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "face_check", "resetsAt" to clock.now().minusSeconds(60), "canBuy" to false))
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        assertEquals(FacePlace.Filming(), model.place)
        assertEquals(FaceTrouble.TooFast, model.ui.value.trouble)
    }

    @Test
    fun aStartRefusedBecauseOneWaitsOrWasSaidYesShowsThat() = runTest(dispatcher) {
        for ((code, state) in listOf(ProblemCodes.FACE_CHECK_OPEN to VerificationStatus.Pending, ProblemCodes.ALREADY_VERIFIED to VerificationStatus.Verified)) {
            api.stands = Verification(VerificationStatus.None)
            api.refuse("start", refusal(409, code))
            val model = app().page()
            settle()
            model.toCamera()
            api.stands = Verification(state)
            model.ready()
            settle()
            assertEquals(FacePlace.Standing, model.place)
            assertEquals(state, model.ui.value.said?.state)
        }
    }

    @Test
    fun aFaceCheckThatWasSwitchedOffClosesThePageAndIsReadAgain() = runTest(dispatcher) {
        api.refuse("start", refusal(404, ProblemCodes.NOT_FOUND))
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        assertEquals(FacePlace.Closed, model.place)
        assertEquals(1, configReads)

        api.refuse("read", refusal(404, ProblemCodes.NOT_FOUND))
        val opened = app().page()
        settle()
        assertEquals("already while it is read", FacePlace.Closed, opened.place)
        assertEquals(2, configReads)
    }

    @Test
    fun switchedOffInTheMiddleWhatGoesOnStopsAndNothingBringsItBack() = runTest(dispatcher) {
        val sending = filmed()
        storage.gate = CompletableDeferred()
        sending.send()
        settle()
        assertTrue(sending.place is FacePlace.Sending)
        sending.close()
        assertEquals(FacePlace.Closed, sending.place)
        storage.gate?.completeExceptionally(offline())
        settle()
        assertEquals("the upload that broke off", FacePlace.Closed, sending.place)
        assertEquals(emptyList<String>(), films())

        api.stands = Verification(VerificationStatus.None)
        val filming = app().page()
        settle()
        filming.toCamera()
        filming.ready()
        settle()
        filming.film(FakeCamera(), seconds = 4)
        advanceTimeBy(5_000)
        filming.close()
        settle()
        assertEquals("the film that was being made", FacePlace.Closed, filming.place)
        assertEquals(emptyList<String>(), films())
    }

    @Test
    fun aMovementThisBuildDoesNotKnowIsNotFilmed() = runTest(dispatcher) {
        api.prompts = listOf(VerificationPrompt.Smile, VerificationPrompt.Unknown)
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        assertEquals(FacePlace.OldApp, model.place)
    }

    // MARK: - Filming

    @Test
    fun whoIsAskedForTheCameraOnceMoreStillReadsWhyTheyFilmAgain() = runTest(dispatcher) {
        val model = app().page()
        settle()
        film(model, FakeCamera(end = FilmEnd.TooHeavy))
        assertEquals(FaceTrouble.TooHeavy, model.ui.value.trouble)
        // The permission was for one time only, and the system asked again over the page.
        model.toCamera()
        assertEquals(FaceTrouble.TooHeavy, model.ui.value.trouble)
        model.back()
        model.toCamera()
        assertNull("another visit begins without it", model.ui.value.trouble)
    }

    @Test
    fun theMovementsComeInTheServersOrderEachForItsSeconds() = runTest(dispatcher) {
        api.prompts = listOf(VerificationPrompt.Blink, VerificationPrompt.TurnRight)
        val model = app().page()
        settle()
        val seen = mutableListOf<Pair<Long, Shot>>()
        backgroundScope.launch {
            model.ui.collect { ui ->
                val shot = (ui.place as? FacePlace.Filming)?.shot ?: return@collect
                if (shot != Shot.Framing && shot != Shot.Asking && seen.lastOrNull()?.second != shot) seen += currentTime to shot
            }
        }
        val camera = FakeCamera(opens = 500)
        film(model, camera)
        assertEquals(
            listOf(
                0L to Shot.Counting(3),
                1_000L to Shot.Counting(2),
                2_000L to Shot.Counting(1),
                // Not before the film runs: a movement is asked for when it can be seen.
                3_500L to Shot.Moving(VerificationPrompt.Blink, 0, 2, 4_000),
                7_500L to Shot.Moving(VerificationPrompt.TurnRight, 1, 2, 4_000),
                11_500L to Shot.Ending,
            ),
            seen,
        )
        assertEquals("both movements and a moment more", listOf(8_700L), camera.films)
        assertTrue(model.place is FacePlace.Looking)
    }

    @Test
    fun aCameraThatNeverAnswersIsNotWaitedForForEver() = runTest(dispatcher) {
        val model = app().page()
        settle()
        film(model, FakeCamera(opens = 60_000))
        assertEquals(FacePlace.Filming(Shot.Framing), model.place)
        assertEquals(FaceTrouble.CutOff, model.ui.value.trouble)
        assertEquals(emptyList<String>(), films())
    }

    @Test
    fun aFilmThatWasCutOffIsDeletedAndTheNextOneCostsNothing() = runTest(dispatcher) {
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        model.film(FakeCamera(), seconds = 4)
        advanceTimeBy(5_000)
        assertTrue((model.place as FacePlace.Filming).shot is Shot.Moving)
        assertEquals(1, films().size)
        // The app went out of sight.
        model.cut()
        settle()
        assertEquals(FacePlace.Filming(Shot.Framing), model.place)
        assertEquals(FaceTrouble.CutOff, model.ui.value.trouble)
        assertEquals(emptyList<String>(), films())
        film(model)
        assertTrue(model.place is FacePlace.Looking)
        assertEquals("the same movements, the same start", 1, starts())
    }

    @Test
    fun aFilmThatOutgrewTheLimitIsMadeAgainLighter() = runTest(dispatcher) {
        val model = app().page()
        settle()
        film(model, FakeCamera(end = FilmEnd.TooHeavy))
        assertEquals(FaceTrouble.TooHeavy, model.ui.value.trouble)
        assertTrue(model.ui.value.light)
        assertEquals(emptyList<String>(), films())
        assertEquals(1, starts())
    }

    @Test
    fun aFilmFitsWhateverItsSecondsAre() {
        for (seconds in 3..5) {
            val whole = seconds * 2 + FaceCheckModel.TAIL_MS / 1_000.0
            val usual = FaceCheckModel.bitRate(seconds, light = false)
            assertTrue("$seconds s leave room for what an encoder adds", usual / 8 * whole <= VerificationUpload.MAX_BYTES * 0.76)
            assertTrue(FaceCheckModel.bitRate(seconds, light = true) < usual)
            assertTrue("the server opens nothing shorter or longer", whole * 1_000 in VerificationUpload.MIN_MS.toDouble()..VerificationUpload.MAX_MS.toDouble())
        }
        assertEquals("what the server's side advises", 1_500_000, FaceCheckModel.bitRate(4, light = false))
    }

    // MARK: - Sending

    @Test
    fun oneTapSendsItAndTheFilmGoesTheMomentTheServerHasIt() = runTest(dispatcher) {
        val app = app()
        val model = filmed(app)
        model.send()
        assertEquals(0f, (model.place as FacePlace.Sending).share)
        settle()
        assertEquals(listOf("read", "start", "link c1 1000", "submit c1"), api.asked)
        assertEquals(FacePlace.Standing, model.place)
        assertEquals(FacePage.Waiting(just = true), model.page())
        assertEquals(emptyList<String>(), films())
        assertNull("the movements were for that film", app.own.ticket)
        assertTrue(app.own.remember().waits(clock.nowMillis()))
    }

    @Test
    fun aLostNetworkKeepsTheFilmForTheNextTap() = runTest(dispatcher) {
        val model = filmed()
        repeat(3) { storage.failures += offline() }
        model.send()
        settle()
        assertTrue(model.place is FacePlace.Held)
        assertEquals(FaceTrouble.Offline, model.ui.value.trouble)
        assertEquals(1, films().size)
        model.send()
        settle()
        assertEquals(FacePage.Waiting(just = true), model.page())
        assertEquals(emptyList<String>(), films())
        assertEquals(1, starts())
    }

    @Test
    fun aFilmTheServerCannotUseIsMadeAgainWithTheSameMovements() = runTest(dispatcher) {
        for ((error, trouble) in listOf(refusal(413, ProblemCodes.PAYLOAD_TOO_LARGE) to FaceTrouble.TooHeavy, refusal(415, ProblemCodes.UNSUPPORTED_MEDIA_TYPE) to FaceTrouble.Unreadable)) {
            api.log.clear()
            api.stands = Verification(VerificationStatus.None)
            val model = filmed()
            api.refuse("submit", error)
            model.send()
            settle()
            assertEquals(FacePlace.Filming(Shot.Framing), model.place)
            assertEquals(trouble, model.ui.value.trouble)
            assertEquals(emptyList<String>(), films())
            film(model)
            assertEquals(1, starts())
            leave(model)
        }
    }

    @Test
    fun anHourThatIsOverAsksForAnotherFilmWhenOneMayBeMade() = runTest(dispatcher) {
        val model = filmed()
        api.stands = Verification(VerificationStatus.None)
        api.refuse("link", refusal(404, ProblemCodes.NOT_FOUND))
        model.send()
        settle()
        assertEquals(FacePlace.Filming(Shot.Framing), model.place)
        assertEquals(FaceTrouble.Late, model.ui.value.trouble)
        assertEquals(emptyList<String>(), films())
        model.ready()
        settle()
        assertEquals("its movements went with it", 2, starts())
    }

    @Test
    fun anHourThatIsOverWithNoStartsLeftSaysWhen() = runTest(dispatcher) {
        val opens = clock.now().plusSeconds(7_200)
        val model = filmed()
        api.stands = Verification(VerificationStatus.None, nextStartAt = opens)
        api.refuse("link", refusal(404, ProblemCodes.NOT_FOUND))
        model.send()
        settle()
        assertEquals(FacePlace.Standing, model.place)
        assertEquals(FacePage.TooMany(opens), model.page())
        assertEquals(emptyList<String>(), films())
    }

    @Test
    fun aFilmThatArrivedAfterAllIsNotSentTwice() = runTest(dispatcher) {
        val model = filmed()
        // The submit arrived and its answer did not; the check is no longer one to send to.
        api.stands = Verification(VerificationStatus.Pending, checkId = "c1")
        api.refuse("link", refusal(404, ProblemCodes.NOT_FOUND))
        model.send()
        settle()
        assertEquals(FacePage.Waiting(just = false), model.page())
        assertEquals(emptyList<String>(), films())
    }

    @Test
    fun aMainPhotoThatIsGoneMeanwhileLeadsToThePhotos() = runTest(dispatcher) {
        val model = filmed()
        api.refuse("submit", refusal(422, ProblemCodes.MAIN_PHOTO_REQUIRED))
        model.send()
        settle()
        assertEquals(FacePlace.NoPhoto, model.place)
        assertEquals(emptyList<String>(), films())
        // With another one approved within the hour, the check is still there to be filmed.
        model.look()
        settle()
        film(model)
        assertEquals("a photo costs no start", 1, starts())
    }

    // MARK: - Every way out deletes the film

    @Test
    fun leavingDeletesTheFilmWhereverItStands() = runTest(dispatcher) {
        val looking = filmed()
        leave(looking)
        assertEquals("looked at", emptyList<String>(), films())

        val held = filmed()
        repeat(3) { storage.failures += offline() }
        held.send()
        settle()
        assertTrue(held.place is FacePlace.Held)
        leave(held)
        assertEquals("held", emptyList<String>(), films())

        val sending = filmed()
        storage.gate = CompletableDeferred()
        sending.send()
        settle()
        assertEquals(0.5f, (sending.place as FacePlace.Sending).share)
        leave(sending)
        assertEquals("on its way up", emptyList<String>(), films())
        assertFalse("and it is not submitted behind the person's back", api.log.last().startsWith("submit"))
    }

    @Test
    fun steppingBackFromTheCameraDeletesWhatWasBeingFilmed() = runTest(dispatcher) {
        val model = app().page()
        settle()
        model.toCamera()
        model.ready()
        settle()
        model.film(FakeCamera(), seconds = 4)
        advanceTimeBy(5_000)
        assertEquals(1, films().size)
        assertTrue(model.back())
        settle()
        assertEquals(FacePlace.Standing, model.place)
        assertEquals(emptyList<String>(), films())
        assertFalse("from here the page itself is left", model.back())
    }

    @Test
    fun filmingAgainDeletesTheOneBefore() = runTest(dispatcher) {
        val model = filmed()
        val first = films().single()
        model.again()
        settle()
        assertEquals(emptyList<String>(), films())
        film(model)
        assertEquals(1, films().size)
        assertFalse(first in films())
        assertEquals("another film of the same movements costs nothing", 1, starts())
    }

    @Test
    fun aFilmThatCanNoLongerBeSentGoesByItself() = runTest(dispatcher) {
        val app = app()
        val model = filmed(app)
        // Another phone sent one.
        api.stands = Verification(VerificationStatus.Pending, checkId = "c9")
        app.own.read()
        settle()
        assertEquals(FacePage.Waiting(just = false), model.page())
        assertEquals(FacePlace.Standing, model.place)
        assertEquals(emptyList<String>(), films())
    }

    // MARK: - An ended process

    @Test
    fun anEndedProcessComesBackToItsFilm() = runTest(dispatcher) {
        val saved = SavedStateHandle()
        filmed(saved = saved)
        val back = app().page(saved.afterDeath())
        settle()
        val place = back.place as FacePlace.Looking
        assertTrue("and says that it was not sent", place.left)
        back.send()
        settle()
        assertEquals("the check it was made for", "submit c1", api.log.last())
        assertEquals(1, starts())
        assertEquals(emptyList<String>(), films())
    }

    @Test
    fun anEndedProcessInFrontOfTheCameraComesBackThereWithItsMovements() = runTest(dispatcher) {
        api.prompts = listOf(VerificationPrompt.TurnRight, VerificationPrompt.Blink)
        val saved = SavedStateHandle()
        val model = app().page(saved)
        settle()
        model.toCamera()
        model.ready()
        settle()
        val back = app().page(saved.afterDeath())
        settle()
        assertEquals(FacePlace.Filming(Shot.Framing), back.place)
        assertTrue(back.ui.value.underWay)
        val seen = mutableListOf<VerificationPrompt>()
        backgroundScope.launch { back.ui.collect { ui -> ((ui.place as? FacePlace.Filming)?.shot as? Shot.Moving)?.let { seen += it.prompt } } }
        film(back)
        assertEquals(listOf(VerificationPrompt.TurnRight, VerificationPrompt.Blink), seen.distinct())
        assertEquals(1, starts())
    }

    @Test
    fun aFilmThePhoneClearedAwayMeanwhileIsMadeAgainWithTheSameMovements() = runTest(dispatcher) {
        val saved = SavedStateHandle()
        filmed(saved = saved)
        dir.deleteRecursively()
        val back = app().page(saved.afterDeath())
        settle()
        assertEquals(FacePlace.Filming(Shot.Framing), back.place)
        assertEquals("and it says what became of it", FaceTrouble.CutOff, back.ui.value.trouble)
        film(back)
        assertTrue(back.place is FacePlace.Looking)
        assertEquals(1, starts())
    }

    @Test
    fun leavingThePageKeepsTheMovementsForTheirHour() = runTest(dispatcher) {
        val app = app()
        leave(filmed(app))
        val again = app.page()
        settle()
        assertEquals("still offered though the day may be used up", FacePage.Half, again.page())
        film(again)
        assertEquals(1, starts())
        leave(again)

        clock.advance(Duration.ofHours(1).toMillis())
        val late = app.page()
        settle()
        assertFalse(late.ui.value.underWay)
        film(late)
        assertEquals("an hour later they are over", 2, starts())
    }

    @Test
    fun aPhoneWhoseClockIsWrongDoesNotUseUpTheDay() {
        fun lives(off: Duration): Duration {
            val ticket = VerificationTicket("c1", listOf(VerificationPrompt.Smile, VerificationPrompt.Blink), clock.now().plus(off).plusSeconds(3_600))
            return Duration.ofMillis(HeldTicket.of(ticket, clock).until - clock.nowMillis())
        }
        assertEquals(Duration.ofHours(1), lives(Duration.ZERO))
        assertEquals("a phone two days ahead", Duration.ofMinutes(55), lives(Duration.ofDays(-2)))
        assertEquals("a phone two days behind", Duration.ofMinutes(55), lives(Duration.ofDays(2)))
    }

    // MARK: - The camera's permission

    @Test
    fun aCameraRefusedTwiceIsAskedForInThePhonesSettings() = runTest(dispatcher) {
        val model = app().page()
        settle()
        model.cameraRefused(explain = true, waited = 2_000)
        assertEquals("the system would ask once more", FacePlace.NoCamera(asks = true), model.place)
        model.cameraRefused(explain = false, waited = 2_000)
        assertEquals(FacePlace.NoCamera(asks = false), model.place)
        // Allowed there, and back.
        model.toCamera()
        assertEquals(FacePlace.Filming(Shot.Framing), model.place)
        assertEquals("none of it costs a start", 0, starts())
    }

    @Test
    fun aQuestionTheSystemNeverShowedLeadsStraightToTheSettings() = runTest(dispatcher) {
        val refusedLongAgo = app().page()
        settle()
        refusedLongAgo.cameraRefused(explain = false, waited = 40)
        assertEquals(FacePlace.NoCamera(asks = false), refusedLongAgo.place)

        val wavedAway = app().page()
        settle()
        wavedAway.cameraRefused(explain = false, waited = 2_000)
        assertEquals("only waved away: it can be asked again", FacePlace.NoCamera(asks = true), wavedAway.place)
        assertTrue(wavedAway.back())
        assertEquals(FacePlace.Standing, wavedAway.place)
    }

    // MARK: - How things stand

    @Test
    fun anAnswerThatCannotBeReadIsAskedForAgainWithATap() = runTest(dispatcher) {
        api.refuse("read", offline())
        val model = app().page()
        settle()
        assertEquals(FacePage.Unread(FaceTrouble.Offline), model.page())
        model.read()
        settle()
        assertEquals(FacePage.Why(superLike = false), model.page())
    }

    @Test
    fun aYesIsCelebratedOnceWithTheGiftThatWasPromised() = runTest(dispatcher) {
        api.stands = Verification(VerificationStatus.None, superLike = true)
        val app = app()
        val model = app.page()
        settle()
        assertEquals(FacePage.Why(superLike = true), model.page())
        api.stands = Verification(VerificationStatus.Verified, decidedAt = clock.now())
        model.look()
        settle()
        assertEquals(FacePage.Yes(OwnFaceCheck.Joy(superLike = true)), model.page())
        leave(model)
        val later = app.page()
        settle()
        assertEquals("seen once", FacePage.Yes(null), later.page())
    }

    @Test
    fun puttingItOffIsKeptThoughThePageGoesWithTheSameTap() = runTest(dispatcher) {
        val app = app()
        val model = app.page()
        settle()
        model.later()
        ViewModelStore().apply { put("face", model) }.clear()
        settle()
        assertTrue(app.own.remember().putOff(clock.nowMillis(), days = 7))
    }
}
