package app.core.feature.call

import android.content.Context
import android.view.accessibility.AccessibilityManager
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.media.LocalRemoteImages
import app.core.model.CallKind
import app.core.model.Controls
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A video call's page: the buttons make way for the picture and come back, and one's own picture is never on them. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class CallVideoTest {

    @get:Rule val compose = createComposeRule()

    private val app: Context get() = ApplicationProvider.getApplicationContext()
    private val actions = RecordedActions()
    private val theirs = picture("theirs", Color.Gray)
    private val own = picture("own", Color.DarkGray)
    private var pictures by mutableStateOf(CallPictures(theirs, own))
    private var state by mutableStateOf(
        CallScreenState(
            CallPhase.Live(at(0)), incoming = false, kind = CallKind.Video, peer = CallPeer("500", "Negar", peerId = "bnegar2kq7xm4"),
            cameraOn = true, speakerOn = true, safety = true,
        ),
    )

    private fun picture(key: String, colour: Color) = CallPicture(key) { modifier, _ -> Box(modifier.background(colour)) }

    private fun show(controls: Controls = Controls.Own) {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalControls provides ControlsHere(controls)) {
                    CallScreen(state, actions, pictures = pictures, now = { at(65_000) })
                }
            }
        }
    }

    private fun later(ms: Long) {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(ms)
        compose.waitForIdle()
    }

    private fun there(vararg tags: String) = tags.forEach { compose.onNodeWithTag(it, useUnmergedTree = true).assertIsDisplayed() }

    private fun gone(vararg tags: String) = tags.forEach { compose.onAllNodesWithTag(it, useUnmergedTree = true).assertCountEquals(0) }

    // MARK: - The buttons make way

    @Test
    fun theButtonsLeaveThePictureFreeAndComeBackOnATap() {
        show()
        later(3_800)
        there(CallTags.STATUS, CallTags.MUTE, CallTags.HANG_UP, CallTags.MENU)
        later(800)
        gone(CallTags.STATUS, CallTags.MUTE, CallTags.HANG_UP, CallTags.MENU)
        // One's own picture is no button: it stays.
        there(CallTags.PICTURE, CallTags.SELF_VIEW)
        compose.onNodeWithTag(CallTags.PICTURE_TAP).performClick()
        later(400)
        there(CallTags.STATUS, CallTags.MUTE, CallTags.HANG_UP, CallTags.MENU)
        // And away at once with another tap.
        compose.onNodeWithTag(CallTags.PICTURE_TAP).performClick()
        later(400)
        gone(CallTags.STATUS, CallTags.MUTE, CallTags.HANG_UP, CallTags.MENU)
        assertEquals("a tap on the picture presses nothing", emptyList<String>(), actions.calls)
    }

    @Test
    fun aDoubleTapOnThePictureBringsThemBackAndPressesNone() {
        show()
        val ends = bounds(CallTags.HANG_UP).center
        for (gap in listOf(70L, 170L, 280L)) {
            later(5_000)
            gone(CallTags.HANG_UP)
            compose.tapsTwice(ends, gap)
            later(400)
            assertEquals("$gap ms apart", emptyList<String>(), actions.calls)
            there(CallTags.HANG_UP)
        }
        // Seen again, it ends the call as ever.
        compose.onNodeWithTag(CallTags.SCREEN).performTouchInput { click(ends) }
        compose.waitForIdle()
        assertEquals(listOf("hangUp"), actions.calls)
    }

    @Test
    fun aTouchKeepsThemAWholeWaitLonger() {
        show()
        later(3_500)
        compose.onNodeWithTag(CallTags.MUTE).performClick()
        later(3_500)
        there(CallTags.MUTE)
        later(1_200)
        gone(CallTags.MUTE)
        assertEquals(listOf("mute"), actions.calls)
    }

    @Test
    fun theySitStillWhileSomethingWaitsToBeReadOrAnswered() {
        show()
        for (waits in listOf<CallScreenState.() -> CallScreenState>(
            { copy(toast = "Report sent.") },
            { copy(degraded = CallDegradation.MICROPHONE_REFUSED) },
            { copy(onHold = true) },
            { copy(phase = CallPhase.Live(at(0), peerAway = true)) },
            { copy(phase = CallPhase.Live(at(0), reconnecting = true)) },
        )) {
            val free = state
            state = free.waits()
            later(10_000)
            there(CallTags.HANG_UP)
            state = free
            compose.waitForIdle()
        }
        compose.onNodeWithTag(CallTags.MENU).performClick()
        later(10_000)
        there(CallTags.MENU_SHEET, CallTags.HANG_UP)
    }

    @Test
    fun whatShouldBeKnownStaysWithTheNameWhenTheButtonsGo() {
        state = state.copy(weakNetwork = true)
        show()
        later(5_000)
        gone(CallTags.HANG_UP)
        compose.onNodeWithText("Negar", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("The sound is weak. Give it a moment.", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    fun withoutTheirPictureThereIsNothingToMakeWayFor() {
        pictures = CallPictures(own = own)
        show()
        later(20_000)
        there(CallTags.MUTE, CallTags.HANG_UP, CallTags.MENU)
        gone(CallTags.PICTURE_TAP)
    }

    private fun withTalkBack() = shadowOf(app.getSystemService(AccessibilityManager::class.java)).setTouchExplorationEnabled(true)

    @Test
    fun withTalkBackNothingHides() {
        withTalkBack()
        show()
        later(20_000)
        there(CallTags.MUTE, CallTags.HANG_UP, CallTags.MENU)
        gone(CallTags.PICTURE_TAP)
    }

    @Test
    fun thePanelSaysHowSoonTheyGo() {
        show(Controls(JsonObject(mapOf("calls.video_buttons_seconds" to JsonPrimitive(10)))))
        later(9_000)
        there(CallTags.HANG_UP)
        later(2_000)
        gone(CallTags.HANG_UP)
    }

    // MARK: - One's own picture

    private fun bounds(tag: String): Rect = compose.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot

    /** What TalkBack offers on the card, done. */
    private fun act(@StringRes label: Int) {
        val wanted = app.getString(label)
        val action = compose.onNodeWithTag(CallTags.SELF_VIEW).fetchSemanticsNode().config[SemanticsActions.CustomActions].first { it.label == wanted }
        compose.runOnUiThread { action.action() }
        compose.waitForIdle()
    }

    /** In every corner, in every size, moved as TalkBack moves it: on the screen, and on none of the call's buttons nor on the name. */
    private fun clearEverywhere() {
        withTalkBack()
        show()
        val screen = bounds(CallTags.SCREEN)
        val buttons = listOf(CallTags.FLIP, CallTags.MUTE, CallTags.HANG_UP, CallTags.CAMERA, CallTags.MESSAGE, CallTags.MENU, CallTags.STATUS)
        repeat(3) { act(R.string.call_self_smaller) }
        val sizes = mutableSetOf<Int>()
        repeat(6) {
            val corners = mutableSetOf<Pair<Boolean, Boolean>>()
            repeat(4) {
                val card = bounds(CallTags.SELF_VIEW)
                corners += (card.center.x < screen.center.x) to (card.center.y < screen.center.y)
                sizes += card.width.toInt()
                assertTrue("$card leaves $screen", card.left >= 0f && card.top >= 0f && card.right <= screen.right && card.bottom <= screen.bottom)
                buttons.forEach { assertFalse("the card $card lies on $it ${bounds(it)}", card.overlaps(bounds(it))) }
                act(R.string.call_self_move)
            }
            assertEquals("every corner was tried", 4, corners.size)
            act(R.string.call_self_larger)
        }
        assertTrue("several sizes were tried: $sizes", sizes.size >= 4)
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp")
    fun onesOwnPictureIsNeverOnAButtonOfTheSmallestPhone() = clearEverywhere()

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp", fontScale = 1.5f)
    fun norInPersianWithLargeText() = clearEverywhere()

    @Test
    fun norOnALargePhone() = clearEverywhere()

    @Test
    @Config(qualifiers = "w320dp-h640dp")
    fun withoutTheirPictureTheirFaceKeepsClearOfTheCard() {
        pictures = CallPictures(own = own)
        show()
        val card = bounds(CallTags.SELF_VIEW)
        for (tag in listOf(CallTags.STATUS, CallTags.FACE_SILHOUETTE)) assertFalse(tag, card.overlaps(bounds(tag)))
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp")
    fun letGoOverTheButtonsItComesToRestAboveThem() {
        show()
        val before = bounds(CallTags.SELF_VIEW)
        compose.onNodeWithTag(CallTags.SELF_VIEW).performTouchInput {
            down(center)
            repeat(20) { moveBy(Offset(width / 12f, height / 6f)) }
            // Held still before it is let go: no throw.
            advanceEventTime(400)
            moveBy(Offset.Zero)
            up()
        }
        compose.waitForIdle()
        val card = bounds(CallTags.SELF_VIEW)
        assertTrue("it went down: $before then $card", card.top > before.bottom)
        for (tag in listOf(CallTags.FLIP, CallTags.MUTE, CallTags.HANG_UP, CallTags.CAMERA, CallTags.MESSAGE)) assertFalse(tag, card.overlaps(bounds(tag)))
    }

    @Test
    fun aTapOnTheCardSwapsTheTwoPictures() {
        show()
        fun says() = compose.onNodeWithTag(CallTags.SELF_VIEW).fetchSemanticsNode().config[SemanticsProperties.StateDescription]
        assertEquals("Negar fills the screen", says())
        compose.onNodeWithTag(CallTags.SELF_VIEW).performTouchInput { click() }
        // A tap waits for the second one of a double tap.
        later(600)
        assertEquals("You fill the screen", says())
        compose.onNodeWithTag(CallTags.SELF_VIEW).performTouchInput { click() }
        later(600)
        assertEquals("Negar fills the screen", says())
    }

    // MARK: - Smaller: the bubble and the window

    private fun small(content: @Composable () -> Unit) = compose.setContent {
        AppTheme(template = Templates.of(Templates.NEON)) { CompositionLocalProvider(LocalRemoteImages provides false) { content() } }
    }

    @Test
    fun theBubbleSaysWhoTheTimeAndATapBringsTheCallBack() {
        var opened = 0
        small { FloatingCallBubble(state.copy(kind = CallKind.Audio, muted = true), null, onOpen = { opened++ }, now = { at(65_000) }) }
        val said = compose.onNodeWithTag(CallTags.BUBBLE).fetchSemanticsNode().config
        assertEquals("Return to the call with \u2068Negar\u2069", said[SemanticsProperties.ContentDescription].first())
        compose.onNodeWithText("01:05", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.BUBBLE).performClick()
        assertEquals(1, opened)
    }

    @Test
    fun theBubbleGoesToTheNearerSideWhenItIsLetGo() {
        small { FloatingCallBubble(state.copy(kind = CallKind.Audio), null, onOpen = {}, now = { at(65_000) }) }
        val start = bounds(CallTags.BUBBLE)
        fun drag(across: Float, down: Float) {
            compose.onNodeWithTag(CallTags.BUBBLE).performTouchInput {
                down(center)
                repeat(10) { moveBy(Offset(across / 10f, down / 10f)) }
                advanceEventTime(400)
                moveBy(Offset.Zero)
                up()
            }
            compose.waitForIdle()
        }
        // Not past the middle: back to its side, as low as it was taken.
        drag(across = -40f, down = 200f)
        val back = bounds(CallTags.BUBBLE)
        assertEquals(start.right, back.right, 1f)
        assertTrue("$start then $back", back.top > start.top + 100f)
        drag(across = -300f, down = 0f)
        assertTrue("on the other side", bounds(CallTags.BUBBLE).left < start.left / 4f)
    }

    @Test
    fun theWindowOverOtherAppsShowsTheTimeAndNoName() {
        small { PipCallView(state, null, now = { at(65_000) }) }
        compose.onNodeWithText("01:05", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Negar", useUnmergedTree = true).assertDoesNotExist()
    }
}
