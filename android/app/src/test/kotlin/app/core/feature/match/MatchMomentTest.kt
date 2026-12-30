package app.core.feature.match

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.feature.hints.LocalOpeningQuestions
import app.core.feature.hints.OpeningQuestions
import app.core.media.LocalRemoteImages
import app.core.model.Config
import app.core.model.Id
import app.core.model.OpenerConfig
import app.core.model.ProfileCard
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Templates
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.annotation.Config as Phone
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs

/** The match moment's openers, composer and layout, drawn on their own (text measured as on a phone). */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Phone(qualifiers = "w411dp-h891dp")
class MatchMomentTest {

    @get:Rule val compose = createComposeRule()
    @get:Rule val files = TemporaryFolder()

    private val sent = mutableListOf<Pair<Id, String>>()
    private var opened = 0
    private var question by mutableStateOf<String?>(null)

    private fun show(
        conversationId: Id?,
        openers: List<String>,
        template: app.core.ui.theme.AppTemplate = Templates.White,
        myPhoto: MatchPhoto? = null,
        their: ProfileCard = ScreenTestData.negar,
        shared: String? = null,
        reduced: Boolean = false,
    ) {
        compose.setContent {
            AppTheme(template = template) {
                CompositionLocalProvider(
                    LocalRemoteImages provides false,
                    LocalReducedMotion provides reduced,
                    LocalMatchMessages provides MatchMessages { id, text -> sent += id to text },
                ) {
                    MatchMoment(their, myPhoto = myPhoto, onSendMessage = { opened++ }, onDismiss = {}, conversationId = conversationId, openers = openers, question = question, shared = shared)
                }
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun anOpenerFillsTheComposerAndIsSentAsWritten() {
        show("777", listOf("Damavand?", "Tea or coffee?"))
        val opener = compose.onNodeWithText("Damavand?")
        // 44 dp to see, 48 dp to touch.
        opener.assertHeightIsAtLeast(48.dp)
        opener.performClick()
        compose.onNode(hasSetTextAction() and hasText("Damavand?")).assertExists()
        compose.onNodeWithContentDescription("Send").performClick()
        assertEquals(listOf("777" to "Damavand?"), sent)
        assertEquals(1, opened)
    }

    /** An empty thread says what the two share: the card is handed on when they meet, so no profile is read for it (a visit the other hears about). */
    @Test
    fun theChatIsToldWhoWasMet() {
        val met = mutableListOf<ProfileCard>()
        val chat = object : MatchMessages {
            override fun send(conversationId: Id, text: String) = Unit

            override fun met(their: ProfileCard) {
                met += their
            }
        }
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalReducedMotion provides true, LocalMatchMessages provides chat) {
                    MatchMomentDialog(ScreenTestData.negar, myPhoto = null, onSendMessage = {}, onDismiss = {}, conversationId = "777")
                }
            }
        }
        compose.waitForIdle()
        assertEquals(listOf(ScreenTestData.negar), met)
    }

    @Test
    fun aLongMessageGrowsTheComposerInsteadOfHidingItsStart() {
        show("777", emptyList())
        val field = compose.onNode(hasSetTextAction())
        val oneLine = field.getBoundsInRoot().let { it.bottom - it.top }
        field.performTextInput("Hi! Your mountain photos are great, which peak was the one with the lake behind you?")
        val grown = field.getBoundsInRoot().let { it.bottom - it.top }
        assertTrue("one line is the 56 dp pill ($oneLine)", oneLine >= 56.dp)
        assertTrue("several lines make it taller ($grown)", grown > oneLine)
    }

