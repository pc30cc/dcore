package app.core.feature.referral

import android.graphics.BlurMaskFilter
import android.graphics.Paint
import android.os.Build
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PointMode
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asAndroidPath
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * The invitation's paper, which is glass: cut like a ticket ([ticketPath]),
 * smoked just enough for white words to be read over the brightest corner
 * of the aurora, with a rosette engraved around the code as on a banknote,
 * a bright rim and the holes along which the stub tears off. One drawing
 * for the page and for the picture that is sent.
 *
 * [stub] is the lower part's height and [rosette] the middle of the
 * engraving, both in pixels.
 */
internal class TicketArt(private val size: Size, private val stub: Float, private val rosette: Offset, density: Density) : Density by density {
    private val cut = ticketPath(size, stub, density)
    private val smoke = Brush.linearGradient(0f to SMOKE.copy(alpha = 0.1f), 1f to SMOKE.copy(alpha = 0.34f), start = Offset.Zero, end = Offset(size.width, size.height))
    private val body = Brush.linearGradient(
        0f to Color.White.copy(alpha = 0.3f),
        0.42f to Color.White.copy(alpha = 0.12f),
        1f to Color.White.copy(alpha = 0.08f),
        start = Offset.Zero,
        end = Offset(size.width, size.height),
    )
    private val rim = Brush.linearGradient(
        0f to Color.White.copy(alpha = 0.9f),
        0.3f to Color.White.copy(alpha = 0.34f),
        0.62f to Color.White.copy(alpha = 0.22f),
        1f to Color.White.copy(alpha = 0.7f),
        start = Offset.Zero,
        end = Offset(size.width, size.height),
    )
    private val shine = Brush.radialGradient(
        0f to Color.White.copy(alpha = 0.22f),
        0.5f to Color.White.copy(alpha = 0.08f),
        1f to Color.White.copy(alpha = 0f),
        center = Offset.Zero,
        radius = size.width * SHINE_REACH,
    )
    private val engraving = List(ROSETTES) { ring -> rosettePath(size.width * (0.3f + ring * 0.13f), ring) }
    private val holes = perforation()
    private val dark = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = SHADOW.toArgb()
        maskFilter = BlurMaskFilter(SHADOW_BLUR.toPx(), BlurMaskFilter.Blur.NORMAL)
    }

    /** Draws it with its upper left corner at the origin, the light falling on it from [light] (-1 to 1 each way from its usual place). */
    fun draw(scope: DrawScope, light: Offset = Offset.Zero) = with(scope) {
        shadow()
        drawPath(cut, smoke)
        drawPath(cut, body)
        clipPath(cut) {
            translate(rosette.x, rosette.y) { engraving.forEach { drawPath(it, Color.White, alpha = ENGRAVED, style = Stroke(HAIR.toPx())) } }
            translate(size.width * (0.24f + 0.42f * light.x), size.height * (0.1f + 0.34f * light.y)) { drawCircle(shine, size.width * SHINE_REACH, Offset.Zero) }
        }
        drawPoints(holes, PointMode.Points, Color.White.copy(alpha = 0.62f), strokeWidth = HOLE.toPx(), cap = StrokeCap.Round)
        drawPath(cut, rim, style = Stroke(RIM.toPx()))
    }

    /** What it keeps the light from, around it only: under glass it would show. A phone before Android 9 draws no soft edge, so none at all. */
    private fun DrawScope.shadow() = clipPath(cut, ClipOp.Difference) {
        drawIntoCanvas { canvas ->
            val paper = canvas.nativeCanvas
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P && paper.isHardwareAccelerated) return@drawIntoCanvas
            paper.save()
            paper.translate(0f, SHADOW_DROP.toPx())
            paper.drawPath(cut.asAndroidPath(), dark)
            paper.restore()
        }
    }

    /** The holes from notch to notch. */
    private fun perforation(): List<Offset> {
        val from = TicketCut.notch.toPx() + HOLES_IN.toPx()
        val room = size.width - 2 * from
        val count = (room / HOLE_EVERY.toPx()).toInt().coerceAtLeast(1)
        return List(count + 1) { Offset(from + room * it / count, size.height - stub) }
    }

    /** A closed line that swings in and out [WAVES] times on its way round, as engraving machines draw them. */
    private fun rosettePath(radius: Float, ring: Int): Path = Path().apply {
        for (step in 0..ROSETTE_STEPS) {
            val turn = step * 2f * PI.toFloat() / ROSETTE_STEPS
            val r = radius * (1f + SWING * sin(turn * WAVES + ring * PI.toFloat() / 2f))
            val at = Offset(r * cos(turn), r * sin(turn))
            if (step == 0) moveTo(at.x, at.y) else lineTo(at.x, at.y)
        }
        close()
    }

    private companion object {
        /** The dark that is in the glass: the aurora's own violet, near black. */
        val SMOKE = Color(0xFF1A0733)
        val SHADOW = Color(0xFF14062E).copy(alpha = 0.55f)
        val SHADOW_BLUR = 20.dp
        val SHADOW_DROP = 12.dp
        val RIM = 1.2.dp
        val HAIR = 0.8.dp
        val HOLE = 2.6.dp
        val HOLE_EVERY = 8.dp
        val HOLES_IN = 6.dp
        const val ENGRAVED = 0.13f
        const val SHINE_REACH = 0.72f
        const val ROSETTES = 5
        const val WAVES = 18
        const val SWING = 0.1f
        const val ROSETTE_STEPS = 720
    }
}

