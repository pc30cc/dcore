package app.core.feature.chat

import android.view.View
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.feature.card.isolate
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.minutesAgo
import app.core.feature.chat.ChatTestData.row
import app.core.feature.hints.FirstWords
import app.core.feature.hints.ThreadBeginning
import app.core.feature.poem.Couplet
import app.core.feature.poem.PoetCouplet
import app.core.media.LocalRemoteImages
import app.core.realtime.RealtimeHealth
import app.core.sync.ChatMessage
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.lang.reflect.Proxy

/**
 * The first screen of a chat nobody has written in: the other's question as
 * the large thing on it with the way to its answer, the first words over the
 * composer, and what is left of both once there is a message.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ThreadStartTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()
    private val offered = mutableListOf<List<String>>()
    private val actions = Proxy.newProxyInstance(ChatActions::class.java.classLoader, arrayOf(ChatActions::class.java)) { self, method, args ->
        when (method.name) {
            "send" -> {
                calls += "send:${args[0]}"
                true
            }
            "offered" -> {
                @Suppress("UNCHECKED_CAST")
                offered += args[0] as List<String>
                Unit
            }
            "hashCode" -> 1
            "equals" -> self === args[0]
            "toString" -> "actions"
            else -> null
        }
    } as ChatActions
    private var state by mutableStateOf(thread())

    private fun thread(begins: ThreadBeginning = ThreadBeginning(), rows: List<ChatMessage> = emptyList()) = ChatUiState(
        me = ME,
        conversation = conversation(),
        items = buildTranscript(rows, emptyList(), conversation(), readReceipts = true, atTop = true, me = ME, zone = ChatTestData.zone),
        loading = false,
        moreOlder = false,
        connection = RealtimeHealth.CONNECTED,
        peerCard = ScreenTestData.negar,
        couplet = PoetCouplet("Hafez", Couplet("The first half", "The second half")),
        begins = begins,
    )

    private var view: View? = null

    private fun show() {
        compose.setContent {
            view = LocalView.current
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        compose.waitForIdle()
    }

    private val field get() = compose.onNode(hasSetTextAction())
    private fun firstWords() = compose.onAllNodes(SemanticsMatcher("is a first word") { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Put it in my message" })
    private fun words(index: Int) = firstWords()[index].fetchSemanticsNode().config[SemanticsProperties.Text].single().text

    @Test
    fun theirQuestionLeadsToTheComposerAndWritesNothing() {
        show()
        compose.onNodeWithText("${isolate("Negar")}’s question").assertDoesNotExist()
        state = thread(ThreadBeginning(question = TEA))
        compose.waitForIdle()
        compose.onNodeWithText("${isolate("Negar")}’s question").assertIsDisplayed()
        compose.onNodeWithText(TEA).assertIsDisplayed()
        compose.onNodeWithText("A couplet for you two").assertIsDisplayed()
        firstWords().assertCountEquals(3)
        field.assertIsNotFocused()
        compose.onNodeWithText("Answer").performClick()
        compose.waitForIdle()
        field.assertIsFocused()
        assertEquals(emptyList<String>(), calls)
    }

    @Test
    fun itStaysOverTheAnswerWithoutItsButton() {
        state = thread(ThreadBeginning(question = TEA), listOf(row(2, mine = true, body = "In Lahijan, with my grandfather", at = minutesAgo(5))))
        show()
        val question = compose.onNodeWithText(TEA).assertIsDisplayed().getBoundsInRoot()
        assertTrue(question.bottom < compose.onNodeWithText("In Lahijan, with my grandfather").getBoundsInRoot().top)
        compose.onNodeWithText("Answer").assertDoesNotExist()
        firstWords().assertCountEquals(0)
    }

    @Test
    fun aFirstWordIsWrittenAndNeverSent() {
        show()
        firstWords().assertCountEquals(3)
        val chosen = words(0)
        firstWords()[0].performClick()
        compose.waitForIdle()
        field.assertTextEquals(chosen)
        field.assertIsFocused()
        assertEquals(emptyList<String>(), calls)
        assertEquals("kept for the evening, once", 1, offered.size)
        assertEquals(chosen, offered.single().first())
    }

    @Test
    fun aSilentMatchShowsTheBestTwoAndThenNone() {
        show()
        val best = listOf(words(0), words(1))
        state = thread(ThreadBeginning(words = FirstWords.Best))
        compose.waitForIdle()
        firstWords().assertCountEquals(2)
        assertEquals(best, listOf(words(0), words(1)))
        state = thread(ThreadBeginning(words = FirstWords.None))
        compose.waitForIdle()
        firstWords().assertCountEquals(0)
    }

    /** The app forgot the other's profile since: what it offered then is offered again, not something plain. */
    @Test
    fun whatWasOfferedStandsInWhereTheProfileIsNotKnownAnyMore() {
        val before = listOf("You wrote “A trip north”. What do you remember most?", "We’re both in Tehran! Where’s your favourite spot?", "Tea or coffee?")
        state = thread(ThreadBeginning(words = FirstWords.Best, before = before)).copy(peerCard = null)
        show()
        assertEquals(before.take(2), listOf(words(0), words(1)))
        assertEquals("nothing new was made", emptyList<List<String>>(), offered)
    }

    /** Their question comes when it comes: what stood there glides up out of its way and never hops, the couplet growing small with it. */
    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun theQuestionThatComesLateMakesNothingHop() {
        show()
        val way = frames(::matched) { state = thread(ThreadBeginning(question = TEA)) }
        assertTrue("it goes up: $way", way.last() < way.first() - 24.dp)
        assertTrue("only up: $way", way.zipWithNext { a, b -> b - a }.max() < 1.dp)
        val back = frames(::matched) { state = thread() }
        assertTrue("and only down again: $back", back.zipWithNext { a, b -> b - a }.min() > (-1).dp && back.last() > back.first() + 24.dp)
    }

    /** The first words are made a moment after the page is drawn: it glides up from over the composer to make them room. */
    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun theFirstWordsThatComeAMomentLaterMakeNothingLeap() {
        state = thread(ThreadBeginning(words = FirstWords.None))
        show()
        val way = frames(::matched) { state = thread() }
        val all = way.first() - way.last()
        assertTrue("they need the room: $way", all > 16.dp)
        assertTrue("in one frame: $way", way.zipWithNext { a, b -> a - b }.max() < all / 3)
    }

    private fun matched() = compose.onNode(isHeading() and hasText("matched", substring = true, ignoreCase = true)).getBoundsInRoot().top

    /** Where [what] is in every frame of what [change] sets going. */
    private fun frames(what: () -> Dp, change: () -> Unit): List<Dp> {
        compose.mainClock.autoAdvance = false
        val way = mutableListOf(what())
        change()
        repeat(40) {
            compose.mainClock.advanceTimeByFrame()
            way += what()
        }
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        return way
    }

    /** The page glides up over the keyboard frame by frame, and none of those frames makes anything on it again. */
    @Test
    fun itGlidesUpOverTheKeyboardWithoutBeingMadeAgain() {
        state = thread(ThreadBeginning(question = TEA))
        show()
        val low = compose.onNodeWithText(TEA).getBoundsInRoot().top
        compose.mainClock.autoAdvance = false
        keyboard(300)
        // What goes when the keyboard comes (the faces, the button, the couplet) has set out.
        repeat(4) { compose.mainClock.advanceTimeByFrame() }
        val before = made()
        repeat(6) { compose.mainClock.advanceTimeByFrame() }
        assertEquals("made again on the way", before, made())
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        assertTrue(compose.onNodeWithText(TEA).getBoundsInRoot().top < low)
    }

    /** How often anything was composed again. */
    private fun made(): Long = Recomposer.runningRecomposers.value.sumOf { it.changeCount }

    private fun keyboard(dp: Int) {
        compose.runOnUiThread {
            val insets = WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, (dp * compose.density.density).toInt()))
                .setVisible(WindowInsetsCompat.Type.ime(), dp > 0)
                .build()
            ViewCompat.dispatchApplyWindowInsets(view!!, insets)
        }
    }

    private companion object {
        const val TEA = "Where did you have the best tea of your life?"
    }
}
