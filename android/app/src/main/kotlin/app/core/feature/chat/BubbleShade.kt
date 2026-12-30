package app.core.feature.chat

import android.graphics.BlurMaskFilter
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.nativePaint
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import app.core.ui.theme.ShadowLayer
import kotlin.math.absoluteValue
import kotlin.math.ceil
import kotlin.math.roundToInt

/**
 * The shade under the other side's bubbles. It is one small picture of a
 * bubble's [layers] of shadow, drawn once and stretched between its corners
 * under all of them: a long thread keeps two of these (the last of a group
 * has a tail) and not one for every message, and there is room round it for
 * the shade to fade out to nothing. [round] is the bubble's corners, [tail]
 * the one its tail is at.
 */
@Stable
internal class BubbleShade(private val layers: List<ShadowLayer>, round: Dp, tail: Dp, density: Density) : Density by density {
    private val round = round.toPx()
    private val tail = tail.toPx()

    /** From the picture's edge: how far in the bubble begins, and how far in its own edge is a straight line. */
    private val reach = ceil(layers.maxOf { FADE * it.blur.toPx() + it.spread.toPx() + maxOf(it.x.toPx().absoluteValue, it.y.toPx().absoluteValue) }).toInt()
    private val corner = reach + ceil(this.round).toInt()

    private val whole by lazy { picture(this.round) }
    private val tailed by lazy { picture(this.tail) }

    fun draw(scope: DrawScope, tail: Boolean) {
        val width = scope.size.width.roundToInt()
        val height = scope.size.height.roundToInt()
        // A bubble lower than two of its corners shows what fits of them.
        val columns = pieces(width, minOf(corner, reach + width / 2))
        val rows = pieces(height, minOf(corner, reach + height / 2))
        val image = if (tail) tailed else whole
        for (y in rows) for (x in columns) {
            scope.drawImage(image, IntOffset(x.from, y.from), IntSize(x.long, y.long), IntOffset(x.to, y.to), IntSize(x.reaches, y.reaches), filterQuality = FilterQuality.None)
        }
    }

    /** One stretch of the picture ([long] from [from]) and of the page ([reaches] from [to]) it goes on. */
    private class Piece(val from: Int, val long: Int, val to: Int, val reaches: Int)

    /** The two ends as they are, [end] long, and between them the picture's middle, one pixel of it, for all the rest of [side]. */
    private fun pieces(side: Int, end: Int) = listOf(
        Piece(0, end, -reach, end),
        Piece(corner, 1, end - reach, side + (reach - end) * 2),
        Piece(corner * 2 + 1 - end, end, side + reach - end, end),
    ).filter { it.reaches > 0 }

    /** The shade by itself: a bubble of nothing but its corners, [left] the lower left one. */
    private fun picture(left: Float): ImageBitmap {
        val side = corner * 2 + 1
        val image = ImageBitmap(side, side)
        val canvas = Canvas(image)
        for (layer in layers.asReversed()) {
            val spread = layer.spread.toPx()
            val near = reach - spread
            val far = side - reach + spread
            val x = layer.x.toPx()
            val y = layer.y.toPx()
            val turn = CornerRadius((round + spread).coerceAtLeast(0f))
            val shape = RoundRect(near + x, near + y, far + x, far + y, turn, turn, turn, CornerRadius((left + spread).coerceAtLeast(0f)))
            val paint = Paint().apply {
                color = layer.color
                // The gaussian of a CSS shadow is half of its blur; this is the radius the filter makes that one of.
                val blur = (layer.blur.toPx() / 2 - 0.5f) / 0.57735f
                if (blur > 0f) nativePaint.maskFilter = BlurMaskFilter(blur, BlurMaskFilter.Blur.NORMAL)
            }
            canvas.drawPath(Path().apply { addRoundRect(shape) }, paint)
        }
        return image
    }

    private companion object {
        /** A gaussian ends at three times its own size, which is half of the blur. */
        const val FADE = 1.5f
    }
}

/** The page's shade under a bubble of theirs ([ThreadInk.shade]); the account's own have their colour and need none. */
internal fun Modifier.bubbleShade(ink: ThreadInk, mine: Boolean, tail: Boolean): Modifier {
    val shade = ink.shade.takeIf { !mine } ?: return this
    return drawBehind { shade.draw(this, tail) }
}
