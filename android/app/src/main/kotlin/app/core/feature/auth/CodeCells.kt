package app.core.feature.auth

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.inset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import androidx.core.graphics.ColorUtils
import app.core.i18n.AppLanguage
import app.core.i18n.Numerals
import app.core.ui.components.slowDrift
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.insetShadow
import kotlin.math.PI
import kotlin.math.sin
import kotlinx.coroutines.delay

/** How the code in the cells stands. */
internal enum class CodeStand { Typed, Wrong, Right }

/**
 * The code's cells, left to right in every language, in [language]'s
 * numerals. A digit pops in where it lands; a code that comes whole (from
 * the text message, or pasted) runs in one digit after the other. The ring
 * and the caret glide on to the next cell. A wrong code stands in `--error`;
 * a right one turns cell after cell, from green to the violet the next page
 * goes on with.
 */
@Composable
internal fun CodeCells(code: String, length: Int, language: AppLanguage, focused: Boolean, stand: CodeStand, modifier: Modifier = Modifier) {
    val before = digitsBefore(code)
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        BoxWithConstraints(modifier, contentAlignment = Alignment.TopCenter) {
            // Narrower, in the same proportions, where they do not all fit.
            val width = minOf(CellLayout.width, (maxWidth - CellLayout.gap * (length - 1)) / length)
            Row(
                Modifier.nextCell(code.length.coerceAtMost(length - 1), shown = focused && stand == CodeStand.Typed && code.length < length, width = width),
                horizontalArrangement = Arrangement.spacedBy(CellLayout.gap),
            ) {
                repeat(length) { i ->
                    CodeCell(code.getOrNull(i), width, language, stand, late = (i - before).coerceAtLeast(0), order = i, last = (length - 1).coerceAtLeast(1))
                }
            }
        }
    }
}

/** How many digits there were before the last ones came or went. */
@Composable
private fun digitsBefore(code: String): Int {
    val seen = remember { intArrayOf(code.length, code.length) }
    if (seen[1] != code.length) {
        seen[0] = seen[1]
        seen[1] = code.length
    }
    return seen[0]
}

/** One cell: [late] is its digit's turn among those that came together, [order] its own among all of them ([last] is the last one's). */
@Composable
private fun CodeCell(digit: Char?, width: Dp, language: AppLanguage, stand: CodeStand, late: Int, order: Int, last: Int) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.md)
    val still = LocalReducedMotion.current
    val wrong = stand == CodeStand.Wrong
    val first = remember { digit }
    val right = animateFloatAsState(
        if (stand == CodeStand.Right) 1f else 0f,
        if (still) tween(Motion.REDUCED_MS) else tween(CodeCellsMotion.TURN_MS, delayMillis = order * CodeCellsMotion.NEXT_MS, easing = Motion.Standard),
        label = "right",
    )
    val words = animateColorAsState(if (wrong) t.colors.error else t.colors.text, tween(if (still) 0 else Motion.INSTANT_MS), label = "words")
    // The dark template's colours are light ones: they take a white digit only once they are darker.
    val green = if (t.dark) lerp(t.colors.onlineText, Color.Black, CellLayout.GREEN_DARKER) else t.colors.onlineText
    val violet = if (t.dark) lerp(t.colors.primary, Color.Black, CellLayout.VIOLET_DARKER) else t.colors.primary
    val turned = roundTheWheel(green, violet, order / last.toFloat())
    Box(
        Modifier
            .size(width, width * CellLayout.HEIGHT)
            .graphicsLayer {
                val lift = 1f + CodeCellsMotion.LIFT * sin(right.value * PI.toFloat())
                scaleX = lift
                scaleY = lift
            }
            .background(t.colors.surfaceField, shape)
            .then(if (wrong) Modifier.border(CellLayout.ring, t.colors.error, shape) else Modifier.insetShadow(shape, if (digit != null) t.shadows.fieldLine + t.shadows.otpFilled else t.shadows.fieldLine))
            .drawBehind { if (right.value > 0f) drawRoundRect(turned, cornerRadius = CornerRadius(t.radii.md.toPx()), alpha = right.value) },
        contentAlignment = Alignment.Center,
    ) {
        if (digit != null) {
            val pop = popping(digit, late, there = digit == first)
            BasicText(
                Numerals.digits(digit.toString(), language),
                Modifier.graphicsLayer {
                    alpha = (pop.value * 2f).coerceIn(0f, 1f)
                    scaleX = CodeCellsMotion.FROM + (1f - CodeCellsMotion.FROM) * pop.value
                    scaleY = scaleX
                },
                style = t.type.number,
                color = { lerp(words.value, t.colors.onPrimary, right.value) },
            )
        }
    }
}

