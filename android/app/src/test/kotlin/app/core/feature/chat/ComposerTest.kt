package app.core.feature.chat

import android.Manifest
import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.row
import app.core.media.LocalRemoteImages
import app.core.realtime.RealtimeHealth
import app.core.sync.ChatMessage
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The composer: the microphone under a finger (held it records and lets go
 * to send, slid to the start it throws away, slid up it goes on by itself, a
 * short tap is hands free from the start), and what an empty thread offers
 * to begin with.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ComposerTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val calls = mutableListOf<String>()
    private var recording by mutableStateOf<RecordingState?>(null)

    /** The thread is on the screen. */
    private var there by mutableStateOf(true)

    private val actions = Proxy.newProxyInstance(ChatActions::class.java.classLoader, arrayOf(ChatActions::class.java)) { self, method, args ->
        when (method.name) {
            "startRecording" -> {
                calls += "start"
                recording = RecordingState(0, 0f)
                true
            }
            "finishRecording" -> {
                calls += "send"
                recording = null
            }
            "cancelRecording" -> {
                calls += "cancel"
                recording = null
            }
            "send" -> {
                calls += "text:${args[0]}"
                true
            }
            "left" -> {
                calls += "left:${args[0]}"
            }
            "hashCode" -> 1
            "equals" -> self === args[0]
            "toString" -> "actions"
            else -> null
        }
    } as ChatActions

    @Before
    fun allowTheMicrophone() = shadowOf(ApplicationProvider.getApplicationContext<Application>()).grantPermissions(Manifest.permission.RECORD_AUDIO)

    private fun show(rows: List<ChatMessage> = listOf(row(1, mine = false, body = "Hey")), direction: LayoutDirection = LayoutDirection.Ltr, half: String = "", ended: Boolean = false) {
        val state = ChatUiState(
            me = ME,
            conversation = conversation(),
            items = buildTranscript(rows, emptyList(), conversation(), readReceipts = true, atTop = true, me = ME, zone = ChatTestData.zone),
            loading = false,
            moreOlder = false,
            ended = ended,
            connection = RealtimeHealth.CONNECTED,
        )
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalLayoutDirection provides direction) {
                    if (there) ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog, canRecord = true, recording = recording, half = half)
                }
            }
        }
    }

    /** The finger comes down on the microphone, which is under it from then on, whatever it is called. */
    private fun press() {
        compose.onNodeWithTag(RECORD_TAG).performTouchInput { down(center) }
        compose.waitForIdle()
        assertEquals("the recording starts with the finger, not when it leaves", listOf("start"), calls)
    }

    private fun move(by: Offset) {
        compose.onNodeWithTag(RECORDING_SEND_TAG).performTouchInput { moveBy(by, delayMillis = 400) }
        compose.waitForIdle()
    }

    private fun release(after: Long = 0) {
        compose.onNodeWithTag(RECORDING_SEND_TAG).performTouchInput {
            advanceEventTime(after)
            up()
        }
        compose.waitForIdle()
    }

    private val Int.px: Float get() = with(compose.density) { dp.toPx() }

    @Test
    fun aHeldMicrophoneSendsWhenTheFingerLeavesIt() {
        show()
        press()
        compose.onNodeWithText("Slide to cancel", useUnmergedTree = true).assertIsDisplayed()
        release(after = 1_000)
        assertEquals(listOf("start", "send"), calls)
        compose.onNodeWithTag(RECORD_TAG).assertIsDisplayed()
    }

    @Test
    fun aShortTapRecordsHandsFree() {
        show()
        // Down and up in one go: between two gestures the test's clock runs on past what a tap lasts.
        compose.onNodeWithTag(RECORD_TAG).performTouchInput {
            down(center)
            advanceEventTime(60)
            up()
        }
        compose.waitForIdle()
        assertEquals("still recording", listOf("start"), calls)
        compose.onNodeWithTag(RECORDING_CANCEL_TAG).assertIsDisplayed()
        compose.onNodeWithTag(RECORDING_SEND_TAG).performClick()
        assertEquals(listOf("start", "send"), calls)
    }

    @Test
    fun slidTowardTheStartItIsThrownAway() {
        show()
        press()
        move(Offset(-60.px, 0f))
        assertEquals("not far enough yet", listOf("start"), calls)
        move(Offset(-60.px, 0f))
        assertEquals(listOf("start", "cancel"), calls)
        compose.onNodeWithTag(RECORD_TAG).performTouchInput { up() }
        compose.waitForIdle()
        assertEquals("the finger leaving later does nothing", listOf("start", "cancel"), calls)
    }

    @Test
    fun inPersianTheStartIsTheRight() {
        show(direction = LayoutDirection.Rtl)
        press()
        move(Offset(-130.px, 0f))
        assertEquals("away from the start is no cancel", listOf("start"), calls)
        move(Offset(130.px + 120.px, 0f))
        assertEquals(listOf("start", "cancel"), calls)
    }

    @Test
    fun slidUpItGoesOnWithoutTheFinger() {
        show()
        press()
        move(Offset(0f, -90.px))
        release()
        assertEquals("locked: nothing was sent by letting go", listOf("start"), calls)
        compose.onNodeWithTag(RECORDING_CANCEL_TAG).performClick()
        assertEquals(listOf("start", "cancel"), calls)
    }

    @Test
    fun withoutTheHandsTheSameButtonStartsAndSends() {
        show()
        // TalkBack's double tap.
        compose.onNodeWithTag(RECORD_TAG).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        compose.onNodeWithTag(RECORDING_SEND_TAG).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf("start", "send"), calls)
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun theThreadStaysWhereItIsWhileTheMicrophoneIsHeld() = staysWhileHeld()

    @Test
    @Config(fontScale = 1.5f)
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun soItDoesWithLargeLetters() = staysWhileHeld()

    /** Drawn with real letters: how tall a line of them is matters here. */
    private fun staysWhileHeld() {
        show()
        fun last() = compose.onNode(hasContentDescription("Hey", substring = true)).getBoundsInRoot()
        val rest = last()
        press()
        assertEquals("the lock over the button takes no room", rest, last())
    }

    @Test
    fun aPhoneThatDidNotAllowTheMicrophoneIsAsked() {
        shadowOf(ApplicationProvider.getApplicationContext<Application>()).denyPermissions(Manifest.permission.RECORD_AUDIO)
        show()
        compose.onNodeWithTag(RECORD_TAG).performClick()
        compose.waitForIdle()
        assertTrue(calls.isEmpty())
        assertEquals(listOf(Manifest.permission.RECORD_AUDIO), shadowOf(compose.activity).lastRequestedPermission.requestedPermissions.toList())
    }

    @Test
    fun anEmptyThreadOffersWordsToBeginWith() {
        show(rows = emptyList())
        firstWords().assertCountEquals(3)
        val opener = firstWords()[1].fetchSemanticsNode().config[SemanticsProperties.Text].single().text
        firstWords()[1].performClick()
        compose.waitForIdle()
        // In the composer, to be changed or sent; the others step aside.
        assertTrue(calls.isEmpty())
        compose.onNode(hasSetTextAction()).assertTextEquals(opener)
        firstWords().assertCountEquals(0)
        compose.onNodeWithContentDescription("Send").performClick()
        assertEquals(listOf("text:$opener"), calls)
    }

    @Test
    fun aThreadWithAMessageOffersNone() {
        show()
        firstWords().assertCountEquals(0)
        compose.onAllNodesWithTag(RECORD_TAG).assertCountEquals(1)
    }

    private fun firstWords() = compose.onAllNodes(SemanticsMatcher("is a first word") { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Put it in my message" })

    @Test
    fun halfAMessageIsThereAgainAndWaitsWhenTheThreadIsLeft() {
        show(half = "See you")
        compose.onNode(hasSetTextAction()).assertTextEquals("See you")
        // Its end is where the writing goes on.
        compose.onNode(hasSetTextAction()).performTextInput(" at six")
        compose.waitForIdle()
        assertTrue(calls.isEmpty())
        there = false
        compose.waitForIdle()
        assertEquals(listOf("left:See you at six"), calls)
    }

    @Test
    fun nothingWaitsInAThreadThatEnded() {
        show(half = "See you", ended = true)
        there = false
        compose.waitForIdle()
        assertEquals(listOf("left:"), calls)
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun latinWordsBeginAtTheirOwnSideInPersian() {
        show(direction = LayoutDirection.Rtl)
        compose.onNode(hasSetTextAction()).performTextInput("Hi")
        val lines = mutableListOf<TextLayoutResult>()
        compose.onNode(hasSetTextAction()).performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(lines) }
        val line = lines.single()
        val field = compose.onNode(hasSetTextAction()).fetchSemanticsNode().size.width
        assertTrue("the words have the whole line: ${line.size.width} of $field", line.size.width > field * 0.8f)
        assertEquals("they begin at its left", 0f, line.getLineLeft(0), 1f)
    }

    @Test
    fun wordsTurnTheMicrophoneIntoTheSend() {
        show()
        compose.onNode(hasSetTextAction()).performTextInput("Hi")
        compose.waitForIdle()
        compose.onNodeWithTag(RECORD_TAG).assertDoesNotExist()
        compose.onNodeWithTag(SEND_TAG).performClick()
        assertEquals(listOf("text:Hi"), calls)
        compose.onNodeWithTag(RECORD_TAG).assertIsDisplayed()
    }
}
