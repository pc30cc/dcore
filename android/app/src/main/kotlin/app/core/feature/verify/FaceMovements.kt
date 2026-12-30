package app.core.feature.verify

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import app.core.R
import app.core.i18n.brandString
import app.core.model.VerificationPrompt
import app.core.ui.theme.LocalReducedMotion
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/** The movement in words, as large as the page allows. */
@Composable
internal fun movementText(prompt: VerificationPrompt): String = brandString(
    when (prompt) {
        VerificationPrompt.TurnRight -> R.string.verify_turn_right
        VerificationPrompt.TurnLeft -> R.string.verify_turn_left
        VerificationPrompt.Smile -> R.string.verify_smile
        VerificationPrompt.Blink -> R.string.verify_blink
        // Never asked for: a check with one is not filmed ([app.core.model.VerificationTicket.isKnown]).
        VerificationPrompt.Unknown -> R.string.verify_frame
    },
)

/**
 * A small face in white lines, [size] high, that makes the movement [prompt]
 * again and again, for who is faster with a picture than with words. It is the
 * person's mirror image, as they see themselves over it: «right» is the
 * right side of the screen, in every language, and its nose and the arrow
 * go there. With reduced motion it stands still at the end of the movement.
 */
@Composable
internal fun MovingFace(prompt: VerificationPrompt, size: Dp, modifier: Modifier = Modifier) {
    val done = movement(prompt)
    val line = remember { Path() }
    Canvas(modifier.size(width = size * (WIDE / HIGH), height = size).clearAndSetSemantics {}) {
        scale(this.size.height / HIGH, pivot = Offset.Zero) { face(prompt, done.value, line) }
    }
}

/** How far the movement is, 0 to 1: there, held a moment, and back. */
@Composable
private fun movement(prompt: VerificationPrompt): State<Float> {
    if (LocalReducedMotion.current) return remember(prompt) { mutableFloatStateOf(1f) }
    val frames = if (prompt == VerificationPrompt.Blink) {
        // Twice in a row, quickly, as eyes do.
        keyframes<Float> {
            durationMillis = BLINK_MS
            0f at 0 using LinearEasing
            1f at 380 using LinearEasing
            0f at 560 using LinearEasing
            0f at 720 using LinearEasing
            1f at 860 using LinearEasing
            0f at 1_040 using LinearEasing
            0f at BLINK_MS
        }
    } else {
        keyframes {
            durationMillis = MOVE_MS
            0f at 0 using LinearEasing
            0f at 180 using SOFT
            1f at 980 using LinearEasing
            1f at 1_560 using SOFT
            0f at 2_160
        }
    }
    return rememberInfiniteTransition(label = "movement").animateFloat(0f, 0f, infiniteRepeatable(frames), label = "movement")
}

/** Every line of it is drawn with the one [line]: a new one for each, sixty times a second, would be thrown away at once. */
private fun DrawScope.face(prompt: VerificationPrompt, done: Float, line: Path) {
    val side = when (prompt) {
        VerificationPrompt.TurnRight -> 1f
        VerificationPrompt.TurnLeft -> -1f
        else -> 0f
    }
    val turn = side * done * TURN
    val smile = if (prompt == VerificationPrompt.Smile) done else REST_SMILE
    val open = if (prompt == VerificationPrompt.Blink) 1f - done else 1f
    head()
    for (eye in EYES) eye(turn + eye, open, happy = if (prompt == VerificationPrompt.Smile) done else 0f, line)
    nose(turn, line)
    mouth(turn, smile, line)
    if (side != 0f) arrow(side, done, line)
}

private inline fun Path.anew(draw: Path.() -> Unit): Path = apply {
    rewind()
    draw()
}

private fun DrawScope.head() = drawOval(Color.White, Offset(CX - RX, CY - RY), Size(RX * 2, RY * 2), style = LINE)

/** Where something at [angle] of the head is, seen from in front: the head is round, and it turns. */
private fun across(angle: Float, out: Float = 1f): Float = CX + RX * out * sin(angle)