/** [share] of the way from one colour to another round the colour wheel: what lies between green and violet is blue, not grey. */
private fun roundTheWheel(from: Color, to: Color, share: Float): Color {
    val (a, b) = listOf(from, to).map { color -> FloatArray(3).also { ColorUtils.colorToHSL(color.toArgb(), it) } }
    return Color.hsl(lerp(a[0], b[0], share), lerp(a[1], b[1], share), lerp(a[2], b[2], share))
}

/** 0 to 1 as [digit] pops in, a moment later for each that came with it and stands before it; 1 for one that is [there] since the page was made. */
@Composable
private fun popping(digit: Char, late: Int, there: Boolean): State<Float> {
    val still = LocalReducedMotion.current
    val pop = remember(digit) { Animatable(if (still || there) 1f else 0f) }
    LaunchedEffect(pop) {
        if (pop.value < 1f) {
            delay(late * CodeCellsMotion.RUN_MS)
            pop.animateTo(1f, spring(dampingRatio = 0.5f, stiffness = 620f))
        }
    }
    return pop.asState()
}

/** The ring and the caret of the cell that comes next: they glide to it, and go out with the last digit. */
@Composable
private fun Modifier.nextCell(at: Int, shown: Boolean, width: Dp): Modifier {
    val t = AppTheme.template
    val still = LocalReducedMotion.current
    val place = animateFloatAsState(at.toFloat(), if (still) snap() else spring(dampingRatio = 0.8f, stiffness = 900f), label = "next")
    val there = animateFloatAsState(if (shown) 1f else 0f, tween(if (still) 0 else Motion.SHORT_MS), label = "ring")
    val beat = slowDrift(CodeCellsMotion.CARET_MS)
    return drawWithContent {
        drawContent()
        if (there.value == 0f) return@drawWithContent
        val cell = width.toPx()
        val left = place.value * (cell + CellLayout.gap.toPx())
        inset(left = left, top = 0f, right = size.width - left - cell, bottom = 0f) {
            val line = CellLayout.ring.toPx()
            drawRoundRect(t.paints.primaryRing, Offset(line / 2f, line / 2f), Size(size.width - line, size.height - line), CornerRadius(t.radii.md.toPx() - line / 2f), alpha = there.value, style = Stroke(line))
            val caret = Size(CellLayout.caretWidth.toPx(), CellLayout.caretHeight.toPx())
            drawRoundRect(t.colors.caret, Offset((size.width - caret.width) / 2f, (size.height - caret.height) / 2f), caret, CornerRadius(caret.width / 2f), alpha = there.value * (1f - CodeCellsMotion.CARET_FADES * beat.value))
        }
    }
}

private object CellLayout {
    /** 50 × 62 each. */
    val width = 50.dp
    const val HEIGHT = 1.24f
    val gap = 10.dp
    val ring = 2.dp
    val caretWidth = 2.dp
    val caretHeight = 26.dp
    const val GREEN_DARKER = 0.42f
    const val VIOLET_DARKER = 0.12f
}

private object CodeCellsMotion {
    /** What a digit pops in from, and how much later each of several that come together does. */
    const val FROM = 0.4f
    const val RUN_MS = 45L
    const val CARET_MS = 560
    const val CARET_FADES = 0.85f

    /** A right code: how long one cell turns, how much later the next begins, how far each swells. */
    const val TURN_MS = 220
    const val NEXT_MS = 42
    const val LIFT = 0.09f
}
