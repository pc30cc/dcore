package app.core.feature.requests

import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallLauncher
import app.core.feature.paywall.PaywallRequest
import app.core.media.LocalRemoteImages
import app.core.model.PeerSummary
import app.core.model.SentRequest
import app.core.model.WalletItem
import app.core.sync.RequestSendResult
import app.core.ui.components.glassSource
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Templates
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant
import kotlin.math.roundToInt

/**
 * The message sheet over a profile: sent, it becomes a letter, says so and
 * leaves; refused, it stays with its text and its own words. Its openers
 * fill the capsule and send nothing, the room over the keyboard is enough
 * for a message of any length, and without messages left there is the way to
 * more instead of a field.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class MessageLetterTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val sent = mutableListOf<String>()
    private val ids = mutableListOf<String>()
    private val opened = mutableListOf<PaywallRequest>()
    private var starts = 0
    private var closes = 0
    private var view: View? = null

    private val good = RequestSendResult.Sent(SentRequest("1", PeerSummary(id = ScreenTestData.negar.id, name = "Negar"), "Hi!", at = Instant.EPOCH))

    private fun show(
        facts: LetterFacts = LetterFacts(),
        overPhoto: Boolean = false,
        reduced: Boolean = false,
        maxLength: Int = 500,
        name: String = "Negar",
        answer: suspend () -> RequestSendResult = { good },
    ) = show({ facts }, overPhoto, reduced, maxLength, name, answer)

    /** [facts] as they change while the letter is open. */
    private fun show(
        facts: () -> LetterFacts,
        overPhoto: Boolean = false,
        reduced: Boolean = false,
        maxLength: Int = 500,
        name: String = "Negar",
        answer: suspend () -> RequestSendResult = { good },
    ) {
        compose.runOnUiThread { WindowCompat.setDecorFitsSystemWindows(compose.activity.window, false) }
        compose.setContent {
            view = LocalView.current
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(
                    LocalRemoteImages provides false,
                    LocalReducedMotion provides reduced,
                    LocalPaywall provides PaywallLauncher { opened += it },
                ) {
                    val page = rememberGlassBackdrop()
                    if (overPhoto) Box(Modifier.fillMaxSize().glassSource(page))
                    MessageLetter(
                        ScreenTestData.negar.copy(name = name),
                        backdrop = page.takeIf { overPhoto },
                        onClosed = { closes++ },
                        onSent = { starts++ },
                        maxLength = maxLength,
                        facts = facts(),
                        send = { text, id -> sent += text; ids += id; answer() },
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    private fun type(text: String) = compose.onNode(hasSetTextAction()).performTextInput(text)
    private fun send() = compose.onNodeWithContentDescription("Send")
    private fun bounds(text: String): Rect = compose.onNodeWithText(text).fetchSemanticsNode().boundsInRoot
    private fun field(): Rect = compose.onNode(hasSetTextAction()).fetchSemanticsNode().boundsInRoot
    private fun root(): Rect = compose.onNode(isRoot()).fetchSemanticsNode().boundsInRoot
    private fun px(dp: Int): Float = dp * compose.density.density

    /** A 32 dp status bar, a 24 dp navigation bar and a keyboard [dp] tall (0: down). */
    private fun keyboard(dp: Int) {
        compose.runOnUiThread {
            val insets = WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, px(32).roundToInt(), 0, 0))
                .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, px(24).roundToInt()))
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, px(dp).roundToInt()))
                .setVisible(WindowInsetsCompat.Type.ime(), dp > 0)
                .build()
            ViewCompat.dispatchApplyWindowInsets(view!!, insets)
        }
        compose.waitForIdle()
    }

    // MARK: - Sending

    private fun sentFliesOffSaysSoAndLeaves(overPhoto: Boolean) {
        show(overPhoto = overPhoto)
        compose.onNodeWithText("Write your message").assertIsDisplayed()
        type("Hi!")
        compose.mainClock.autoAdvance = false
        send().performClick()
        compose.mainClock.advanceTimeBy(700)
        assertEquals(listOf("Hi!"), sent)
        assertEquals(1, starts)
        send().assertDoesNotExist()
        compose.mainClock.advanceTimeBy(1_200)
        compose.onNodeWithText("Your message was sent").assertIsDisplayed()
        assertEquals(0, closes)
        compose.mainClock.advanceTimeBy(4_000)
        assertEquals(1, closes)
    }

    @Test
    fun aSentMessageFliesOffSaysSoAndLeaves() = sentFliesOffSaysSoAndLeaves(overPhoto = false)

    @Test
    fun aSentMessageFliesOverThePhotoToo() = sentFliesOffSaysSoAndLeaves(overPhoto = true)

    /** Whoever has seen enough of the flight is not kept: back ends it at once, and only once. */
    @Test
    fun backCutsTheFlightShort() {
        show(overPhoto = true)
        type("Hi!")
        compose.mainClock.autoAdvance = false
        send().performClick()
        compose.mainClock.advanceTimeBy(700)
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.mainClock.advanceTimeBy(600)
        assertEquals(1, closes)
        compose.mainClock.advanceTimeBy(5_000)
        assertEquals(1, closes)
        assertEquals(listOf("Hi!"), sent)
    }

    @Test
    fun withLessMotionASentMessageSaysSoAndLeaves() {
        show(reduced = true)
        type("Hi!")
        compose.mainClock.autoAdvance = false
        send().performClick()
        compose.mainClock.advanceTimeBy(600)
        compose.onNodeWithText("Your message was sent").assertIsDisplayed()
        compose.mainClock.advanceTimeBy(3_000)
        assertEquals(1, starts)
        assertEquals(1, closes)
    }

    @Test
    fun aRefusedMessageKeepsTheSheetAndItsText() {
        show { RequestSendResult.Failed(offline = false) }
        type("Hi!")
        send().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Hi!").assertIsDisplayed()
        compose.onNodeWithText("Couldn’t send. Try again.").assertIsDisplayed()
        assertEquals(0, starts)
        assertEquals(0, closes)
    }

    @Test
    fun theSameTextIsTheSameRequestAndANewTextANewOne() {
        show { RequestSendResult.Failed(offline = true) }
        type("Hi!")
        send().performClick()
        compose.waitForIdle()
        send().performClick()
        compose.waitForIdle()
        type(" Again")
        send().performClick()
        compose.waitForIdle()
        assertEquals(3, ids.size)
        assertEquals("a resend keeps its id", ids[0], ids[1])
        assertNotEquals("a new text has its own", ids[1], ids[2])
    }

    @Test
    fun aMessageOnItsWayIsNotWalkedAwayFrom() {
        val answer = CompletableDeferred<RequestSendResult>()
        show { answer.await() }
        type("Hi!")
        compose.mainClock.autoAdvance = false
        send().performClick()
        compose.mainClock.advanceTimeBy(300)
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.mainClock.advanceTimeBy(1_000)
        assertEquals("its answer comes first", 0, closes)
        answer.complete(RequestSendResult.Failed(offline = true))
        compose.mainClock.advanceTimeBy(300)
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        assertEquals("then back closes it", 1, closes)
    }

    @Test
    fun nothingWrittenIsNotSent() {
        show()
        send().assertIsNotEnabled()
        type("   ")
        send().assertIsNotEnabled()
        type("Hi")
        send().performClick()
        compose.waitForIdle()
        assertEquals(1, sent.size)
    }

    /** What a finger does by pulling the sheet down, a screen reader does with its handle. */
    @Test
    fun theHandleClosesItForAScreenReader() {
        show()
        compose.onNodeWithContentDescription("Close").performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        assertEquals(1, closes)
    }

    // MARK: - What it offers

    @Test
    fun anOpenerFillsTheCapsuleAndOnlyTheSendSendsIt() {
        show(LetterFacts(openers = listOf("Damavand?", "Tea or coffee?"), fact = "You’re both in Tehran"))
        compose.onNodeWithText("You’re both in Tehran").assertIsDisplayed()
        val opener = compose.onNode(hasText("Damavand?") and hasClickAction() and !hasSetTextAction())
        opener.assertHeightIsAtLeast(48.dp).performClick()
        compose.waitForIdle()
        // They have not answered yet: they are greeted, and by name.
        opener.assertIsSelected()
        compose.onNode(hasSetTextAction() and hasText("Hi Negar! Damavand?")).assertExists()
        assertTrue("a tap on an opener sends nothing", sent.isEmpty())
        send().performClick()
        compose.waitForIdle()
        assertEquals(listOf("Hi Negar! Damavand?"), sent)
    }

    /** An opener is a start: what is written next comes after it, not before. */
    @Test
    fun anOpenerIsWrittenOnFromItsEnd() {
        show(LetterFacts(openers = listOf("Damavand?")))
        compose.onNode(hasText("Damavand?") and hasClickAction() and !hasSetTextAction()).performClick()
        compose.waitForIdle()
        type(" In winter?")
        send().performClick()
        compose.waitForIdle()
        assertEquals(listOf("Hi Negar! Damavand? In winter?"), sent)
    }

    /** At the longest a message may be, writing in the middle of it goes on there. */
    @Test
    fun aFullMessageKeepsTheCaretWhereItIs() {
        show(maxLength = 10)
        type("abcdefghij")
        compose.onNode(hasSetTextAction()).performTextInputSelection(TextRange(3))
        type("X")
        type("Y")
        send().performClick()
        compose.waitForIdle()
        assertEquals(listOf("abcXYdefgh"), sent)
    }

    /** A name of several words and half spaces goes into the greeting as it is written, without the marks that keep it whole in the app's own sentences. */
    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun theGreetingHoldsTheNameAsItIsWritten() {
        show(LetterFacts(openers = listOf("بارون یا آفتاب؟")), name = " سیده فاطمه‌زهرا ")
        compose.onNode(hasText("بارون یا آفتاب؟") and hasClickAction() and !hasSetTextAction()).performClick()
        compose.waitForIdle()
        compose.onNodeWithContentDescription("بفرست").performClick()
        compose.waitForIdle()
        assertEquals(listOf("سلام سیده فاطمه‌زهرا! بارون یا آفتاب؟"), sent)
    }

    /** What they ask stands over the field, for one of the app's own words; a tap leads to its answer and writes nothing. */
    @Test
    fun theirQuestionStandsOverTheField() {
        show(LetterFacts(openers = listOf("Damavand?", "Tea or coffee?", "Rain or sunshine?"), question = "Where was the best tea of your life?"))
        val asked = compose.onNodeWithText("\u2068Negar\u2069 asks: Where was the best tea of your life?")
        val first = compose.onNodeWithText("Damavand?")
        assertTrue(asked.getBoundsInRoot().bottom <= first.getBoundsInRoot().top)
        assertTrue(first.getBoundsInRoot().bottom <= compose.onNode(hasSetTextAction()).getBoundsInRoot().top)
        compose.onNodeWithText("Rain or sunshine?").assertDoesNotExist()
        asked.assertHeightIsAtLeast(48.dp).performClick()
        compose.waitForIdle()
        compose.onNode(hasSetTextAction() and isFocused()).assertExists()
        type("By the sea")
        send().performClick()
        compose.waitForIdle()
        assertEquals(listOf("By the sea"), sent)
    }

    /** The panel says how many first words there are at once ([app.core.controls.AppControls.HintsCount]); their question takes one of the places, also where there is only one. */
    @Test
    fun theirQuestionTakesOneOfThePlaces() {
        var facts by mutableStateOf(LetterFacts(openers = listOf("Damavand?", "Tea or coffee?")))
        show(facts = { facts })
        compose.onNodeWithText("Damavand?").assertIsDisplayed()
        compose.onNodeWithText("Tea or coffee?").assertIsDisplayed()

        facts = facts.copy(question = "Where was the best tea of your life?")
        compose.waitForIdle()
        compose.onNodeWithText("Damavand?").assertIsDisplayed()
        compose.onNodeWithText("Tea or coffee?").assertDoesNotExist()

        facts = facts.copy(openers = listOf("Damavand?"))
        compose.waitForIdle()
        compose.onNodeWithText("\u2068Negar\u2069 asks: Where was the best tea of your life?").assertIsDisplayed()
        compose.onNodeWithText("Damavand?").assertDoesNotExist()
    }

    @Test
    fun theLineSaysHowManyAreLeftThenCountsALongText() {
        show(LetterFacts(left = 1), maxLength = 120)
        compose.onNodeWithText("1 message left").assertIsDisplayed()
        type("a".repeat(30))
        compose.onNodeWithText("30/120").assertIsDisplayed()
        type("a".repeat(200))
        compose.onNodeWithText("120/120").assertIsDisplayed()
    }

    // MARK: - Out of messages

    @Test
    fun withoutMessagesLeftThereIsTheWayToMoreInsteadOfAField() {
        show(LetterFacts(openers = listOf("Damavand?"), question = "Tea?", left = 0))
        assertTrue(compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithText("Damavand?").assertDoesNotExist()
        compose.onNodeWithText("Tea?", substring = true).assertDoesNotExist()
        compose.onNodeWithText("No messages left").assertIsDisplayed()
        compose.onNodeWithText("Buy messages").performClick()
        assertEquals(listOf(PaywallRequest.Packs(WalletItem.Dm, PaywallEntry.MESSAGES)), opened)
    }

    @Test
    fun usedUpWhileWritingTheTextStaysAndMoreCanBeBought() {
        show(LetterFacts(left = 1)) { RequestSendResult.OutOfQuota(resetsAt = null, canBuy = true) }
        type("Hi!")
        send().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Hi!").assertIsDisplayed()
        compose.onNodeWithText("You’re out of first messages for today.").assertIsDisplayed()
        compose.onNodeWithText("Buy messages").assertIsDisplayed()
    }

    @Test
    fun whereNoneAreForSaleThereIsOnlyTheClose() {
        show { RequestSendResult.OutOfQuota(resetsAt = null, canBuy = false) }
        type("Hi!")
        send().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Buy messages").assertDoesNotExist()
        compose.onNodeWithText("Close").performClick()
        compose.waitForIdle()
        assertEquals(1, closes)
    }

    @Test
    fun whoWasWrittenToAlreadyGetsNoSecondField() {
        show { RequestSendResult.AlreadySent }
        type("Hi!")
        send().performClick()
        compose.waitForIdle()
        assertTrue(compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithText("Close").assertIsDisplayed()
    }

    // MARK: - The keyboard and long texts

    private val facts = LetterFacts(openers = listOf("Damavand?"), fact = "You’re both in Tehran", left = 3)

    private fun overTheKeyboard(keyboardDp: Int) {
        show(facts, overPhoto = true)
        keyboard(0)
        val rest = field()
        keyboard(keyboardDp)
        val top = root().bottom - px(keyboardDp)
        val send = send().fetchSemanticsNode().boundsInRoot
        assertTrue("the field ${field()} is over the keyboard ($top)", field().bottom <= top)
        assertTrue("the send $send is over the keyboard ($top)", send.bottom <= top)
        val title = bounds("Write to \u2068Negar\u2069")
        assertTrue("the title $title is on the page", title.top >= px(32))

        type((1..60).joinToString(" ") { "A long message, word after word." }.take(490))
        compose.waitForIdle()
        val grown = field()
        assertTrue("a long text is given more lines: $grown from $rest", grown.height > rest.height + px(40))
        assertTrue("it grows upwards, clear of the keyboard ($top): $grown", grown.bottom <= top)
        assertTrue("the send stays over the keyboard", send().fetchSemanticsNode().boundsInRoot.bottom <= top)
        assertTrue("the title stays on the page: ${bounds("Write to \u2068Negar\u2069")}", bounds("Write to \u2068Negar\u2069").top >= px(32))
        assertTrue("over the field: ${bounds("Write to \u2068Negar\u2069")}", bounds("Write to \u2068Negar\u2069").bottom <= grown.top)
    }

    @Test
    fun aLongTextGrowsOverTheKeyboard() = overTheKeyboard(keyboardDp = 335)

    /** Over the keyboard on a tall phone everything has room; on a short one what can wait gives it to the photo. */
    @Test
    fun onATallPhoneTheOpenersStayOverTheKeyboard() {
        show(facts, overPhoto = true)
        keyboard(335)
        compose.onNodeWithText("Damavand?").assertIsDisplayed()
        compose.onNodeWithText("3 messages left").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp")
    fun onAShortPhoneTheOpenersGiveTheirRoomToThePhoto() {
        show(facts, overPhoto = true)
        keyboard(300)
        compose.onNodeWithText("Damavand?").assertDoesNotExist()
        compose.onNodeWithText("3 messages left").assertDoesNotExist()
        keyboard(0)
        compose.onNodeWithText("Damavand?").assertIsDisplayed()
        compose.onNodeWithText("3 messages left").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp")
    fun onAShortPhoneALongTextGrowsOverTheKeyboard() = overTheKeyboard(keyboardDp = 300)

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 1.5f)
    fun onTheSmallestPhoneWithLargeTextALongTextGrowsOverTheKeyboard() = overTheKeyboard(keyboardDp = 280)

    // MARK: - No jump

    /** The page is covered by its own picture before that picture moves at all, so nothing jumps as the sheet rises. */
    @Test
    fun theCoverIsWholeBeforeThePhotoMoves() = runBlocking {
        val motion = LetterMotion(reduced = false)
        for (step in 0..100) {
            motion.shown.snapTo(step / 100f)
            assertTrue("at $step: cover ${motion.cover}, back ${motion.back}", motion.back == 0f || motion.cover == 1f)
        }
        assertEquals(1f, motion.back, 0f)
        assertEquals(1f, motion.cover, 0f)
    }
}
