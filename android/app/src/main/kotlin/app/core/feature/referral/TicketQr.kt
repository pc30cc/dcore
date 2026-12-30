package app.core.feature.referral

import androidx.compose.runtime.Immutable
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PointMode
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import app.core.ui.components.heartPath
import app.core.ui.theme.Contrast
import app.core.ui.theme.CssLinearGradient
import app.core.ui.theme.Templates
import io.github.alexzhirkevich.qrose.matrix.qr.QrEncoder
import io.github.alexzhirkevich.qrose.matrix.qr.QrErrorCorrection
import kotlin.math.hypot

/**
 * The invite link as a QR code in the ticket's own hand: round dots, eyes
 * with soft corners and a heart in the middle. What the heart takes away is
 * far less than the quarter of a code this one can lose and still be read
 * (`QrErrorCorrection.Q`). It is meant for a white ground, in the page and
 * in the picture alike: a camera needs dark on light.
 */
@Immutable
internal class TicketQr private constructor(
    /** Its side, in the squares a code is made of. */
    val modules: Int,
    private val dark: (Int, Int) -> Boolean,
) {
    private val middle = Offset(modules / 2f, modules / 2f)

    /** The middle of each dot: the eyes are drawn whole, and under the heart there is none. */
    private val dots: List<Offset> = buildList {
        for (y in 0 until modules) {
            for (x in 0 until modules) if (dark(x, y) && !inEye(x, y) && !underHeart(x, y)) add(Offset(x + 0.5f, y + 0.5f))
        }
    }

    private val eyes = listOf(Offset.Zero, Offset(modules - EYE, 0f), Offset(0f, modules - EYE))
    private val ink = Brush.linearGradient(INK, Offset.Zero, Offset(modules.toFloat(), modules.toFloat()))
    private val rose = Brush.linearGradient(HEART_COLORS, Offset(0.4f, -0.4f), Offset(-0.4f, 0.4f))
    private val heart = heartPath()

    /** Draws it [side] pixels wide with its upper left corner at [at]; [there] of it, from the middle outwards, as it comes. */
    fun draw(scope: DrawScope, at: Offset, side: Float, there: Float = 1f) = scope.withTransform({
        translate(at.x, at.y)
        scale(side / modules, side / modules, Offset.Zero)
    }) {
        val reach = there * middle.getDistance()
        drawPoints(if (there >= 1f) dots else dots.filter { (it - middle).getDistance() <= reach }, PointMode.Points, ink, strokeWidth = DOT, cap = StrokeCap.Round)
        for (eye in eyes) {
            drawRoundRect(ink, eye + Offset(0.5f, 0.5f), Size(EYE - 1f, EYE - 1f), CornerRadius(EYE_CORNER), style = Stroke(1f), alpha = there)
            drawRoundRect(ink, eye + Offset(2f, 2f), Size(EYE - 4f, EYE - 4f), CornerRadius(PUPIL_CORNER), alpha = there)
        }
        withTransform({
            translate(middle.x, middle.y)
            scale(HEART, HEART, Offset.Zero)
        }) { drawPath(heart, rose) }
    }

    /** Whether the drawing is dark at ([x], [y]), or null where the heart stands: for reading a picture back. */
    internal fun shows(x: Int, y: Int): Boolean? = if (underHeart(x, y)) null else dark(x, y)

    private fun inEye(x: Int, y: Int): Boolean = (x < EYE && (y < EYE || y >= modules - EYE)) || (x >= modules - EYE && y < EYE)

    private fun underHeart(x: Int, y: Int): Boolean = hypot(x + 0.5f - middle.x, y + 0.5f - middle.y) < HEART_ROOM

    companion object {
        /** The code for [text]. It takes some milliseconds: not on the main thread. */
        fun of(text: String): TicketQr {
            val matrix = QrEncoder(QrErrorCorrection.Q).encode(text)
            return TicketQr(matrix.width) { x, y -> matrix[x, y] }
        }

        /** The brand's own colours, as dark as a camera in a dim room needs them. */
        private val INK = brandStops().map { Contrast.ensure(it, listOf(Color.White), INK_CONTRAST, Color.Black) }
        private val HEART_COLORS = brandStops()

        private fun brandStops(): List<Color> = (Templates.White.paints.moneyFill as? CssLinearGradient)?.colors ?: List(2) { Templates.White.colors.primary }

        private const val INK_CONTRAST = 8.5

        /** An eye's side. */
        private const val EYE = 7f
        private const val EYE_CORNER = 2f
        private const val PUPIL_CORNER = 1f
        private const val DOT = 0.88f

        /** The heart's size, and how far around the middle no dot stands. */
        private const val HEART = 5.6f
        private const val HEART_ROOM = 3.55f
    }
}
