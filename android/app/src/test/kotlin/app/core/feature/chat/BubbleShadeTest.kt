package app.core.feature.chat

import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.PixelMap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.ShadowLayer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class BubbleShadeTest {

    private val density = Density(2f)
    private val shade = BubbleShade(listOf(ShadowLayer(0.dp, 2.dp, 8.dp, (-2).dp, Color.Black.copy(alpha = 0.5f))), round = 20.dp, tail = 4.dp, density = density)

    /** The shade by itself of a bubble of [width] by [height] px, [ROOM] px from every edge. */
    private fun drawn(width: Int, height: Int, tail: Boolean = true): PixelMap {
        val image = ImageBitmap(width + ROOM * 2, height + ROOM * 2)
        CanvasDrawScope().draw(density, LayoutDirection.Rtl, Canvas(image), Size(width.toFloat(), height.toFloat())) {
            translate(ROOM.toFloat(), ROOM.toFloat()) { shade.draw(this, tail) }
        }
        return image.toPixelMap()
    }

    @Test
    fun itFadesOutBeforeItEnds() {
        val page = drawn(240, 120)
        val out = (0 until ROOM).map { page[ROOM + 240 + it, ROOM + 60].alpha }
        assertTrue("there is a shade beside the bubble", out.first() > 0.05f)
        assertEquals(0f, out.last(), 0f)
        // A step where it ends would be a box round every bubble.
        out.zipWithNext().forEach { (nearer, further) -> assertTrue("$out", nearer - further in 0f..0.04f) }
    }

    @Test
    fun itIsOneLineBetweenTheCorners() {
        val page = drawn(240, 120)
        assertEquals(1, (ROOM + 40 until ROOM + 200).map { page[it, ROOM + 124] }.distinct().size)
        assertEquals(1, (ROOM + 40 until ROOM + 80).map { page[ROOM + 244, it] }.distinct().size)
    }

    @Test
    fun theTailHasItsOwnCorner() {
        // Outside a round corner's arc, inside the tail's.
        val at = ROOM + 4 to ROOM + 116
        val tailed = drawn(240, 120)[at.first, at.second].alpha
        val round = drawn(240, 120, tail = false)[at.first, at.second].alpha
        assertTrue("$tailed under the tail, $round without one", tailed > round + 0.05f)
    }

    @Test
    fun aBubbleLowerThanItsCornersHasOneToo() {
        // The three dots: 37 dp tall under corners of 20.
        val page = drawn(150, 74)
        assertTrue(page[ROOM + 75, ROOM + 76].alpha > 0.05f)
        assertEquals(0f, page[ROOM + 75, 0].alpha, 0f)
    }

    private companion object {
        const val ROOM = 40
    }
}
