package app.core.feature.verify

import android.view.View
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.common.FakeClock
import app.core.model.Verification
import app.core.model.VerificationPrompt
import app.core.model.VerificationRefusal
import app.core.model.VerificationStatus
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * The page itself with a test's camera: one film for each take and none by
 * itself, a button that waits for the picture, the screen bright and awake
 * only in front of the camera, the ways back, and what each page leads to.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class FaceCheckScreenTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val calls = mutableListOf<String>()
    private var ui by mutableStateOf(FaceCheckUi())
    private var sight by mutableStateOf(FaceSight.Ready)
    private var bell by mutableStateOf(false)
    private var now by mutableStateOf(NOW)

    /** What the hand felt. */
    private val felt = mutableListOf<HapticFeedbackType>()
    private val hand = object : HapticFeedback {
        override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
            felt += hapticFeedbackType
        }
    }

    /** How often a player was asked for: each one starts black. */
    private var players = 0

    private inner class Camera : FaceCamera {
        override val sight: FaceSight get() = this@FaceCheckScreenTest.sight

        @Composable
        override fun Picture(modifier: Modifier) = Unit

        override suspend fun film(file: File, millis: Long, rolling: () -> Unit): FilmEnd = FilmEnd.Whole
    }

    private fun show(first: FaceCheckUi) {
        ui = first
        val camera = Camera()
        // The faces over the oval and the rings go on for ever.
        compose.mainClock.autoAdvance = false
        compose.setContent {
            AppTheme(template = Templates.White) { CompositionLocalProvider(LocalHapticFeedback provides hand) { Page(camera) } }
        }
        settle()
    }

    @Composable
    private fun Page(camera: FaceCamera) = FaceCheckScreen(
        ui = ui,
        now = now,
        tools = StageTools(camera = { camera }, film = { film, _ ->
            DisposableEffect(film) {
                players++
                onDispose { }
            }
        }),
        actions = FaceActions(
            onLeave = { calls += "leave" },
            onStart = { calls += "start" },
            onLater = { calls += "later" },
            onRead = { calls += "read" },
            onPhotos = { calls += "photos" },
            onUpdate = { calls += "update" },
            onSettings = { calls += "settings" },
            onNotifications = { calls += "notifications" },
            onStepBack = { calls += "step back" },
            onReady = { calls += "ready" },
            onAgain = { calls += "again" },
            onSend = { calls += "send" },
        ),
        onFilm = { calls += if (it === camera) "film" else "another camera" },
        modifier = Modifier.fillMaxSize(),
        muted = bell,
    )

    /** What was changed is seen first, and then has its time to move. */
    private fun settle() {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(800)
        compose.waitForIdle()
    }

    private fun turn(next: FaceCheckUi) {
        ui = next
        settle()
    }

    private fun str(@StringRes id: Int) = compose.activity.getString(id)

    private fun press(@StringRes id: Int) {
        compose.onNode(hasText(str(id)) and hasClickAction()).performClick()
        settle()
    }

    private fun back() {
        compose.onNodeWithContentDescription(str(R.string.action_back)).performClick()
        settle()
    }

    private fun systemBack() {
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        settle()
    }

    private fun said(state: VerificationStatus) = FaceCheckUi(said = Verification(state), mainPhoto = MainPhoto.Approved)

    private fun filming(shot: Shot, take: Int = 0) = FaceCheckUi(place = FacePlace.Filming(shot, take))

    private fun awake(): Boolean {
        fun kept(view: View): Boolean = view.keepScreenOn || (view as? android.view.ViewGroup)?.let { group -> (0 until group.childCount).any { kept(group.getChildAt(it)) } } == true
        return kept(compose.activity.window.decorView)
    }

    private val brightness: Float get() = compose.activity.window.attributes.screenBrightness

    @Test
    fun eachPageLeadsWhereItSays() {
        show(said(VerificationStatus.None))
        press(R.string.verify_start)
        press(R.string.verify_later)
        turn(FaceCheckUi(trouble = FaceTrouble.Offline))
        press(R.string.action_try_again)
        turn(said(VerificationStatus.None).copy(mainPhoto = MainPhoto.Missing))
        press(R.string.verify_no_photo_go)
        turn(FaceCheckUi(place = FacePlace.NoCamera(asks = true)))
        press(R.string.verify_camera_allow)
        turn(FaceCheckUi(place = FacePlace.NoCamera(asks = false)))
        press(R.string.action_open_settings)
        turn(FaceCheckUi(place = FacePlace.OldApp))
        press(R.string.update_required_action)
        turn(FaceCheckUi(place = FacePlace.Looking(FILM)))
        press(R.string.verify_send)
        press(R.string.verify_retake)
        turn(FaceCheckUi(place = FacePlace.Held(FILM), trouble = FaceTrouble.Offline))
        press(R.string.verify_send_again)
        assertEquals(listOf("start", "later", "read", "photos", "start", "settings", "update", "send", "again", "send"), calls)
    }

    @Test
    fun theButtonWaitsForThePicture() {
        sight = FaceSight.Opening
        show(filming(Shot.Framing))
        val ready = compose.onNode(hasText(str(R.string.verify_ready)) and hasClickAction())
        ready.assertIsNotEnabled()
        sight = FaceSight.Taken
        settle()
        compose.onNodeWithText(str(R.string.verify_camera_taken)).assertExists()
        ready.assertIsNotEnabled()
        sight = FaceSight.Ready
        settle()
        ready.assertIsEnabled()
        assertEquals("nothing is filmed, or asked for, by itself", emptyList<String>(), calls)
        press(R.string.verify_ready)
        assertEquals(listOf("ready"), calls)
    }

    @Test
    fun eachTakeIsFilmedOnceWithTheCameraOnThePage() {
        show(filming(Shot.Framing))
        turn(filming(Shot.Asking))
        assertEquals(emptyList<String>(), calls)
        turn(filming(Shot.Counting(3), take = 1))
        turn(filming(Shot.Counting(2), take = 1))
        turn(filming(Shot.Moving(VerificationPrompt.Smile, 0, 2, 4_000), take = 1))
        assertEquals(listOf("film"), calls)
        turn(filming(Shot.Framing))
        turn(filming(Shot.Counting(3), take = 2))
        assertEquals(listOf("film", "film"), calls)
    }

    @Test
    fun theMovementStandsOverTheOvalInWords() {
        show(filming(Shot.Counting(3), take = 1))
        for ((prompt, words) in listOf(
            VerificationPrompt.TurnRight to R.string.verify_turn_right,
            VerificationPrompt.TurnLeft to R.string.verify_turn_left,
            VerificationPrompt.Smile to R.string.verify_smile,
            VerificationPrompt.Blink to R.string.verify_blink,
        )) {
            turn(filming(Shot.Moving(prompt, 0, 2, 4_000), take = 1))
            compose.onNodeWithText(str(words)).assertExists()
        }
    }

    @Test
    fun theScreenIsBrightAndAwakeOnlyInFrontOfTheCamera() {
        show(said(VerificationStatus.None))
        val before = brightness
        assertFalse(awake())
        turn(filming(Shot.Framing))
        assertEquals(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_FULL, brightness, 0f)
        assertTrue(awake())
        turn(FaceCheckUi(place = FacePlace.Looking(FILM)))
        assertEquals(before, brightness, 0f)
        assertFalse(awake())
    }

    @Test
    fun theFilmPlaysOnFromTheFirstLookToTheLastByte() {
        show(FaceCheckUi(place = FacePlace.Looking(FILM)))
        assertEquals(1, players)
        ui = FaceCheckUi(place = FacePlace.Sending(FILM, 0f))
        compose.waitForIdle()
        compose.mainClock.advanceTimeByFrame()
        compose.waitForIdle()
        compose.onNodeWithText("0%").assertExists()
        turn(FaceCheckUi(place = FacePlace.Sending(FILM, 0.4f)))
        compose.onNodeWithText("40%").assertExists()
        turn(FaceCheckUi(place = FacePlace.Held(FILM), trouble = FaceTrouble.Offline))
        turn(FaceCheckUi(place = FacePlace.Sending(FILM, 0f)))
        assertEquals("the face does not blink black at each tap", 1, players)
        turn(FaceCheckUi(place = FacePlace.Filming()))
        turn(FaceCheckUi(place = FacePlace.Looking(File("another.mp4"))))
        assertEquals(2, players)
    }

    @Test
    fun aPhoneWithoutAFrontCameraSaysSoAndLeadsBack() {
        sight = FaceSight.Missing
        show(filming(Shot.Framing))
        compose.onNodeWithText(str(R.string.verify_camera_missing_title)).assertExists()
        press(R.string.action_ok)
        assertEquals(listOf("step back"), calls)
    }

    @Test
    fun backFromTheCameraIsOneStepAndFromThePageLeaves() {
        show(filming(Shot.Framing))
        back()
        systemBack()
        turn(FaceCheckUi(place = FacePlace.NoCamera(asks = true)))
        back()
        turn(said(VerificationStatus.None))
        back()
        assertEquals(listOf("step back", "step back", "step back", "leave"), calls)
    }

    @Test
    fun leavingAFilmIsAskedFirst() {
        show(FaceCheckUi(place = FacePlace.Looking(FILM)))
        systemBack()
        compose.onNodeWithText(str(R.string.verify_leave_title)).assertExists()
        press(R.string.verify_leave_stay)
        compose.onNodeWithText(str(R.string.verify_leave_title)).assertDoesNotExist()
        assertEquals(emptyList<String>(), calls)
        back()
        press(R.string.verify_leave_go)
        assertEquals(listOf("leave"), calls)
    }

    @Test
    fun theQuestionGoesWhenTheFilmArrivedMeanwhile() {
        show(FaceCheckUi(place = FacePlace.Sending(FILM, 0.9f)))
        back()
        compose.onNodeWithText(str(R.string.verify_leave_title)).assertExists()
        turn(said(VerificationStatus.Pending).copy(justSent = true))
        compose.onNodeWithText(str(R.string.verify_leave_title)).assertDoesNotExist()
        compose.onNodeWithText(str(R.string.verify_sent_title)).assertExists()
        turn(FaceCheckUi(place = FacePlace.Looking(FILM)))
        compose.onNodeWithText(str(R.string.verify_leave_title)).assertDoesNotExist()
    }

    @Test
    fun whileThePhoneKeepsNotificationsAwayThePageSaysSo() {
        show(said(VerificationStatus.Pending))
        compose.onNodeWithText(str(R.string.settings_notify_blocked)).assertDoesNotExist()
        bell = true
        settle()
        compose.onNodeWithText(str(R.string.settings_notify_blocked), substring = true).performScrollTo().performClick()
        settle()
        assertEquals(listOf("notifications"), calls)
    }

    @Test
    fun aClosedPageSaysWhenItOpensAndHasNoWayToTheCamera() {
        now = LocalDate.of(2027, 1, 5).atTime(12, 0).atZone(ZoneId.systemDefault()).toInstant()
        fun opensIn(hours: Long) = FaceCheckUi(said = Verification(VerificationStatus.None, nextStartAt = now.plusSeconds(hours * 3_600)), mainPhoto = MainPhoto.Approved)
        fun tomorrow() = compose.onNodeWithText(str(R.string.again_tomorrow).substringBefore('%'), substring = true)
        fun opens() = compose.onNodeWithText(str(R.string.verify_opens).substringBefore('%'), substring = true)
        show(opensIn(hours = 3))
        opens().assertExists()
        tomorrow().assertDoesNotExist()
        compose.onNodeWithText(str(R.string.verify_start)).assertDoesNotExist()
        turn(opensIn(hours = 20))
        opens().assertExists()
        tomorrow().assertExists()
    }

    @Test
    fun theHourItOpensComesWithoutATouch() {
        val clock = FakeClock(NOW.toEpochMilli())
        val opens = NOW.plusSeconds(60)
        var seen = Instant.EPOCH
        compose.mainClock.autoAdvance = false
        compose.setContent { seen = rememberNow(clock, opens) }
        settle()
        assertEquals(NOW, seen)
        clock.advance(60_001)
        compose.mainClock.advanceTimeBy(61_000)
        compose.waitForIdle()
        assertTrue("the page looks at the clock again when its hour comes", seen.isAfter(opens))
    }

    @Test
    fun aNoBecauseOfThePhotoLeadsToThePhotos() {
        show(FaceCheckUi(said = Verification(VerificationStatus.Refused, reason = VerificationRefusal.NotSamePerson, reasonText = "It does not look like your photo."), mainPhoto = MainPhoto.Approved))
        compose.onNodeWithText("It does not look like your photo.").assertExists()
        compose.onNodeWithText(str(R.string.verify_help_photo)).performScrollTo().performClick()
        settle()
        assertEquals(listOf("photos"), calls)
    }

    @Test
    fun theHandFeelsThatTheFilmArrivedAndTheYesButNotAPageThatIsOnlyOpenedAgain() {
        show(said(VerificationStatus.Pending))
        turn(said(VerificationStatus.Verified))
        assertEquals("nothing is new", emptyList<HapticFeedbackType>(), felt)
        turn(said(VerificationStatus.Pending).copy(justSent = true))
        assertEquals(listOf(HapticFeedbackType.Confirm), felt)
        turn(said(VerificationStatus.Verified).copy(joy = OwnFaceCheck.Joy(superLike = true)))
        settle()
        assertEquals(listOf(HapticFeedbackType.Confirm, HapticFeedbackType.Confirm), felt)
        compose.onNodeWithText(str(R.string.verify_yes_gift)).assertExists()
    }

    private companion object {
        val NOW: Instant = Instant.parse("2027-01-05T12:00:00Z")
        val FILM = File("film.mp4")
    }
}
