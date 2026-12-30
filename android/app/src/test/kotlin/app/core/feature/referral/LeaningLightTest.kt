package app.core.feature.referral

import android.graphics.Bitmap
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class LeaningLightTest {
    /** How bright each pixel is (0 to 255) after [draw] on black, row by row. */
    private fun drawn(draw: DrawScope.(LeaningLight) -> Unit): List<List<Int>> {
        val image = ImageBitmap(WIDTH, HEIGHT)
        CanvasDrawScope().draw(Density(1f), LayoutDirection.Ltr, Canvas(image), Size(WIDTH.toFloat(), HEIGHT.toFloat())) {
            drawRect(Color.Black)
            draw(LeaningLight(90f, size.height, strongest = 0.5f))
        }
        val picture: Bitmap = image.asAndroidBitmap()
        return List(HEIGHT) { y -> List(WIDTH) { x -> android.graphics.Color.red(picture.getPixel(x, y)) } }
    }

    @Test
    fun `it has no edge anywhere, at the head as at the foot`() {
        for (share in listOf(0.2f, 0.5f, 0.8f)) {
            for (rows in listOf(drawn { it.across(this, size.width, share) }, drawn { it.leading(this, size.width, share) })) {
                assertTrue("nothing was drawn at $share", rows.flatten().max() > 100)
                val steps = rows.map { row -> row.zipWithNext { a, b -> abs(a - b) }.max() }
                assertTrue("an edge of ${steps.max()} at $share", steps.max() <= 6)
            }
        }
    }

    @Test
    fun `it is not there before it sets out, nor once it is across`() {
        for (share in listOf(0f, 1f)) assertTrue(drawn { it.across(this, size.width, share) }.flatten().max() <= 2)
    }

    @Test
    fun `what it leaves behind is nothing at first and everything in the end`() {
        fun covered(share: Float) = drawn { clipPath(it.behind(size.width, share)) { drawRect(Color.White) } }.flatten().count { it > 127 }.toFloat() / (WIDTH * HEIGHT)
        assertEquals(0f, covered(0f), 0.001f)
        assertEquals(0.5f, covered(0.5f), 0.02f)
        assertEquals(1f, covered(1f), 0.001f)
    }

    private companion object {
        const val WIDTH = 300
        const val HEIGHT = 80
    }
}
