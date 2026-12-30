package app.core.ui.season

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import app.core.ui.components.heartPath
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.random.Random

/**
 * What is in the air of a season: blossom falling at Nowruz, sparks rising
 * on the fire eve, stars over Yalda. A few pieces, slow, drawn by the app
 * itself, faint behind the words ([words]: where they stand in this box);
 * they hang still with reduced motion and on a weak phone, and say nothing to
 * a screen reader.
 */
@Composable
fun SeasonDrift(motif: SeasonMotif, modifier: Modifier = Modifier, words: List<Rect> = emptyList()) {
    if (motif == SeasonMotif.None) return
    val time: State<Float> = if (LocalReducedMotion.current || !LocalBlur.current) {
        remember { mutableFloatStateOf(STILL) }
    } else {
        rememberInfiniteTransition(label = "season").animateFloat(0f, 1f, infiniteRepeatable(tween(ROUND_MS, easing = LinearEasing), RepeatMode.Restart), label = "drift")
    }
    val pieces = remember(motif) { Random(motif.ordinal * 31 + 5).let { r -> List(PIECES) { Drifting(r) } } }
    Spacer(
        modifier.clearAndSetSemantics {}.clipToBounds().drawWithCache {
            val art = SeasonArt(words)
            onDrawBehind {
                pieces.forEachIndexed { i, piece -> art.draw(this, motif, piece, i, time.value) }
            }
        },
    )
}

/** One piece: where it hangs, how large it is, how many times it crosses in a round, and its own turn. */
private class Drifting(r: Random) {
    val x = r.nextFloat()
    val start = r.nextFloat()
    val size = r.nextFloat()
    val rounds = 1 + r.nextInt(2)
    val sway = r.nextFloat()
    val turn = r.nextFloat()
}

private class SeasonArt(private val words: List<Rect>) {
    private val heart = heartPath()

    /** A petal with its small notch, standing on the origin, one unit long. */
    private val petal = Path().apply {
        moveTo(0f, 0f)
        cubicTo(-0.42f, -0.18f, -0.52f, -0.7f, -0.2f, -0.98f)
        lineTo(0f, -0.86f)
        lineTo(0.2f, -0.98f)
        cubicTo(0.52f, -0.7f, 0.42f, -0.18f, 0f, 0f)
        close()
    }
    private val leaf = Path().apply {
        moveTo(0f, 0.5f)
        cubicTo(-0.42f, 0.24f, -0.4f, -0.22f, 0f, -0.5f)
        cubicTo(0.4f, -0.22f, 0.42f, 0.24f, 0f, 0.5f)
        close()
    }
    private val star = Path().apply {
        moveTo(0f, -0.5f)
        quadraticTo(0.06f, -0.06f, 0.5f, 0f)
        quadraticTo(0.06f, 0.06f, 0f, 0.5f)
        quadraticTo(-0.06f, 0.06f, -0.5f, 0f)
        quadraticTo(-0.06f, -0.06f, 0f, -0.5f)
        close()
    }

    fun draw(scope: DrawScope, motif: SeasonMotif, p: Drifting, index: Int, time: Float) = with(scope) {
        when (motif) {
            SeasonMotif.None -> Unit
            SeasonMotif.Stars -> star(p, index, time)
            SeasonMotif.Sparks -> spark(p, index, time)
            SeasonMotif.Hearts -> crossing(p, time, up = true) { side, turn, alpha ->
                rotated(turn * 0.12f) { sized(side) { drawPath(heart, BLUSH[index % BLUSH.size], alpha = alpha * 0.7f) } }
            }
            SeasonMotif.Petals -> crossing(p, time, up = false) { side, turn, alpha ->
                rotated(turn) { if (index % 4 == 0) blossom(side, alpha) else sized(side * 0.62f) { drawPath(petal, BLOSSOM[index % BLOSSOM.size], alpha = alpha * 0.86f) } }
            }
            SeasonMotif.Leaves -> crossing(p, time, up = false) { side, turn, alpha ->
                rotated(turn) {
                    sized(side) {
                        drawPath(leaf, AUTUMN[index % AUTUMN.size], alpha = alpha * 0.9f)
                        drawLine(Color.White, Offset(0f, -0.4f), Offset(0f, 0.62f), strokeWidth = 0.035f, alpha = alpha * 0.4f)
                    }
                }
            }
        }
    }

