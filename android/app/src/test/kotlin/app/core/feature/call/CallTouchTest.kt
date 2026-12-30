package app.core.feature.call

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.model.CallKind
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * One button tapped twice in a hurry, as many do it. The first tap changes
 * what lies under the finger: the ring's buttons give way to the call's, a
 * sheet comes up, the call is over. The second presses nothing of what came.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "fa-w411dp-h891dp")
class CallTouchTest {

    @get:Rule val compose = createComposeRule()

    private val pressed = RecordedActions()
    private val mahsa = CallPeer("500", "Mahsa", peerId = "member-7")
    private var state by mutableStateOf(CallScreenState(CallPhase.Ringing, incoming = true, kind = CallKind.Audio, peer = mahsa, safety = true))

    /** The call goes on as its buttons say. */
    private val actions = object : CallScreenActions by pressed {
        override fun answer() {
            pressed.answer()
            state = state.copy(phase = CallPhase.Connecting)
        }

        override fun answerVoiceOnly() {
            pressed.answerVoiceOnly()
            state = state.copy(phase = CallPhase.Connecting, cameraOn = false)
        }

        override fun hangUp() {
            pressed.hangUp()
            state = state.copy(phase = CallPhase.Ended(CallEnd.HUNG_UP), talked = if (state.phase is CallPhase.Live) 65 else null)
        }

        override fun retry() {
            pressed.retry()
            state = state.copy(phase = CallPhase.Placing, talked = null)
        }

        override fun reply(text: String) {
            pressed.reply(text)
            state = state.copy(phase = CallPhase.Ended(CallEnd.HUNG_UP), replied = text)
        }
    }

