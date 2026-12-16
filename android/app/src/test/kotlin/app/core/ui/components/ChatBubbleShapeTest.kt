package app.core.ui.components

import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/**
 * [bubbleShape] by physical corners: the tail is the bottom-right for the
 * account's own bubble and the bottom-left for the other side's, the rest
 * round, and the layout direction never mirrors it.
 */
@RunWith(AndroidJUnit4::class)
class ChatBubbleShapeTest {

    @Test
    fun theTailIsTheBottomCornerOnTheBubblesOwnSideInEitherDirection() {
        for (direction in LayoutDirection.entries) {
            val mine = outline(mine = true, tail = true, direction)
            assertEquals("$direction, own", listOf(ROUND, ROUND, TAIL, ROUND), radii(mine))
            val theirs = outline(mine = false, tail = true, direction)
            assertEquals("$direction, theirs", listOf(ROUND, ROUND, ROUND, TAIL), radii(theirs))
        }
    }

    @Test
    fun aBubbleThatIsNotTheNewestOfItsRunIsRoundEverywhere() {
        for (direction in LayoutDirection.entries) {
            for (mine in listOf(true, false)) {
                assertEquals("$direction, mine=$mine", List(4) { ROUND }, radii(outline(mine, tail = false, direction)))
            }
        }
    }

    private fun outline(mine: Boolean, tail: Boolean, direction: LayoutDirection): RoundRect {
        val shape = bubbleShape(mine, tail, round = ROUND.dp, tailRadius = TAIL.dp)
        return (shape.createOutline(Size(200f, 80f), direction, Density(1f)) as Outline.Rounded).roundRect
    }

    /** Top-left, top-right, bottom-right, bottom-left. */
    private fun radii(r: RoundRect): List<Float> =
        listOf(r.topLeftCornerRadius.x, r.topRightCornerRadius.x, r.bottomRightCornerRadius.x, r.bottomLeftCornerRadius.x)

    private companion object {
        const val ROUND = 20f
        const val TAIL = 6f
    }
}
