package app.core.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ImageShader
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import app.core.ui.theme.AppTheme
import app.core.ui.theme.CssLinearGradient
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * What a thread is drawn on. Light: the page takes the tint the other side's
 * bubbles have elsewhere, and their bubbles are white on it, a little over it
 * ([shade]). Dark: the page stays the app's own and the bubbles are the
 * lighter ones, which needs no shade.
 */
@Immutable
internal class ThreadInk(val ground: Color, val theirs: Color, val capsule: Color, val star: Color, val shade: BubbleShade?)

@Composable
internal fun threadInk(): ThreadInk {
    val t = AppTheme.template
    val density = LocalDensity.current
    return remember(t, density) {
        val c = t.colors
        if (t.dark) {
            ThreadInk(ground = c.bg, theirs = c.bubbleIn, capsule = c.surface2, star = c.text.copy(alpha = 0.03f), shade = null)
        } else {
            ThreadInk(
                ground = c.bubbleIn, theirs = c.surface1, capsule = c.surface1, star = c.primary.copy(alpha = 0.045f),
                shade = t.shadows.segShadow.filterNot { it.inset }.takeIf { it.isNotEmpty() }?.let { BubbleShade(it, t.radii.lg, t.radii.bubbleTail, density) },
            )
        }
    }
}

/**
 * The thread's page: its tone, and over it a tiling of eight-pointed stars
 * so faint that it is felt more than seen. One tile is drawn once and
 * repeated, so a long thread costs one rectangle.
 */
@Composable
internal fun Modifier.threadGround(ink: ThreadInk = threadInk()): Modifier = drawWithCache {
    val side = GroundLayout.tile.toPx().roundToInt().coerceAtLeast(1)
    val tile = starTile(side, ink.star, this)
    val stars: Brush = ShaderBrush(ImageShader(tile, TileMode.Repeated, TileMode.Repeated))
    onDrawBehind {
        drawRect(ink.ground)
        drawRect(stars)
    }
}

/** One tile: the star in its middle, and the lines that reach its neighbours' points. */
private fun starTile(side: Int, color: Color, density: Density): ImageBitmap {
    val image = ImageBitmap(side, side)
    val size = Size(side.toFloat(), side.toFloat())
    CanvasDrawScope().draw(density, LayoutDirection.Ltr, Canvas(image), size) {
        val pen = Stroke(GroundLayout.line.toPx(), join = StrokeJoin.Round)
        val c = Offset(size.width / 2, size.height / 2)
        val outer = size.width * GroundLayout.STAR
        // The inner corners of the star {8/2}: where its two squares cross.
        val inner = outer * (cos(PI / 4) / cos(PI / 8)).toFloat()
        val star = Path()
        for (i in 0 until 16) {
            val r = if (i % 2 == 0) outer else inner
            val a = PI / 8 * i
            val x = c.x + r * cos(a).toFloat()
            val y = c.y + r * sin(a).toFloat()
            if (i == 0) star.moveTo(x, y) else star.lineTo(x, y)
        }
        star.close()
        drawPath(star, color, style = pen)
        // From the four points on the axes to the tile's edges, where the next star's line goes on.
        val reach = size.width / 2
        for (i in 0 until 4) {
            val a = PI / 2 * i
            val x = cos(a).toFloat()
            val y = sin(a).toFloat()
            drawLine(color, Offset(c.x + outer * x, c.y + outer * y), Offset(c.x + reach * x, c.y + reach * y), pen.width)
        }
        // The small diamonds in the corners, a quarter of each in this tile.
        val d = size.width * GroundLayout.DIAMOND
        for (corner in listOf(Offset.Zero, Offset(size.width, 0f), Offset(0f, size.height), Offset(size.width, size.height))) {
            val diamond = Path().apply {
                moveTo(corner.x - d, corner.y)
                lineTo(corner.x, corner.y - d)
                lineTo(corner.x + d, corner.y)
                lineTo(corner.x, corner.y + d)
                close()
            }
            drawPath(diamond, color, style = pen)
        }
    }
    return image
}

/**
 * What the account's own bubbles are filled with. A template whose bubbles
 * are a gradient gets one as large as the window and down it, seen through
 * all of them: each is close to one tone, and it turns as the bubble travels
 * up the screen. A plain colour stays plain. Where the bubble is, is read
 * while it is drawn, again whenever [list] moves.
 */
@Composable
internal fun Modifier.ownBubbleFill(list: LazyListState): Modifier {
    val paint = AppTheme.template.paints.bubbleOut
    if (paint !is CssLinearGradient) return background(paint)
    val tall = remember(paint) { CssLinearGradient(GroundLayout.OWN_ANGLE, paint.colors, paint.stops) }
    val window = LocalWindowInfo.current.containerSize
    val place = remember { arrayOfNulls<LayoutCoordinates>(1) }
    return onPlaced { place[0] = it }.drawWithCache {
        val whole = ShaderBrush(tall.createShader(window.toSize().takeUnless { it.isEmpty() } ?: size))
        onDrawBehind {
            @Suppress("UNUSED_EXPRESSION")
            list.firstVisibleItemScrollOffset
            val at = place[0]?.takeIf { it.isAttached }?.positionInWindow() ?: Offset.Zero
            translate(-at.x, -at.y) { drawRect(whole, topLeft = at, size = size) }
        }
    }
}

private object GroundLayout {
    val tile = 58.dp
    val line = 1.dp

    /** The star's points and the corner diamonds, as shares of the tile's side. */
    const val STAR = 0.33f
    const val DIAMOND = 0.13f

    /** Down the screen, a little to the left: a bubble keeps a hint of the turn from side to side. */
    const val OWN_ANGLE = 200f
}
