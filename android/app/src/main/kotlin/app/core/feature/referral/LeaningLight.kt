package app.core.feature.referral

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.translate

/**
 * A soft band of light that leans as it falls, over something [height]
 * pixels high: [width] of them from side to side, and [strongest] along its
 * middle. It is drawn as wide as its lean needs: in a box no wider than
 * itself its corners would be cut off before they have faded, and a light
 * with an edge is a stripe.
 */
internal class LeaningLight(width: Float, private val height: Float, strongest: Float) {
    private val brush = Brush.linearGradient(
        0f to Color.White.copy(alpha = 0f),
        0.5f to Color.White.copy(alpha = strongest),
        1f to Color.White.copy(alpha = 0f),
        start = Offset.Zero,
        end = Offset(width, width * LEAN),
    )

    /** Its left side at the foot, and its right side at the head. */
    private val left = -height * LEAN
    private val right = width * (1f + LEAN * LEAN)

    /** How far its middle stands to the right of itself at the head, and to the left at the foot. */
    private val slope = height * LEAN / 2f

    /** On its way across [room] pixels: just before them at [share] 0, just past them at 1. */
    fun across(scope: DrawScope, room: Float, share: Float) = scope.paint(-right + (room + right - left) * share)

    /** On its way across [room] pixels with its middle as the edge of [behind] it. */
    fun leading(scope: DrawScope, room: Float, share: Float) = scope.paint(middle(room, share) - right / 2f + slope)

    /** What the light has already passed of [room] pixels, [share] of its way across them: nothing at 0, everything at 1. */
    fun behind(room: Float, share: Float): Path {
        val x = middle(room, share)
        return Path().apply {
            moveTo(minOf(0f, x - slope), 0f)
            lineTo(x + slope, 0f)
            lineTo(x - slope, height)
            lineTo(minOf(0f, x - slope), height)
            close()
        }
    }

    /** Where its middle is, halfway down. */
    private fun middle(room: Float, share: Float) = -slope + (room + 2f * slope) * share

    private fun DrawScope.paint(from: Float) = translate(from, 0f) { drawRect(brush, Offset(left, 0f), Size(right - left, height)) }

    private companion object {
        const val LEAN = 0.36f
    }
}