private fun DrawScope.eye(angle: Float, open: Float, happy: Float, line: Path) {
    val near = cos(angle)
    if (near <= 0.12f) return
    val at = Offset(across(angle, EYE_DEPTH), CY + EYE_Y)
    val wide = EYE_W * near
    when {
        // Laughing eyes are bows.
        happy > 0.5f -> drawPath(
            line.anew {
                moveTo(at.x - wide * 1.3f, at.y + 1f)
                quadraticTo(at.x, at.y - 3.4f * happy, at.x + wide * 1.3f, at.y + 1f)
            },
            Color.White,
            style = LINE,
        )
        open < 0.3f -> drawPath(
            line.anew {
                moveTo(at.x - wide * 1.3f, at.y - 0.4f)
                quadraticTo(at.x, at.y + 2f, at.x + wide * 1.3f, at.y - 0.4f)
            },
            Color.White,
            style = LINE,
        )
        else -> drawOval(Color.White, Offset(at.x - wide, at.y - EYE_H * open), Size(wide * 2, EYE_H * open * 2))
    }
}

private fun DrawScope.nose(turn: Float, line: Path) {
    val bridge = across(turn, NOSE_DEPTH)
    val tip = across(turn, NOSE_TIP)
    drawPath(
        line.anew {
            moveTo(bridge, CY - 1f)
            quadraticTo(tip, CY + 4.5f, tip - (tip - CX) * 0.12f, CY + 5f)
        },
        Color.White,
        style = THIN,
    )
}

private fun DrawScope.mouth(turn: Float, smile: Float, line: Path) {
    val wide = MOUTH + MOUTH_MORE * smile
    val from = across(turn - wide, MOUTH_DEPTH)
    val to = across(turn + wide, MOUTH_DEPTH)
    val y = CY + MOUTH_Y - 1.5f * smile
    drawPath(
        line.anew {
            moveTo(from, y)
            quadraticTo(across(turn, MOUTH_DEPTH), y + 9f * smile, to, y)
            if (smile > 0.8f) close()
        },
        Color.White,
        style = LINE,
    )
}

/** Beside the head, the way it goes: it runs ahead of the face and comes back with it. */
private fun DrawScope.arrow(side: Float, done: Float, line: Path) {
    val tip = CX + side * (ARROW_AT + ARROW_RUN * done)
    val back = tip - side * ARROW_LONG
    drawPath(
        line.anew {
            moveTo(back, CY)
            lineTo(tip, CY)
            moveTo(tip - side * ARROW_HEAD, CY - ARROW_HEAD)
            lineTo(tip, CY)
            lineTo(tip - side * ARROW_HEAD, CY + ARROW_HEAD)
        },
        Color.White.copy(alpha = 0.55f + 0.45f * abs(done)),
        style = LINE,
    )
}

/** The face is drawn in a box of 76 by 48: the head as high as it goes, room for the arrow on both sides. */
private const val WIDE = 76f
private const val HIGH = 48f
private const val CX = 38f
private const val CY = 24f
private const val RX = 17.5f
private const val RY = 22f

/** How far the head turns, in radians: enough to see, not enough to hurt. */
private const val TURN = 0.72f
private val EYES = listOf(-0.42f, 0.42f)
private const val EYE_DEPTH = 0.9f
private const val EYE_Y = -5f
private const val EYE_W = 2.1f
private const val EYE_H = 3f
private const val NOSE_DEPTH = 0.96f
private const val NOSE_TIP = 1.2f
private const val MOUTH = 0.3f
private const val MOUTH_MORE = 0.22f
private const val MOUTH_DEPTH = 0.92f
private const val MOUTH_Y = 11f
private const val REST_SMILE = 0.16f
private const val ARROW_AT = 27f
private const val ARROW_RUN = 5f
private const val ARROW_LONG = 7.5f
private const val ARROW_HEAD = 3.4f
private val LINE = Stroke(2.4f, cap = StrokeCap.Round, join = StrokeJoin.Round)
private val THIN = Stroke(2f, cap = StrokeCap.Round, join = StrokeJoin.Round)
private const val MOVE_MS = 2_400
private const val BLINK_MS = 1_900
private val SOFT = CubicBezierEasing(0.4f, 0f, 0.2f, 1f)