    @Before
    fun show() {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) { CallScreen(state, actions, now = { at(65_000) }) }
            }
        }
    }

    private fun incoming(kind: CallKind = CallKind.Audio) = CallScreenState(CallPhase.Ringing, incoming = true, kind = kind, peer = mahsa, cameraOn = kind == CallKind.Video, safety = true)
    private fun live() = CallScreenState(CallPhase.Live(at(0)), incoming = false, kind = CallKind.Audio, peer = mahsa, safety = true)
    private fun over(end: CallEnd) = CallScreenState(CallPhase.Ended(end), incoming = false, kind = CallKind.Audio, peer = mahsa, safety = true)

    /** What a second tap pressed that nobody meant, one line each. */
    private val wrong = mutableListOf<String>()

    /**
     * From [start], [open]ed as far as it takes, [tag] is tapped twice, in
     * its middle and near its sides, fast and slowly: [expected] is all that
     * is pressed, and [stays] is there after it.
     */
    private fun twice(start: CallScreenState, tag: String, expected: List<String>, open: () -> Unit = {}, stays: String? = null) {
        for (across in listOf(0.5f, 0.2f, 0.8f)) for (gap in listOf(70L, 170L, 280L)) {
            state = start
            settle()
            open()
            pressed.calls.clear()
            val button = compose.onAllNodesWithTag(tag).onFirst().fetchSemanticsNode().boundsInRoot
            compose.tapsTwice(Offset(button.left + button.width * across, button.center.y), gap)
            settle()
            val gone = stays != null && compose.onAllNodesWithTag(stays).fetchSemanticsNodes().isEmpty()
            if (pressed.calls != expected || gone) wrong += "$tag at $across, $gap ms apart: ${pressed.calls}${if (gone) ", $stays gone" else ""}"
            // A sheet left open would lie over the next try.
            state = over(CallEnd.UNAVAILABLE)
            settle()
        }
    }

    /** What moves is at rest and the fingers are long gone. */
    private fun settle() {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
    }

    private fun tap(tag: String) {
        compose.onNodeWithTag(tag).performTouchInput { click() }
        settle()
    }

    private fun hurry() {
        twice(incoming(), CallTags.ANSWER, listOf("answer"))
        twice(incoming(CallKind.Video), CallTags.ANSWER, listOf("answer"))
        twice(incoming(CallKind.Video), CallTags.ANSWER_VOICE, listOf("answerVoiceOnly"))
        twice(live(), CallTags.HANG_UP, listOf("hangUp"))
        twice(over(CallEnd.NO_ANSWER), CallTags.RETRY, listOf("retry"))
        twice(over(CallEnd.CONNECTION_LOST), CallTags.RETRY, listOf("retry"))
        // Nothing was placed yet, so there is nobody to report: the button stands lower, where "End" will be.
        twice(over(CallEnd.OFFLINE).copy(safety = false), CallTags.RETRY, listOf("retry"))
        assertEquals("pressed by nobody", emptyList<String>(), wrong)
    }

    private fun hurryOnSheets() {
        twice(incoming(), CallTags.REPLY, emptyList(), stays = CallTags.REPLY_SHEET)
        twice(incoming(), CallTags.MENU, emptyList(), stays = CallTags.MENU_SHEET)
        twice(live(), CallTags.MENU, emptyList(), stays = CallTags.MENU_SHEET)
        twice(live(), CallTags.MENU_SAFETY, listOf("safety"), open = { tap(CallTags.MENU) })
        twice(live(), CallTags.MENU_REPORT, listOf("report"), open = { tap(CallTags.MENU) })
        assertEquals("pressed by nobody", emptyList<String>(), wrong)
    }

    @Test
    fun aSecondTapPressesNothingOfTheNextMoment() = hurry()

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp", fontScale = 1.5f)
    fun norOnASmallPhoneWithLargeText() = hurry()

    @Test
    @Config(qualifiers = "w411dp-h891dp")
    fun norFromLeftToRight() = hurry()

    @Test
    fun aSecondTapPressesNothingOfASheet() = hurryOnSheets()

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp", fontScale = 1.5f)
    fun norOfASheetOnASmallPhoneWithLargeText() = hurryOnSheets()

    @Test
    fun oneAnswerIsSentHoweverOftenItIsTapped() {
        twice(incoming(), CallTags.REPLY_ANSWER, listOf("reply:الان نمی‌تونم حرف بزنم، بعداً بهت زنگ می‌زنم"), open = { tap(CallTags.REPLY) })
        assertEquals("pressed by nobody", emptyList<String>(), wrong)
    }

    @Test
    fun aMomentLaterTheNewButtonsAreHeard() {
        state = incoming()
        settle()
        compose.onNodeWithTag(CallTags.ANSWER).performTouchInput { click() }
        compose.mainClock.advanceTimeBy(350)
        compose.onNodeWithTag(CallTags.HANG_UP).performTouchInput { click() }
        compose.waitForIdle()
        assertEquals(listOf("answer", "hangUp"), pressed.calls)
    }

    @Test
    fun aFingerThatWasDownBeforeTheAnswerStillEndsTheCall() {
        state = CallScreenState(CallPhase.Ringing, incoming = false, kind = CallKind.Audio, peer = mahsa, safety = true)
        settle()
        compose.onNodeWithTag(CallTags.HANG_UP).performTouchInput { down(center) }
        // They pick up just as it is pressed: it is the same button of the same moment.
        state = state.copy(phase = CallPhase.Live(at(0)))
        compose.mainClock.advanceTimeBy(60)
        compose.onNodeWithTag(CallTags.HANG_UP).performTouchInput { up() }
        compose.waitForIdle()
        assertEquals(listOf("hangUp"), pressed.calls)
    }

    @Test
    fun whoeverPressesWithoutAFingerIsHeardAtOnce() {
        state = incoming()
        settle()
        compose.mainClock.autoAdvance = false
        fun press(tag: String) {
            compose.onNodeWithTag(tag).performSemanticsAction(SemanticsActions.OnClick)
            compose.waitForIdle()
            compose.mainClock.advanceTimeBy(60)
        }
        press(CallTags.ANSWER)
        press(CallTags.HANG_UP)
        assertEquals(listOf("answer", "hangUp"), pressed.calls)
    }
}
