package app.core.feature.card

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.ui.components.DeckAction
import app.core.ui.components.DeckMiddle
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** The buttons of the opened profile are the card's: what the panel puts between the pass and the like stands there too, and a super like in one place only. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ProfileMiddleTest {

    @get:Rule val compose = createComposeRule()

    private val pressed = mutableListOf<String>()
    private var opened by mutableIntStateOf(0)
    private var source: DetailsSource = DetailsSource.Deck
    private var middle = DeckMiddle()
    private var writes = true
    private var stars = true

    private fun show(source: DetailsSource, middle: DeckMiddle = DeckMiddle(), writes: Boolean = true, stars: Boolean = true) {
        pressed.clear()
        this.source = source
        this.middle = middle
        this.writes = writes
        this.stars = stars
        if (opened++ == 0) {
            compose.setContent {
                key(opened) {
                    AppTheme(template = Templates.White) {
                        CompositionLocalProvider(LocalRemoteImages provides false) {
                            ProfileDetails(
                                ScreenTestData.negar,
                                ScreenTestData.catalog,
                                this.source,
                                onDismiss = { pressed += "close" },
                                onPass = { pressed += "pass" },
                                onLike = { pressed += "like" },
                                onSuperlike = { pressed += "superlike"; Unit }.takeIf { this.stars },
                                onLikeItem = {},
                                onMessage = { pressed += "message"; Unit }.takeIf { this.writes },
                                superlikesLeft = 3,
                                middle = this.middle,
                            )
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun middleOf(name: String): Dp = compose.onNodeWithContentDescription(name).assertIsDisplayed().getBoundsInRoot().let { (it.top + it.bottom) / 2 }
    private fun gone(name: String) = compose.onAllNodesWithContentDescription(name).assertCountEquals(0)

    @Test
    fun aSuperLikeThatIsNotInTheRowStandsOnThePhoto() {
        show(DetailsSource.Deck)
        assertEquals(middleOf("Like").value, middleOf(WRITE).value, 0.5f)
        assertTrue("above the row", middleOf(STAR) < middleOf("Like") - 40.dp)
        compose.onNodeWithContentDescription(STAR).performClick()
        compose.onNodeWithContentDescription(WRITE).performClick()
        assertEquals(listOf("superlike", "message"), pressed)
        // With nothing in the middle it is still there: the person is one touch from it as before.
        show(DetailsSource.Deck, DeckMiddle(emptyList()))
        gone(WRITE)
        assertTrue(middleOf(STAR) < middleOf("Like") - 40.dp)
    }

    @Test
    fun aSuperLikeInTheRowIsNotOnThePhotoToo() {
        show(DetailsSource.Deck, DeckMiddle(listOf(DeckAction.SuperLike)))
        gone(WRITE)
        // One star, beside the others.
        assertEquals(middleOf("Like").value, middleOf(STAR).value, 0.5f)
        show(DetailsSource.Deck, DeckMiddle(listOf(DeckAction.Message, DeckAction.SuperLike)))
        for (it in listOf("Pass", WRITE, STAR)) assertEquals(it, middleOf("Like").value, middleOf(it).value, 0.5f)
        for (it in listOf("Pass", WRITE, STAR, "Like")) compose.onNodeWithContentDescription(it).performClick()
        assertEquals(listOf("pass", "message", "superlike", "like"), pressed)
    }

    /** Who liked the reader is liked back: the like says so, and no first message is spent on them. */
    @Test
    fun aLikeBackKeepsItsOwnWordInEveryChoice() {
        for (chosen in listOf(listOf(DeckAction.Message), listOf(DeckAction.SuperLike), emptyList())) {
            show(DetailsSource.Likes, DeckMiddle(chosen), writes = false, stars = false)
            gone(WRITE)
            gone(STAR)
            gone("Like")
            compose.onNodeWithContentDescription("Like back").assertIsDisplayed().performClick()
            compose.onNodeWithContentDescription("Pass").performClick()
            assertEquals(listOf("like", "pass"), pressed)
        }
    }

    /** One's own page as others see it: the same row, and a touch says whom it is for. */
    @Test
    fun theOwnPageShowsTheRowOthersSee() {
        show(DetailsSource.Preview, writes = false, stars = false)
        compose.onNodeWithContentDescription(WRITE).assertIsDisplayed()
        // Alone on the photo it would lie on their own face.
        gone(STAR)
        show(DetailsSource.Preview, DeckMiddle(listOf(DeckAction.SuperLike)), writes = false, stars = false)
        gone(WRITE)
        compose.onNodeWithContentDescription(STAR).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("These buttons are for others. You’re looking at your own page.").assertIsDisplayed()
        assertEquals(emptyList<String>(), pressed)
    }

    private companion object {
        const val WRITE = "Message them"
        const val STAR = "Super like. 3 super likes left"
    }
}