/** How a ticket is cut. */
internal object TicketCut {
    val corner = 26.dp
    val notch = 11.dp

    /** Half of each hole it was torn from the book by stays in its lower edge. */
    val bite = 3.6.dp
    val biteEvery = 13.dp
}

/** A ticket as a shape: what is clipped to it, or lies in its shadow. [stub] is the height under the notches. */
internal class TicketShape(private val stub: Dp) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline =
        Outline.Generic(ticketPath(size, with(density) { stub.toPx() }, density))

    override fun equals(other: Any?): Boolean = other is TicketShape && other.stub == stub

    override fun hashCode(): Int = stub.hashCode()
}

/**
 * The outline: round corners, a round notch out of each side [stub] pixels
 * above the lower edge, and that edge torn along its holes.
 */
internal fun ticketPath(size: Size, stub: Float, density: Density): Path = with(density) {
    val corner = TicketCut.corner.toPx().coerceAtMost(stub / 2f)
    val notch = TicketCut.notch.toPx()
    val bite = TicketCut.bite.toPx()
    val (w, h) = size.width to size.height
    val tear = h - stub
    val room = w - 2 * corner
    val bites = (room / TicketCut.biteEvery.toPx()).toInt()
    Path().apply {
        moveTo(corner, 0f)
        lineTo(w - corner, 0f)
        arcTo(Rect(Offset(w - corner, corner), corner), -90f, 90f, false)
        lineTo(w, tear - notch)
        arcTo(Rect(Offset(w, tear), notch), -90f, -180f, false)
        lineTo(w, h - corner)
        arcTo(Rect(Offset(w - corner, h - corner), corner), 0f, 90f, false)
        for (i in 0 until bites) {
            val x = w - corner - room * (i + 0.5f) / bites
            lineTo(x + bite, h)
            arcTo(Rect(Offset(x, h), bite), 0f, -180f, false)
        }
        lineTo(corner, h)
        arcTo(Rect(Offset(corner, h - corner), corner), 90f, 90f, false)
        lineTo(0f, tear + notch)
        arcTo(Rect(Offset(0f, tear), notch), 90f, -180f, false)
        lineTo(0f, corner)
        arcTo(Rect(Offset(corner, corner), corner), 180f, 90f, false)
        close()
    }
}

/** The white tile a code lies on, [side] pixels wide with its corner at [at], and [qr] on it as far as it has come. */
internal fun DrawScope.codeTile(qr: TicketQr?, at: Offset, side: Float, there: Float = 1f) {
    drawRoundRect(Color.White, at, Size(side, side), CornerRadius(side * TILE_CORNER))
    qr?.draw(this, at + Offset(side * TILE_PAD, side * TILE_PAD), side * (1f - 2 * TILE_PAD), there)
}

private const val TILE_CORNER = 0.13f
private const val TILE_PAD = 0.095f
