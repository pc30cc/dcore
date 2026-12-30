package app.core.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import app.core.ui.season.LocalSeason
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.random.Random

/** How a [Celebration] moves: thrown out of one point, or falling once over the page. */
sealed interface CelebrationKind {
    /** Out of [x], [y] (shares of the box) in every direction, then down. */
    data class Burst(val x: Float = 0.5f, val y: Float = 0.4f) : CelebrationKind

    data object Fall : CelebrationKind
}

/**
 * Hearts and paper for a moment worth it: a match, a purchase, the end of
 * the sign-up. Each piece goes its way once and is gone; nothing with
 * reduced motion or on a calm day of the year, half of it on a weak phone.
 * Says nothing to a screen reader. Its pieces are the same every time, so a
 * picture of it is too.
 */
@Composable
fun Celebration(kind: CelebrationKind, modifier: Modifier = Modifier, hearts: Boolean = true, colors: List<Color> = FESTIVE) {
    if (LocalReducedMotion.current || LocalSeason.current?.calm == true) return
    val count = if (LocalBlur.current) PIECES else PIECES / 2
    val pieces = remember(count) { Random(SEED).let { r -> List(count) { Piece(r.nextFloat(), r.nextFloat(), r.nextFloat(), r.nextFloat(), r.nextFloat()) } } }
    val heart = remember { heartPath() }
    val clock = remember { Animatable(0f) }
    val length = if (kind is CelebrationKind.Burst) BURST_MS else FALL_MS
    LaunchedEffect(Unit) { clock.animateTo(1f, tween(length, easing = LinearEasing)) }
    Canvas(modifier.clearAndSetSemantics {}) {
        val at = clock.value
        if (at >= 1f) return@Canvas
        pieces.forEachIndexed { index, p ->
            when (kind) {
                is CelebrationKind.Burst -> thrown(kind, p, index, at * length / 1000f, at, hearts, heart, colors)
                CelebrationKind.Fall -> falling(p, index, at, hearts, heart, colors)
            }
        }
    }
}

/** A thrown piece after [seconds]: it slows in the air and gravity takes it. */
private fun DrawScope.thrown(from: CelebrationKind.Burst, p: Piece, index: Int, seconds: Float, share: Float, hearts: Boolean, heart: Path, colors: List<Color>) {
    val angle = (p.a * 2f - 1f) * PI.toFloat() * 0.86f - PI.toFloat() / 2f
    val speed = (240 + 560 * p.b).dp.toPx()
    val drag = 2.4f
    val slowed = (1f - exp(-drag * seconds)) / drag
    val x = size.width * from.x + cos(angle) * speed * slowed + sin(seconds * 5f + p.c * 6f) * 6.dp.toPx()
    val y = size.height * from.y + sin(angle) * speed * slowed + 0.5f * 340.dp.toPx() * seconds * seconds
    val fade = ((1f - share) * 3.2f).coerceIn(0f, 1f)
    val grow = (seconds / 0.16f).coerceAtMost(1f)
    piece(p, index, Offset(x, y), (p.d * 540f - 270f) * seconds, fade, grow, hearts, heart, colors)
}

/** A falling piece: each starts in its own turn during the first third and is through the page by the end. */
private fun DrawScope.falling(p: Piece, index: Int, share: Float, hearts: Boolean, heart: Path, colors: List<Color>) {
    val at = ((share - p.b * 0.35f) / (0.45f + p.c * 0.2f)).coerceIn(0f, 1f)
    if (at <= 0f || at >= 1f) return
    val room = 20.dp.toPx()
    val x = size.width * p.a + sin((at * 2 + p.b) * 2 * PI).toFloat() * 18.dp.toPx()
    val y = -room + (size.height + 2 * room) * at
    piece(p, index, Offset(x, y), at * 540f * (if (index % 2 == 0) 1 else -1), ((1f - at) * 4f).coerceAtMost(1f), 1f, hearts, heart, colors)
}

private fun DrawScope.piece(p: Piece, index: Int, at: Offset, turn: Float, alpha: Float, grow: Float, hearts: Boolean, heart: Path, colors: List<Color>) {
    val color = colors[index % colors.size]
    val side = (9 + p.e * 11).dp.toPx() * grow
    if (side <= 0f || alpha <= 0f) return
    withTransform({
        translate(at.x, at.y)
        // A heart sways; paper turns over.
        rotate(if (hearts && index % 5 < 3) turn * 0.12f else turn, Offset.Zero)
    }) {
        when {
            hearts && index % 5 < 3 -> withTransform({ scale(side, side, Offset.Zero) }) { drawPath(heart, color, alpha = alpha) }
            index % 5 == 3 -> drawCircle(color, side * 0.26f, Offset.Zero, alpha = alpha)
            else -> drawRect(color, Offset(-side * 0.36f, -side * 0.18f), Size(side * 0.72f, side * 0.36f), alpha = alpha)
        }
    }
}

/** A heart in a box of side 1 around the origin. */
internal fun heartPath(): Path = Path().apply {
    moveTo(0f, 0.42f)
    cubicTo(-0.16f, 0.29f, -0.5f, 0.06f, -0.5f, -0.18f)
    cubicTo(-0.5f, -0.34f, -0.38f, -0.44f, -0.25f, -0.44f)
    cubicTo(-0.13f, -0.44f, -0.04f, -0.37f, 0f, -0.27f)
    cubicTo(0.04f, -0.37f, 0.13f, -0.44f, 0.25f, -0.44f)
    cubicTo(0.38f, -0.44f, 0.5f, -0.34f, 0.5f, -0.18f)
    cubicTo(0.5f, 0.06f, 0.16f, 0.29f, 0f, 0.42f)
    close()
}

private class Piece(val a: Float, val b: Float, val c: Float, val d: Float, val e: Float)

/** Rose, magenta, violet, gold and blush: they read on white, on the photo and on the [aurora]. */
private val FESTIVE = listOf(Color(0xFFF2578F), Color(0xFFFFFFFF), Color(0xFFD8348F), Color(0xFFFFC86B), Color(0xFF8B6CF0), Color(0xFFFFC4D8))
private const val PIECES = 64
private const val SEED = 7
private const val BURST_MS = 2_600
private const val FALL_MS = 4_200
