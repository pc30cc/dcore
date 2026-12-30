package app.core.feature.requests

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.inset
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.ui.components.heartPath
import app.core.ui.theme.OnPhoto
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/**
 * The message on its way: the white capsule becomes a sheet of paper and the
 * glass around it an envelope, the paper slips in, the flap closes, a heart
 * seals it, and it flies up a curve onto the photo, its shadow drawing
 * together under it as it lands. [like] is the heart's own gradient, [violet]
 * the ink of the folds and of the lines on the paper.
 */
internal class LetterFlight(private val like: Brush, private val onLike: Color, private val violet: Color) {
    private val heart = heartPath()
    private val glow = Brush.radialGradient(0f to Color.Black, 0.5f to Color.Black.copy(alpha = 0.5f), 1f to Color.Transparent, center = Offset.Zero, radius = 1f)

    /** The envelope at [p] of its way, from where [sheet] and its [capsule] were; [settle] is the notice's own way, which presses it a little. */
    fun DrawScope.draw(p: Float, settle: Float, sheet: Rect, capsule: Rect) {
        val gather = FastOutSlowInEasing.transform(segment(p, 0f, 0.2f))
        val fly = Fly.transform(segment(p, 0.56f, 1f))
        val body = Size(FlightLayout.width.toPx(), FlightLayout.height.toPx())
        val start = Offset(size.width / 2f, minOf(sheet.center.y, size.height - body.height))
        val end = Offset(size.width / 2f, size.height * LANDING_Y)
        val at = way(start, end, fly)
        val air = sin(PI.toFloat() * fly)

        shadow(at, body, air, gather, landed = fly)
        trail(start, end, fly)
        val press = 1f - 0.05f * sin(PI.toFloat() * settle.coerceIn(0f, 1f))
        withTransform({
            translate(at.x - start.x, at.y - start.y)
            rotate(FlightLayout.TILT * air, start)
            val s = (1f + 0.14f * air) * press
            scale(s, s, start)
        }) {
            val rest = around(start, body)
            envelope(
                box = lerp(sheet, rest, gather),
                corner = lerp(FlightLayout.sheetCorner.toPx(), FlightLayout.corner.toPx(), gather),
                shown = segment(p, 0f, 0.12f),
                gather = gather,
                paper = paper(p, capsule, rest),
                paperShown = segment(p, 0f, 0.05f),
                flap = FastOutSlowInEasing.transform(segment(p, 0.34f, 0.5f)),
                seal = Overshoot.transform(segment(p, 0.47f, 0.6f)),
            )
        }
    }

    /** The paper: from the capsule's place to over the envelope, then down into it. */
    private fun DrawScope.paper(p: Float, capsule: Rect, envelope: Rect): Rect {
        val sheet = Size(FlightLayout.paperWidth.toPx(), FlightLayout.paperHeight.toPx())
        val out = around(Offset(envelope.center.x, envelope.top - sheet.height * 0.08f), sheet)
        val inside = around(Offset(envelope.center.x, envelope.center.y + 1.dp.toPx()), sheet)
        val formed = lerp(capsule, out, FastOutSlowInEasing.transform(segment(p, 0f, 0.2f)))
        return lerp(formed, inside, FastOutSlowInEasing.transform(segment(p, 0.2f, 0.37f)))
    }

    private fun DrawScope.envelope(box: Rect, corner: Float, shown: Float, gather: Float, paper: Rect, paperShown: Float, flap: Float, seal: Float) {
        // Its folds and flap appear once it is nearly an envelope.
        val folds = segment(gather, 0.55f, 1f)
        val outline = Path().apply { addRoundRect(RoundRect(box, CornerRadius(corner))) }
        // 1 open (standing behind it), 0 edge on, -1 closed over it.
        val open = cos(PI.toFloat() * flap)
        val deep = box.height * 0.6f
        if (open > 0f) drawPath(flapPath(box, corner, -deep * open), lerp(Inside, FlapShade, 1f - open), alpha = folds)
        drawPath(outline, lerp(Color.White, Inside, folds), alpha = shown * lerp(0.35f, 1f, gather))

        drawRoundRect(Color.White, paper.topLeft, paper.size, CornerRadius(lerp(FlightLayout.capsuleCorner.toPx(), FlightLayout.paperCorner.toPx(), gather)), alpha = paperShown)
        words(paper, gather * (1f - segment(flap, 0.5f, 1f)))

        clipPath(outline) {
            // The front: lower in the middle, where the flap's point will lie.
            val front = Path().apply {
                moveTo(box.left, box.top)
                lineTo(box.center.x, box.top + box.height * 0.54f)
                lineTo(box.right, box.top)
                lineTo(box.right, box.bottom)
                lineTo(box.left, box.bottom)
                close()
            }
            drawPath(front, Paper, alpha = folds)
            val crease = Path().apply {
                moveTo(box.left, box.bottom)
                lineTo(box.center.x, box.top + box.height * 0.46f)
                lineTo(box.right, box.bottom)
            }
            drawPath(crease, violet, alpha = 0.13f * folds, style = Stroke(FlightLayout.line.toPx(), join = StrokeJoin.Round))
            if (open <= 0f) {
                val closed = flapPath(box, corner, deep * -open)
                drawPath(flapPath(box, corner, deep * -open + FlightLayout.flapShade.toPx()), violet, alpha = 0.1f * folds)
                drawPath(closed, lerp(FlapShade, Color.White, -open), alpha = folds)
                drawPath(closed, violet, alpha = 0.2f * folds, style = Stroke(FlightLayout.line.toPx(), join = StrokeJoin.Round))
            }
        }
        drawPath(outline, violet, alpha = 0.14f * folds, style = Stroke(FlightLayout.line.toPx()))
        if (seal > 0f) seal(Offset(box.center.x, box.top + deep * 0.94f), seal)
    }

