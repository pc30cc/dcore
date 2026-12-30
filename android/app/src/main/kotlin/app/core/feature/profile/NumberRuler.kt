package app.core.feature.profile

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.calculateTargetValue
import androidx.compose.animation.core.spring
import androidx.compose.animation.splineBasedDecay
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt

/**
 * A number chosen on a ruler that slides under a needle in the middle. One
 * step of it is as wide as a fingertip moves on purpose, where a slider over
 * a hundred centimetres would give each of them a few pixels. Thrown, it
 * runs on and settles on a whole number; every number passed is felt.
 *
 * [mark] is what stands under every tenth line, or null where the reader is
 * told the number in another unit than the ruler counts. TalkBack has it as
 * a slider called [name] that says [said].
 */
@Composable
internal fun NumberRuler(
    value: Int,
    range: IntRange,
    onValue: (Int) -> Unit,
    name: String,
    said: String,
    modifier: Modifier = Modifier,
    mark: ((Int) -> String)? = null,
) {
    val t = AppTheme.template
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    val density = LocalDensity.current
    val calm = LocalReducedMotion.current
    // Numbers grow the way the page reads: to the left in Persian.
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val step = with(density) { RulerLayout.step.toPx() }
    val at = remember(range) { Animatable(value.coerceIn(range).toFloat()).apply { updateBounds(range.first.toFloat(), range.last.toFloat()) } }
    val chosen by rememberUpdatedState(onValue)
    LaunchedEffect(at) {
        snapshotFlow { at.value.roundToInt() }.distinctUntilChanged().drop(1).collect {
            haptics(Touch.Select)
            chosen(it)
        }
    }
    val drag = rememberDraggableState { delta -> scope.launch { at.snapTo(at.value + delta / step) } }
    val measurer = rememberTextMeasurer()
    val numbers = t.type.caption
    val ink = t.colors.text3
    val needle = t.paints.sliderFill
    Canvas(
        modifier
            .fillMaxWidth()
            .height(with(density) { if (mark != null) RulerLayout.lines + RulerLayout.numberTop + numbers.lineHeight.toDp() else RulerLayout.lines })
            .draggable(
                drag,
                Orientation.Horizontal,
                // A ruler still running is caught where it is touched.
                startDragImmediately = at.isRunning,
                reverseDirection = !rtl,
                onDragStarted = { at.stop() },
                onDragStopped = { velocity ->
                    val thrown = splineBasedDecay<Float>(density).calculateTargetValue(at.value * step, velocity) / step
                    val target = thrown.roundToInt().coerceIn(range).toFloat()
                    if (calm) at.snapTo(target) else at.animateTo(target, spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = RulerLayout.SETTLE), initialVelocity = velocity / step)
                },
            )
            .semantics {
                contentDescription = name
                stateDescription = said
                progressBarRangeInfo = ProgressBarRangeInfo(value.toFloat(), range.first.toFloat()..range.last.toFloat(), steps = (range.last - range.first - 1).coerceAtLeast(0))
                setProgress { target ->
                    scope.launch { at.snapTo(target.roundToInt().toFloat()) }
                    true
                }
            },
    ) {
        ruler(at.value, range, step, rtl, ink, numbers.copy(color = t.colors.text2), measurer, mark)
        needle(needle)
    }
}

/** The lines near the middle, fading towards the edges, and a number under every tenth. */
private fun DrawScope.ruler(at: Float, range: IntRange, step: Float, rtl: Boolean, ink: Color, numbers: TextStyle, measurer: TextMeasurer, mark: ((Int) -> String)?) {
    val half = size.width / 2f
    val reach = half / step
    val high = RulerLayout.lines.toPx()
    val width = RulerLayout.line.toPx()
    for (n in maxOf(range.first, ceil(at - reach).toInt())..minOf(range.last, floor(at + reach).toInt())) {
        val away = (n - at) * step
        val x = half + if (rtl) -away else away
        val near = (1f - (abs(away) / half)).coerceIn(0f, 1f)
        val clear = (near * RulerLayout.FADE).coerceAtMost(1f)
        val height = when {
            n % 10 == 0 -> RulerLayout.tall
            n % 5 == 0 -> RulerLayout.middle
            else -> RulerLayout.small
        }.toPx()
        drawRoundRect(ink, Offset(x - width / 2f, (high - height) / 2f), Size(width, height), CornerRadius(width / 2f), alpha = clear * if (n % 5 == 0) 1f else RulerLayout.FAINT)
        if (mark != null && n % 10 == 0) {
            val word = measurer.measure(mark(n), numbers)
            drawText(word, topLeft = Offset(x - word.size.width / 2f, high + RulerLayout.numberTop.toPx()), alpha = clear)
        }
    }
}

private fun DrawScope.needle(paint: Brush) {
    val high = RulerLayout.lines.toPx()
    val width = RulerLayout.needle.toPx()
    drawRoundRect(paint, Offset((size.width - width) / 2f, 0f), Size(width, high), CornerRadius(width / 2f))
}

private object RulerLayout {
    /** From one number to the next. */
    val step = 11.dp
    val lines = 56.dp
    val tall = 36.dp
    val middle = 26.dp
    val small = 16.dp
    val line = 2.dp
    val needle = 4.dp
    val numberTop = 8.dp

    /** How sharply the lines come out of the edges, and how much fainter the ones between are. */
    const val FADE = 1.8f
    const val FAINT = 0.6f
    const val SETTLE = 120f
}
