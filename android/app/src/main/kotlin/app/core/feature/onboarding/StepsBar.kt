package app.core.feature.onboarding

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.CssLinearGradient
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import kotlin.math.abs

/**
 * The way through sign-up as one line: it grows as one piece from step to
 * step, violet where it began and rose at its head, where a small light goes
 * ahead of it and burns brighter while it moves. It starts where the line of
 * text starts, so it grows leftwards in Persian. One node for TalkBack
 * («مرحله‌ی ۳ از ۱۰»); before the steps are known ([count] 0) an empty line that
 * says nothing.
 */
@Composable
internal fun StepsBar(position: Int, count: Int, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val language = screenLanguage()
    val share = if (count > 0) (position.toFloat() / count).coerceIn(0f, 1f) else 0f
    val spoken = if (count > 0) brandString(R.string.ui_step_of, Numerals.format(position, language), Numerals.format(count, language)) else null
    val grown = animateFloatAsState(
        share,
        if (LocalReducedMotion.current) tween(Motion.REDUCED_MS) else spring(dampingRatio = 0.86f, stiffness = 130f),
        label = "steps",
    )
    val colors = remember(t) { growth(t) }
    val track = t.colors.text.copy(alpha = BarLayout.TRACK)
    Spacer(
        modifier
            .height(SignUpLook.bar)
            .then(
                if (spoken == null) {
                    Modifier
                } else {
                    Modifier.semantics {
                        progressBarRangeInfo = ProgressBarRangeInfo(share, 0f..1f)
                        stateDescription = spoken
                    }
                },
            )
            .drawBehind {
                drawRoundRect(track, cornerRadius = CornerRadius(size.height / 2f))
                val at = grown.value.coerceIn(0f, 1f)
                // A line whose head is still far away burns brighter there.
                if (at > 0f) way(at, colors, moving = (abs(share - at) * BarLayout.FLARE).coerceAtMost(1f))
            },
    )
}

/** The line as far as [at] of the whole, from the side the page is read from, and the light at its head. */
private fun DrawScope.way(at: Float, colors: List<Color>, moving: Float) {
    val back = layoutDirection == LayoutDirection.Rtl
    val long = (size.width * at).coerceAtLeast(size.height)
    val start = if (back) size.width else 0f
    val head = if (back) size.width - long else long
    drawRoundRect(
        Brush.linearGradient(colors, Offset(start, 0f), Offset(head, 0f)),
        topLeft = Offset(minOf(start, head), 0f),
        size = Size(long, size.height),
        cornerRadius = CornerRadius(size.height / 2f),
    )
    light(Offset(head + (if (back) 1f else -1f) * size.height / 2f, size.height / 2f), colors.last(), moving)
}

/** A white point with the line's last colour around it, wider and stronger while it is [moving] (0..1). */
private fun DrawScope.light(at: Offset, color: Color, moving: Float) {
    val reach = lerp(BarLayout.glow, BarLayout.glowMoving, moving).toPx()
    val glow = color.copy(alpha = lerp(BarLayout.GLOW, 1f, moving))
    drawCircle(Brush.radialGradient(listOf(glow, color.copy(alpha = 0f)), center = at, radius = reach), reach, at)
    drawCircle(Color.White, BarLayout.light.toPx(), at)
}

/** Violet to rose, as the template draws its own progress where that is a gradient. */
private fun growth(t: AppTemplate): List<Color> =
    ((t.paints.progressFill as? CssLinearGradient) ?: (t.paints.moneyFill as? CssLinearGradient))?.colors?.takeIf { it.size > 1 }
        ?: listOf(t.colors.primary, t.colors.primary)

private object BarLayout {
    /** The light at the head, a little more than the line is high, and how far it shines at rest and on its way. */
    val light = 2.8.dp
    val glow = 8.dp
    val glowMoving = 14.dp

    const val TRACK = 0.13f
    const val GLOW = 0.62f

    /** How much of the way still to go makes the light its brightest. */
    const val FLARE = 14f
}