    /** The flap: across the top, to a round point [tip] under it (over it when negative). */
    private fun DrawScope.flapPath(box: Rect, corner: Float, tip: Float): Path = Path().apply {
        val round = FlightLayout.point.toPx()
        val y = box.top + tip
        val slope = if (abs(tip) < 1f) 0f else tip / (box.width / 2f) * round
        moveTo(box.left + corner * 0.35f, box.top)
        lineTo(box.center.x - round, y - slope)
        quadraticTo(box.center.x, y, box.center.x + round, y - slope)
        lineTo(box.right - corner * 0.35f, box.top)
        close()
    }

    /** The heart that seals it: the app's one heart, with its white ring. */
    private fun DrawScope.seal(at: Offset, shown: Float) {
        val r = FlightLayout.seal.toPx() / 2f * shown
        drawCircle(violet, r + 1.dp.toPx(), at + Offset(0f, 2.dp.toPx()), alpha = 0.16f)
        drawCircle(Color.White, r, at)
        val inner = r - FlightLayout.sealRing.toPx() * shown
        inset(at.x - inner, at.y - inner, size.width - at.x - inner, size.height - at.y - inner) { drawCircle(like) }
        val side = inner * 1.12f
        withTransform({
            translate(at.x, at.y + side * 0.03f)
            scale(side, side, Offset.Zero)
        }) { drawPath(heart, onLike) }
    }

    /** Three lines of writing on the paper, from the side a line starts. */
    private fun DrawScope.words(paper: Rect, shown: Float) {
        if (shown <= 0f) return
        val pad = paper.width * 0.13f
        val right = layoutDirection == LayoutDirection.Rtl
        LINES.forEachIndexed { i, share ->
            val length = (paper.width - 2 * pad) * share
            val y = paper.top + paper.height * (0.26f + 0.2f * i)
            val from = if (right) paper.right - pad - length else paper.left + pad
            drawRoundRect(violet, Offset(from, y), Size(length, FlightLayout.written.toPx()), CornerRadius(FlightLayout.written.toPx()), alpha = 0.22f * shown)
        }
    }

    /** Soft and wide while it is high in the air, small and close once it lies on the photo. */
    private fun DrawScope.shadow(at: Offset, body: Size, air: Float, shown: Float, landed: Float) {
        val high = maxOf(air, 0.3f * (1f - landed))
        val wide = body.width * lerp(0.56f, 0.8f, high)
        val tall = body.height * lerp(0.34f, 0.62f, high)
        withTransform({
            translate(at.x, at.y + body.height * lerp(0.4f, 0.86f, high))
            scale(wide, tall, Offset.Zero)
        }) { drawCircle(glow, 1f, Offset.Zero, alpha = lerp(0.62f, 0.24f, high) * shown) }
    }

    /** A few small hearts left behind on the way up, each a little later, smaller and fainter. */
    private fun DrawScope.trail(start: Offset, end: Offset, fly: Float) {
        if (fly <= 0f || fly >= 1f) return
        for (i in 1..TRAIL) {
            val behind = fly - 0.08f - i * 0.075f
            if (behind <= 0f) return
            val at = way(start, end, behind)
            val side = (22 - i * 2.6f).dp.toPx()
            val swing = sin(i * 2.4f) * 20.dp.toPx()
            val under = 26.dp.toPx()
            withTransform({
                translate(at.x + swing, at.y + under)
                rotate(swing * 0.6f, Offset.Zero)
                scale(side, side, Offset.Zero)
            }) { drawPath(heart, if (i % 2 == 0) Color.White else OnPhoto.blush, alpha = (1f - segment(fly, 0.55f, 1f)) * (1f - 0.13f * i)) }
        }
    }

    /** The curve from [start] to [end]: out to the side where a line ends, then in. */
    private fun DrawScope.way(start: Offset, end: Offset, at: Float): Offset {
        val out = if (layoutDirection == LayoutDirection.Rtl) 0.12f else 0.88f
        val bend = Offset(size.width * out, lerp(start.y, end.y, 0.42f))
        return lerp(lerp(start, bend, at), lerp(bend, end, at), at)
    }

    private fun around(middle: Offset, size: Size) = Rect(Offset(middle.x - size.width / 2f, middle.y - size.height / 2f), size)

    private companion object {
        val Fly = CubicBezierEasing(0.42f, 0f, 0.16f, 1f)
        val Overshoot = CubicBezierEasing(0.34f, 1.56f, 0.64f, 1f)
        val Inside = Color(0xFFE7DEFA)
        val FlapShade = Color(0xFFD9CDF4)
        val Paper = Color(0xFFFBF9FF)
        val LINES = listOf(1f, 0.82f, 0.46f)
        const val TRAIL = 5
    }
}

/** Where the envelope lands, as a share of the page: on the photo, under the face and over the name. */
internal const val LANDING_Y = 0.52f

internal object FlightLayout {
    val width = 168.dp
    val height = 112.dp
    val corner = 14.dp
    val sheetCorner = 32.dp
    val capsuleCorner = 28.dp
    val paperWidth = 144.dp
    val paperHeight = 96.dp
    val paperCorner = 8.dp
    val written = 5.dp
    val line = 1.25.dp
    val point = 11.dp
    val flapShade = 3.dp
    val seal = 42.dp
    val sealRing = 3.dp
    const val TILT = 11f
}
