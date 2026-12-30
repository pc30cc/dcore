package app.core.feature.poem

import android.content.Context
import android.graphics.Bitmap
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.font.createFontFamilyResolver
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.sp
import app.core.common.runCatchingUnlessCancelled
import app.core.media.SharedPictures
import app.core.ui.components.AuroraLights
import app.core.ui.components.auroraColors
import app.core.ui.theme.PersianFamily
import app.core.ui.theme.Templates
import app.core.ui.theme.Trimmed
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * A couplet as a picture to send: a page of the book on the app's festive
 * ground, 1080 by 1350, the same for every phone and template. It names the
 * poet and the app, never the person.
 */
internal object PoemPicture {
    /** Draws [couplet] and opens the share sheet on it; false when that failed. */
    suspend fun send(context: Context, couplet: Couplet, from: String, sign: String, title: String): Boolean {
        val picture = runCatchingUnlessCancelled { draw(context, couplet, from, sign) }.getOrNull() ?: return false
        return SharedPictures.send(context, picture, "couplet", title)
    }

    suspend fun draw(context: Context, couplet: Couplet, from: String, sign: String): Bitmap = withContext(Dispatchers.Default) {
        val density = Density(SCALE)
        val image = ImageBitmap(WIDTH, HEIGHT)
        val measurer = TextMeasurer(createFontFamilyResolver(context.applicationContext), density, LayoutDirection.Rtl)
        CanvasDrawScope().draw(density, LayoutDirection.Rtl, Canvas(image), Size(WIDTH.toFloat(), HEIGHT.toFloat())) { page(measurer, couplet, from, sign) }
        image.asAndroidBitmap()
    }

    private fun DrawScope.page(measurer: TextMeasurer, couplet: Couplet, from: String, sign: String) {
        AuroraLights(auroraColors(Templates.White), size).draw(this)
        val ink = PaperInk
        val side = SIDE * SCALE
        val top = TOP * SCALE
        val paper = Size(size.width - 2 * side, PAPER * SCALE)
        translate(side, top) { PoemPaper(paper, SCALE, ink).draw(this) }

        val middle = size.width / 2f
        val sun = SUN * SCALE
        var y = top + ABOVE_SUN * SCALE + sun
        Shamseh(sun, ink.gold, ink.paperBottom).draw(this, Offset(middle, y))

        val size = fitted(measurer, couplet, (paper.width - 2 * INNER * SCALE).toInt(), max = LARGEST)
        val halves = listOf(couplet.first, couplet.second).map { measurer.measure(it, nastaliq(size, ink.ink), softWrap = false, maxLines = 1) }
        val signed = measurer.measure(from, line(15f, FontWeight.Medium, ink.goldWord))
        // The couplet stands in the middle of what the sun and the poet's line leave free.
        val from0 = y + sun
        val until = top + paper.height - BELOW_POET * SCALE - signed.size.height
        y = (from0 + until - halves.sumOf { it.size.height }) / 2f
        halves.forEach { half ->
            drawText(half, topLeft = Offset(middle - half.size.width / 2f, y))
            y += half.size.height
        }
        drawText(signed, topLeft = Offset(middle - signed.size.width / 2f, until))

        val name = measurer.measure(sign, line(20f, FontWeight.Bold, Color.White))
        val under = top + paper.height
        drawText(name, topLeft = Offset(middle - name.size.width / 2f, under + (this.size.height - under - name.size.height) / 2f))
    }

    private fun line(size: Float, weight: FontWeight, color: Color) =
        TextStyle(fontFamily = PersianFamily, fontWeight = weight, fontSize = size.sp, color = color, platformStyle = Trimmed)

    private const val WIDTH = 1080
    private const val HEIGHT = 1350

    /** Three pixels to a dp: the picture is laid out as a phone 360 dp wide. */
    private const val SCALE = 3f
    private const val SIDE = 22f
    private const val TOP = 26f
    private const val PAPER = 358f
    private const val INNER = 26f
    private const val SUN = 44f
    private const val ABOVE_SUN = 34f
    private const val BELOW_POET = 34f
    private const val LARGEST = 40
}