    @Test
    fun withoutAConversationThereIsNothingToTypeIntoOrTap() {
        show(null, listOf("Tea or coffee?"))
        assertTrue(compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithText("Tea or coffee?").assertDoesNotExist()
        compose.onNodeWithText("Later").assertExists()
    }

    @Test
    fun theCloseIsAtTheStartLikeTheProfilesClose() {
        show("777", emptyList(), Templates.Neon)
        val close = compose.onNodeWithContentDescription("Close").getBoundsInRoot()
        val root = compose.onRoot().getBoundsInRoot()
        assertTrue("in English the start is the left", close.right < root.right / 2)
    }

    @Test
    @Phone(qualifiers = "w360dp-h640dp")
    fun onAShortPhoneTheTitleStaysUnderTheCards() {
        show("777", emptyList(), Templates.White)
        val cards = compose.onNodeWithTag(MATCH_PORTRAITS_TAG).getBoundsInRoot()
        val title = compose.onNode(isHeading()).getBoundsInRoot()
        assertTrue("title top ${title.top} under the cards' bottom ${cards.bottom}", title.top >= cards.bottom)
    }

    @Test
    fun theTitleNamesTheTwo() {
        show("777", emptyList())
        assertEquals("You and Negar matched!", title())
    }

    /** The words after a very long name are the news: the name gives way, never they. */
    @Test
    fun aVeryLongNameIsCutAndTheNewsStays() {
        show("777", emptyList(), their = ScreenTestData.negar.copy(name = "Maximiliana Alexandrovna Rosenthal-Villanueva"))
        assertEquals("You and Maximiliana… matched!", title())
    }

    @Test
    fun aVeryLongNameOfOneWordIsCutInIt() {
        show("777", emptyList(), their = ScreenTestData.negar.copy(name = "Annamariaelisabethcharlotte"))
        assertEquals("You and Annamariaelisabet… matched!", title())
    }

    /** Half an emoji would be drawn as a box. */
    @Test
    fun aNameIsNeverCutInTheMiddleOfAnEmoji() {
        show("777", emptyList(), their = ScreenTestData.negar.copy(name = "Annamariaelisabe\uD83C\uDF38thcharlotte"))
        assertEquals("You and Annamariaelisabe… matched!", title())
    }

    @Test
    fun whatTheyShareIsOneLineUnderTheTitle() {
        show("777", emptyList(), shared = "You’re both in Tehran")
        val line = compose.onNodeWithText("You’re both in Tehran").getBoundsInRoot()
        val title = compose.onNode(isHeading()).getBoundsInRoot()
        assertTrue("the line ${line.top} is under the title ${title.bottom}", line.top >= title.bottom - 1.dp)
    }

    /** The finished picture at once: every part is in place in the first frame. */
    @Test
    fun withLessMotionEverythingIsThereAtOnce() {
        compose.mainClock.autoAdvance = false
        show("777", listOf("Damavand?"), reduced = true)
        val portraits = compose.onNodeWithTag(MATCH_PORTRAITS_TAG).getBoundsInRoot()
        compose.onNode(isHeading()).assertIsDisplayed()
        compose.onNodeWithText("Damavand?").assertIsDisplayed()
        compose.mainClock.advanceTimeBy(5_000)
        assertEquals(portraits, compose.onNodeWithTag(MATCH_PORTRAITS_TAG).getBoundsInRoot())
    }

    private fun title(): String = compose.onNode(isHeading()).fetchSemanticsNode().config[SemanticsProperties.Text].joinToString("") { it.text }.replace(Regex("[\u2068\u2069]"), "")

    private fun centreX(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).getBoundsInRoot().let { (it.left + it.right) / 2 }
    private fun rootCentreX() = compose.onRoot().getBoundsInRoot().let { (it.left + it.right) / 2 }

    @Test
    fun withoutMyPhotoTheSilhouetteIsOnTheLeftInNeon() {
        show("777", emptyList(), Templates.Neon, myPhoto = null)
        compose.onNodeWithTag(MATCH_MINE_EMPTY_TAG, useUnmergedTree = true).assertExists()
        assertTrue("mine is on the left", centreX(MATCH_MINE_EMPTY_TAG) < rootCentreX())
        compose.onNodeWithTag(MATCH_THEIRS_EMPTY_TAG, useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun withoutMyPhotoTheSilhouetteIsOnTheLeftInWhite() {
        show("777", emptyList(), Templates.White, myPhoto = null)
        compose.onNodeWithTag(MATCH_MINE_EMPTY_TAG, useUnmergedTree = true).assertExists()
        assertTrue("mine is on the left", centreX(MATCH_MINE_EMPTY_TAG) < rootCentreX())
    }

    @Test
    @Phone(qualifiers = "+fa")
    fun inPersianMineStaysOnTheLeft() {
        show("777", emptyList(), Templates.Neon, myPhoto = null)
        assertTrue(centreX(MATCH_MINE_EMPTY_TAG) < rootCentreX())
    }

    @Test
    fun aPhotoWithItsBlurhashShowsNoSilhouette() {
        show("777", emptyList(), Templates.Neon, myPhoto = MatchPhoto.Remote(ScreenTestData.photo(8001)))
        compose.onNodeWithTag(MATCH_MINE_EMPTY_TAG, useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun aPhotoWithoutABlurhashHasTheSilhouetteUnderIt() {
        show("777", emptyList(), Templates.White, myPhoto = MatchPhoto.Remote(ScreenTestData.photo(8001).copy(blurhash = "")))
        compose.onNodeWithTag(MATCH_MINE_EMPTY_TAG, useUnmergedTree = true).assertExists()
    }

    @Test
    fun anUploadThatCannotBeReadShowsTheSilhouette() {
        val broken = files.newFile("8002.jpg").apply { writeText("not a picture") }
        show("777", emptyList(), Templates.Neon, myPhoto = MatchPhoto.PhoneCopy("8002", broken))
        compose.onNodeWithTag(MATCH_MINE_EMPTY_TAG, useUnmergedTree = true).assertExists()
    }

    @Test
    fun theirMissingPhotoIsTheSilhouetteOnTheRight() {
        show("777", emptyList(), Templates.Neon, myPhoto = MatchPhoto.Remote(ScreenTestData.photo(8001)), their = ScreenTestData.negar.copy(photos = emptyList()))
        compose.onNodeWithTag(MATCH_THEIRS_EMPTY_TAG, useUnmergedTree = true).assertExists()
        assertTrue("theirs is on the right", centreX(MATCH_THEIRS_EMPTY_TAG) > rootCentreX())
    }

    // MARK: - What they ask themselves

    @Test
    fun theirQuestionStandsFirstAndLeadsToItsAnswer() {
        question = "Where was the best tea of your life?"
        show("777", listOf("Damavand?", "Tea or coffee?", "Rain or sunshine?"))
        val asked = compose.onNodeWithText("\u2068Negar\u2069 asks: Where was the best tea of your life?")
        // In the place of the first of the app's own words; the others are where they were.
        compose.onNodeWithText("Damavand?").assertDoesNotExist()
        compose.onNodeWithText("Tea or coffee?").assertExists()
        assertTrue(asked.getBoundsInRoot().right <= compose.onNodeWithText("Tea or coffee?").getBoundsInRoot().left)
        asked.assertHeightIsAtLeast(48.dp).performClick()
        compose.waitForIdle()
        // Its words are theirs: nothing is written, the field waits for an answer.
        compose.onNode(hasSetTextAction() and isFocused()).assert(hasText(""))
        compose.onNode(hasSetTextAction()).performTextInput("By the sea")
        compose.onNodeWithContentDescription("Send").performClick()
        assertEquals(listOf("777" to "By the sea"), sent)
    }

    /** It comes when it comes: never under a finger, and never in the place of words that are in the field. */
    @Test
    fun aQuestionThatComesLateWaitsForTheFinger() {
        show("777", listOf("Damavand?", "Tea or coffee?", "Rain or sunshine?"))
        val second = compose.onNodeWithText("Tea or coffee?")
        val before = second.getBoundsInRoot()
        second.performTouchInput { down(center) }
        question = "Where was the best tea of your life?"
        compose.waitForIdle()
        assertEquals("the one under the finger stays", before, second.getBoundsInRoot())
        second.performTouchInput { up() }
        compose.waitForIdle()
        val field = compose.onNode(hasSetTextAction())
        field.assert(hasText("Tea or coffee?"))
        compose.onNodeWithText("Damavand?").assertExists()
        field.performTextReplacement("Tea, always")
        compose.waitForIdle()
        compose.onNodeWithText("\u2068Negar\u2069 asks: Where was the best tea of your life?").assertExists()
        compose.onNodeWithText("Damavand?").assertDoesNotExist()
    }

    /** A question of more lines than the words it stands among needs room: the page over it glides out of the way, and back when the question goes. */
    @Test
    @Phone(qualifiers = "w320dp-h640dp")
    fun aLongQuestionThatComesLateMakesNothingLeap() {
        show("777", listOf("Damavand?", "Tea or coffee?", "Rain or sunshine?"))
        compose.mainClock.autoAdvance = false
        for (next in listOf("If you had a one-way ticket to anywhere in the world in your hand right now, where would you go and what would you do first?", null)) {
            val way = mutableListOf(titleTop())
            question = next
            repeat(40) {
                compose.mainClock.advanceTimeByFrame()
                way += titleTop()
            }
            val all = abs((way.last() - way.first()).value)
            val most = way.zipWithNext { a, b -> abs((b - a).value) }.max()
            assertTrue("it needs the room: $way", all > 24f)
            assertTrue("$most dp of $all in one frame: $way", most < all / 3)
        }
    }

    private fun titleTop() = compose.onNode(isHeading()).getBoundsInRoot().top

    /** The page makes its own first words of their profile, tells the thread which ones it offered, and asks for their question once. */
    @Test
    fun theMomentOffersFirstWordsAndAsksForTheirQuestion() {
        val offered = mutableListOf<List<String>>()
        val asked = mutableListOf<String>()
        val chat = object : MatchMessages {
            override fun send(conversationId: Id, text: String) = Unit

            override fun offered(conversationId: Id, words: List<String>) {
                offered += words
            }
        }
        val questions = OpeningQuestions(ask = { asked += it; "Tea?" }, config = MutableStateFlow(Config(opener = OpenerConfig(enabled = true))))
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalReducedMotion provides true, LocalMatchMessages provides chat, LocalOpeningQuestions provides questions) {
                    MatchMomentDialog(ScreenTestData.negar, myPhoto = null, onSendMessage = {}, onDismiss = {}, conversationId = "777")
                }
            }
        }
        compose.waitForIdle()
        assertEquals(1, offered.size)
        assertEquals(3, offered.single().size)
        assertEquals(listOf(ScreenTestData.negar.id), asked)
        compose.onNodeWithText("\u2068Negar\u2069 asks: Tea?").assertExists()
        for (words in offered.single().drop(1)) compose.onNodeWithText(words).assertExists()
    }
}
