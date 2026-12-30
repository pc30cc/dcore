package app.core.ui.components

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DeckActionTokens
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The buttons under a card in each of the panel's choices: pass on the left
 * and like on the right in every language, what is chosen between them, and
 * a finger's room for each on the narrowest phone.
 */
@RunWith(AndroidJUnit4::class)
class DeckMiddleTest {

    @get:Rule val compose = createComposeRule()

    private val pressed = mutableListOf<String>()
    private var middle by mutableStateOf(DeckMiddle())
    private var started = false

    private fun show(middle: DeckMiddle) {
        this.middle = middle
        if (!started) {
            started = true
            compose.setContent {
                AppTheme(template = Templates.White) {
                    DeckActions(
                        onPass = { pressed += "pass" },
                        onMessage = { pressed += "message" },
                        onLike = { pressed += "like" },
                        modifier = Modifier.testTag("row"),
                        onSuperlike = { pressed += "superlike" },
                        middle = this.middle,
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    private val names = mapOf(DeckAction.Pass to "Pass", DeckAction.Message to "Message them", DeckAction.SuperLike to "Super like", DeckAction.Like to "Like")
    private val said = mapOf(DeckAction.Pass to "pass", DeckAction.Message to "message", DeckAction.SuperLike to "superlike", DeckAction.Like to "like")

    private fun everyChoice(name: (DeckAction) -> String = names::getValue) {
        val message = DeckAction.Message
        val star = DeckAction.SuperLike
        for (larger in listOf(true, false)) {
            for (chosen in listOf(listOf(message), listOf(star), listOf(message, star), emptyList())) {
                show(DeckMiddle(chosen, larger))
                val row = listOf(DeckAction.Pass) + chosen + DeckAction.Like
                for (left in names.keys - row.toSet()) compose.onNodeWithContentDescription(name(left)).assertDoesNotExist()
                val places: List<DpRect> = row.map { compose.onNodeWithContentDescription(name(it)).getBoundsInRoot() }
                // Ten between two, but for what whole pixels round off (a pixel is a dp here).
                for ((a, b) in places.zipWithNext()) assertTrue("$chosen larger=$larger: ${b.left - a.right} between two", b.left - a.right >= 9.dp)
                for (place in places) {
                    assertTrue("$chosen larger=$larger: ${place.width} for a finger", place.width >= 48.dp)
                    assertEquals(place.width.value, place.height.value, 0.5f)
                }
                assertEquals("the pass and the like are the same size", places.first().width.value, places.last().width.value, 0.5f)
                for (it in places.drop(1).dropLast(1)) {
                    if (larger) assertTrue(it.width > places.first().width) else assertEquals(places.first().width.value, it.width.value, 0.5f)
                }
                // The words above the row never move with the choice.
                assertEquals(DeckActionTokens.message.value, compose.onNodeWithTag("row").getBoundsInRoot().height.value, 0.5f)
                pressed.clear()
                row.forEach { compose.onNodeWithContentDescription(name(it)).performClick() }
                assertEquals(row.map(said::getValue), pressed)
            }
        }
    }

    @Test
    @Config(qualifiers = "w411dp-h891dp")
    fun everyChoiceStandsInOneRow() = everyChoice()

    @Test
    @Config(qualifiers = "w320dp-h640dp")
    fun everyChoiceHasRoomOnTheNarrowestPhone() = everyChoice()

    /** The pass stays on the left and the like on the right in Persian too: they follow the directions of the drag. */
    @Test
    @Config(qualifiers = "fa-w360dp-h740dp")
    fun theSidesStayInARightToLeftLanguage() =
        everyChoice { mapOf(DeckAction.Pass to "رد", DeckAction.Message to "بهش پیام بده", DeckAction.SuperLike to "سوپرلایک", DeckAction.Like to "لایک").getValue(it) }

    @Test
    fun fourButtonsAreALittleSmallerAndAllGiveWayTogether() {
        fun sides(middle: Int, larger: Boolean, room: Int) = deckSides(middle, larger, room.dp).toList().map { it.value }
        assertEquals(listOf(68f, 74f), sides(1, true, 371))
        assertEquals(listOf(68f, 68f), sides(1, false, 371))
        assertEquals(68f, sides(0, true, 371).first(), 0f)
        assertEquals(68f * 0.88f, sides(2, true, 371).first(), 0.01f)
        assertEquals(74f * 0.88f, sides(2, true, 371).last(), 0.01f)
        // On 320 dp the four and their gaps fill the row.
        val (outer, inner) = sides(2, true, 280)
        assertEquals(280f, outer * 2 + inner * 2 + 5 * 10f, 0.1f)
        // Never under a finger's size, however little room there is.
        assertEquals(listOf(48f, 48f), sides(2, true, 200))
    }
}