    /** A piece on its way over the box, down or [up]; it comes in and goes out softly. */
    private inline fun DrawScope.crossing(p: Drifting, time: Float, up: Boolean, piece: DrawScope.(side: Float, turn: Float, alpha: Float) -> Unit) {
        val at = (p.start + time * p.rounds).mod(1f)
        val side = (12 + 10 * p.size).dp.toPx()
        val y = (size.height + 2 * side) * (if (up) 1f - at else at) - side
        val x = size.width * p.x + sin((at * 2f + p.sway) * TURN) * 14.dp.toPx()
        val alpha = minOf(1f, at * 6f, (1f - at) * 6f) * besideWords(x, y, side)
        translated(x, y) { piece(side, (p.turn + at * p.rounds) * 360f, alpha) }
    }

    /** How much shows of a piece of [reach] around ([x], [y]): all of it beside the words, a little of it behind them. */
    private fun DrawScope.besideWords(x: Float, y: Float, reach: Float): Float {
        var away = Float.MAX_VALUE
        words.forEach { if (!it.isEmpty) away = minOf(away, hypot(maxOf(it.left - x, x - it.right, 0f), maxOf(it.top - y, y - it.bottom, 0f))) }
        val part = ((away - reach) / 14.dp.toPx()).coerceIn(0f, 1f)
        return BEHIND + (1f - BEHIND) * part * part * (3f - 2f * part)
    }

    /** Five petals around a golden heart. */
    private fun DrawScope.blossom(side: Float, alpha: Float) {
        repeat(5) { i -> rotated(i * 72f) { sized(side * 0.6f) { drawPath(petal, BLOSSOM[0], alpha = alpha * 0.95f) } } }
        drawCircle(Color(0xFFFFC24D), side * 0.13f, Offset.Zero, alpha = alpha)
    }

    /** It stands where it is, brighter and fainter in its own time. */
    private fun DrawScope.star(p: Drifting, index: Int, time: Float) {
        val glow = 0.5f + 0.5f * sin((time * (3 + index % 3) + p.start) * TURN)
        val side = (7 + 13 * p.size).dp.toPx()
        val x = size.width * p.x
        val y = size.height * p.start
        translated(x, y) {
            sized(side * (0.8f + 0.2f * glow)) { drawPath(star, Color(0xFFFFF1D0), alpha = (0.22f + 0.7f * glow) * besideWords(x, y, side / 2)) }
        }
    }

    /** A glowing ember going up, fading as it cools. */
    private fun DrawScope.spark(p: Drifting, index: Int, time: Float) {
        val at = (p.start + time * (p.rounds + 1)).mod(1f)
        val radius = (1.6f + 2.4f * p.size).dp.toPx()
        val x = size.width * p.x + sin((at * 3f + p.sway) * TURN) * 10.dp.toPx() * at
        val y = size.height * (1.05f - 1.1f * at)
        val alpha = minOf(1f, at * 8f) * (1f - at) * (0.75f + 0.25f * cos((time * 24 + index).mod(1f) * TURN)) * besideWords(x, y, radius * 2)
        translated(x, y) {
            sized(radius * 4f) { drawCircle(EMBER, 1f, Offset.Zero, alpha = alpha * 0.6f) }
            drawCircle(Color(0xFFFFE2A0), radius, Offset.Zero, alpha = alpha)
        }
    }
}

private inline fun DrawScope.translated(x: Float, y: Float, draw: DrawScope.() -> Unit) = withTransform({ translate(x, y) }, draw)
private inline fun DrawScope.rotated(degrees: Float, draw: DrawScope.() -> Unit) = withTransform({ rotate(degrees, Offset.Zero) }, draw)
private inline fun DrawScope.sized(side: Float, draw: DrawScope.() -> Unit) = withTransform({ scale(side, side, Offset.Zero) }, draw)

private const val TURN = (2 * PI).toFloat()
private const val PIECES = 20
private const val BEHIND = 0.14f
private const val ROUND_MS = 30_000

/** Where the pieces hang when nothing moves. */
private const val STILL = 0.37f
private val BLOSSOM = listOf(Color(0xFFFFE6EF), Color(0xFFFFC9DC), Color(0xFFFFF6FA), Color(0xFFFFB3CE))
private val AUTUMN = listOf(Color(0xFFFFC65C), Color(0xFFF28A3C), Color(0xFFFFE0A3), Color(0xFFE8604A))
private val BLUSH = listOf(Color(0xFFFFD6E4), Color(0xFFFFFFFF), Color(0xFFFFA9C6))
private val EMBER = Brush.radialGradient(listOf(Color(0xFFFF9A3C), Color(0x00FF9A3C)), center = Offset.Zero, radius = 1f)
