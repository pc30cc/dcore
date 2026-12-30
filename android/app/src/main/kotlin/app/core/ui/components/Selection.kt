package app.core.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.RangeSlider
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.inset
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Touch
import app.core.ui.theme.outerShadow
import app.core.ui.theme.rememberHaptics
import kotlin.math.abs
import kotlin.math.floor

/**
 * Two or three options on a 48 dp `--surface-2` track (`--r-button`); the
 * chosen one is the `--seg-thumb` with `--on-seg-thumb` and `--seg-shadow`,
 * the others `--text-2`. The thumb slides to the next one, longer the faster
 * it goes. Labels stay on one line: when one no longer fits
 * its segment (large text, a narrow phone), every label steps down to one
 * size at which all fit (11 sp at least) before any is cut. Each option
 * takes touches over its full 48 dp cell; the press shows inside the
 * thumb's rounded shape, never as a square over the track. Not [enabled]
 * (a purchase under way), the options do not change.
 */
@Composable
fun SegmentedControl(
    options: List<String>,
    selected: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val t = AppTheme.template
    val reduced = LocalReducedMotion.current
    val haptics = rememberHaptics()
    val shape = RoundedCornerShape(t.radii.button)
    BoxWithConstraints(
        modifier
            .fillMaxWidth()
            .height(48.dp)
            .clip(shape)
            .background(t.colors.surface2, shape),
    ) {
        val count = options.size.coerceAtLeast(1)
        val gap = 4.dp
        val segment = (maxWidth - 8.dp - gap * (count - 1)) / count
        val index = selected.coerceIn(0, count - 1)
        val scale = labelScale(options, segment - SEGMENT_PADDING * 2)
        val at = remember { Animatable(index.toFloat()) }
        LaunchedEffect(index) { if (reduced) at.snapTo(index.toFloat()) else at.animateTo(index.toFloat(), Motion.tabDrop()) }
        Box(
            Modifier
                .padding(4.dp)
                .offset { IntOffset(((segment + gap) * at.value).roundToPx(), 0) }
                .width(segment)
                .height(40.dp)
                .graphicsLayer {
                    val stretch = (abs(at.velocity) * 0.03f).coerceAtMost(0.12f)
                    scaleX = 1f + stretch
                    scaleY = 1f - stretch * 0.5f
                }
                .outerShadow(shape, t.shadows.segShadow)
                .background(t.colors.segThumb, shape),
        )
        Row(Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 4.dp).selectableGroup(), horizontalArrangement = Arrangement.spacedBy(gap)) {
            options.forEachIndexed { i, label ->
                val on = i == selected
                val interaction = remember { MutableInteractionSource() }
                val color by animateColorAsState(if (on) t.colors.onSegThumb else t.colors.text2, tween(if (reduced) 0 else Motion.SHORT_MS, easing = Motion.Standard), label = "segment label")
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .selectable(selected = on, interactionSource = interaction, indication = null, enabled = enabled, role = Role.Tab) {
                            if (!on) haptics(Touch.Select)
                            onSelect(i)
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(Modifier.fillMaxWidth().height(40.dp).clip(shape).indication(interaction, ripple()))
                    val style = if (on) t.type.chipStrong else t.type.labelSm
                    Text(
                        label,
                        style = if (scale < 1f) style.copy(fontSize = style.fontSize * scale) else style,
                        color = color,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(horizontal = SEGMENT_PADDING),
                    )
                }
            }
        }
    }
}

private val SEGMENT_PADDING = 10.dp
private const val SEGMENT_MIN_SP = 11f

/**
 * How much the segments' labels shrink so that every one fits [width] in the
 * chosen (bolder) style: 1 when they fit as they are; never below 11 sp.
 */
@Composable
private fun labelScale(labels: List<String>, width: Dp): Float {
    val t = AppTheme.template
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val style = t.type.chipStrong
    return remember(labels, width, style, density) {
        val room = with(density) { width.toPx() }
        val widest = labels.maxOfOrNull { measurer.measure(it, style, maxLines = 1, softWrap = false).size.width } ?: 0
        if (widest <= room || widest == 0 || room <= 0f) {
            1f
        } else {
            val base = style.fontSize.value
            // Whole half points, so the size settles instead of creeping.
            val fitted = floor(base * room / widest * 2f) / 2f
            (fitted.coerceAtLeast(SEGMENT_MIN_SP) / base).coerceAtMost(1f)
        }
    }
}

/** 0 while off and 1 while on, springing from one to the other; there at once with reduced motion. */
@Composable
private fun springTo(on: Boolean): Animatable<Float, AnimationVector1D> {
    val reduced = LocalReducedMotion.current
    val at = remember { Animatable(if (on) 1f else 0f) }
    LaunchedEffect(on) {
        val to = if (on) 1f else 0f
        if (reduced) at.snapTo(to) else at.animateTo(to, spring(dampingRatio = 0.8f, stiffness = 620f))
    }
    return at
}

/**
 * A switch (52 × 32, a 48 dp target): a white thumb on `--switch-off`, or on
 * `--switch-on` once it is at the end. The thumb stretches while it moves
 * and the colour comes with it. Without [onCheckedChange] it only shows: the
 * row it is in toggles.
 */
@Composable
fun AppSwitch(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val at = springTo(checked)
    val toggle = if (onCheckedChange != null) {
        Modifier.toggleable(value = checked, enabled = enabled, role = Role.Switch) {
            haptics(Touch.Select)
            onCheckedChange(it)
        }
    } else {
        Modifier
    }
    // The whole 52 × 48 area toggles (the track is 32 dp tall inside it).
    Box(modifier.then(toggle).sizeIn(minWidth = 52.dp, minHeight = 48.dp), contentAlignment = Alignment.Center) {
        Spacer(
            Modifier
                .size(52.dp, 32.dp)
                .graphicsLayer { alpha = if (enabled) 1f else 0.5f }
                .drawBehind { appSwitch(t, at.value.coerceIn(0f, 1f), at.velocity) },
        )
    }
}

/** The switch with its thumb [at] its way (0 to 1), longer the faster it goes ([speed], ways a second). */
private fun DrawScope.appSwitch(t: AppTemplate, at: Float, speed: Float) {
    val round = CornerRadius(size.height / 2f)
    drawRoundRect(t.colors.switchOff, cornerRadius = round)
    // Off, a quiet edge says where the switch is on a page of nearly its own colour.
    val line = 1.dp.toPx()
    drawRoundRect(
        t.colors.switchOffRing,
        topLeft = Offset(line / 2f, line / 2f),
        size = Size(size.width - line, size.height - line),
        cornerRadius = CornerRadius((size.height - line) / 2f),
        alpha = 0.5f * (1f - at),
        style = Stroke(line),
    )
    if (at > 0f) drawRoundRect(t.paints.switchOn, cornerRadius = round, alpha = at)
    val pad = 3.dp.toPx()
    val thumb = size.height - pad * 2f
    val width = thumb + (abs(speed) * 1.dp.toPx()).coerceAtMost(7.dp.toPx())
    val start = pad + (size.width - pad * 2f - width) * at
    val left = if (layoutDirection == LayoutDirection.Rtl) size.width - start - width else start
    val whole = Size(width, thumb)
    val r = CornerRadius(thumb / 2f)
    drawRoundRect(Color.Black.copy(alpha = 0.07f), Offset(left, pad + 2.5.dp.toPx()), whole, r)
    drawRoundRect(Color.Black.copy(alpha = 0.10f), Offset(left, pad + 1.dp.toPx()), whole, r)
    drawRoundRect(t.colors.switchThumb, Offset(left, pad), whole, r)
}

/** The check inside a 24 dp radio (15 dp) and checkbox (16 dp), drawn heavy (3 units of 24). */
private const val RADIO_CHECK = 15f / 24f
private const val CHECKBOX_CHECK = 16f / 24f
private const val CHECK_LINE = 3f / 24f

/** A radio (24 dp): a 2 dp `--outline` ring, or `--switch-on` with an `--on-primary` check that draws itself. */
@Composable
fun AppRadio(selected: Boolean, modifier: Modifier = Modifier, size: Dp = 24.dp) = DrawnMark(selected, modifier, size, size / 2, RADIO_CHECK)

/** A checkbox (24 dp, `--r-check`): a 2 dp `--outline` edge, or `--switch-on` with an `--on-primary` check that draws itself. */
@Composable
fun AppCheckbox(checked: Boolean, modifier: Modifier = Modifier, size: Dp = 24.dp) = DrawnMark(checked, modifier, size, AppTheme.template.radii.check, CHECKBOX_CHECK)

/** An empty ring that fills from its middle as it is chosen, its check written after it; the other way round when it is not any more. */
@Composable
private fun DrawnMark(on: Boolean, modifier: Modifier, size: Dp, radius: Dp, checkShare: Float) {
    val t = AppTheme.template
    val reduced = LocalReducedMotion.current
    val filled = animateFloatAsState(
        if (on) 1f else 0f,
        tween(
            when {
                reduced -> 0
                on -> Motion.MEDIUM_MS
                else -> Motion.SHORT_MS
            },
            easing = Motion.Standard,
        ),
        label = "mark",
    )
    Spacer(
        modifier.size(size).drawWithCache {
            val side = this.size.width * checkShare
            val unit = side / 24f
            val from = (this.size.width - side) / 2f
            val check = Path().apply {
                moveTo(from + 5f * unit, from + 12.5f * unit)
                lineTo(from + 9.5f * unit, from + 17f * unit)
                lineTo(from + 19f * unit, from + 7.5f * unit)
            }
            val measure = PathMeasure().apply { setPath(check, false) }
            val written = Path()
            val corner = CornerRadius(radius.toPx())
            val ring = 2.dp.toPx()
            onDrawBehind {
                val at = filled.value
                if (at < 1f) {
                    drawRoundRect(
                        t.colors.outline,
                        topLeft = Offset(ring / 2f, ring / 2f),
                        size = Size(this.size.width - ring, this.size.height - ring),
                        cornerRadius = CornerRadius((corner.x - ring / 2f).coerceAtLeast(0f)),
                        alpha = 1f - at,
                        style = Stroke(ring),
                    )
                }
                if (at > 0f) {
                    scale(0.6f + 0.4f * at) { drawRoundRect(t.paints.switchOn, cornerRadius = corner, alpha = (at * 2f).coerceAtMost(1f)) }
                    written.rewind()
                    if (measure.getSegment(0f, measure.length * ((at - 0.35f) / 0.65f).coerceIn(0f, 1f), written, true)) {
                        drawPath(written, t.colors.onPrimary, style = Stroke(side * CHECK_LINE, cap = StrokeCap.Round, join = StrokeJoin.Round))
                    }
                }
            }
        },
    )
}

/**
 * A choice row (60 dp, `--r-option`): the radio (or the checkbox when
 * [multiple]) at the start, the label in `--type-h3`; selected, the one
 * selected treatment, which comes over the row at rest. No description, no
 * icon.
 */
@Composable
fun OptionRow(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    multiple: Boolean = false,
) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val shape = RoundedCornerShape(t.radii.option)
    val chosen = animateFloatAsState(if (selected) 1f else 0f, tween(if (LocalReducedMotion.current) 0 else Motion.SHORT_MS, easing = Motion.Standard), label = "option")
    val choose = {
        haptics(Touch.Select)
        onClick()
    }
    Box(modifier.fillMaxWidth().clip(shape).choiceFrame(false, shape)) {
        Spacer(Modifier.matchParentSize().graphicsLayer { alpha = chosen.value }.choiceFrame(true, shape))
        Row(
            Modifier
                .fillMaxWidth()
                .then(
                    if (multiple) {
                        Modifier.toggleable(value = selected, role = Role.Checkbox, onValueChange = { choose() })
                    } else {
                        Modifier.selectable(selected = selected, role = Role.RadioButton, onClick = choose)
                    },
                )
                .heightIn(min = 60.dp)
                .padding(horizontal = 18.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (multiple) AppCheckbox(selected) else AppRadio(selected)
            Text(label, style = t.type.h3, color = t.colors.text, modifier = Modifier.weight(1f))
        }
    }
}

/** The label above a slider: what it sets at the start, its value («۲۲ تا ۳۰») at the end. */
@Composable
fun SliderLabel(label: String, value: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.weight(1f))
        Text(value, style = t.type.bodySm, color = t.colors.text2)
    }
}

/**
 * A 4 dp `--slider-track` with `--slider-fill` between [from] and [to]
 * (fractions from the start edge). The fill is its own box, as in the
 * design: a gradient spans the fill, not the whole track.
 */
@Composable
private fun SliderTrack(from: Float, to: Float, brush: Brush, rest: Color) {
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    Canvas(Modifier.fillMaxWidth().height(4.dp)) {
        val r = CornerRadius(size.height / 2)
        drawRoundRect(rest, cornerRadius = r)
        val a = if (rtl) size.width * (1f - to) else size.width * from
        val b = if (rtl) size.width * (1f - from) else size.width * to
        // inset() shrinks the draw size, which is what a brush's shader is made for.
        if (b > a) inset(left = a, top = 0f, right = size.width - b, bottom = 0f) { drawRoundRect(brush, cornerRadius = r) }
    }
}

/**
 * The slider's touch thumb is 48 dp, and Material insets a custom track by
 * half of it on each side. The design's track spans the whole width with a
 * 24 dp thumb whose centre reaches both ends, so the slider is measured one
 * thumb wider and centred: the track meets the content edges, and the thumb
 * hangs half over them, as drawn.
 */
private fun Modifier.trackToTheEdges(thumb: Dp): Modifier = layout { measurable, constraints ->
    val extra = thumb.roundToPx()
    val wide = if (constraints.hasBoundedWidth) {
        constraints.copy(minWidth = constraints.minWidth + extra, maxWidth = constraints.maxWidth + extra)
    } else {
        constraints
    }
    val placeable = measurable.measure(wide)
    val width = (placeable.width - extra).coerceAtLeast(0)
    layout(width, placeable.height) { placeable.place(-extra / 2, 0) }
}

/** The slider's thumb and its touch target. */
private val THUMB = 24.dp
private val THUMB_TARGET = 48.dp

/** A 24 dp `--slider-thumb` with `--slider-thumb-shadow`, in a 48 dp target, a little larger while [held] (0 to 1); [description] names it to TalkBack. */
@Composable
private fun SliderThumb(held: State<Float>, description: String? = null) {
    val t = AppTheme.template
    val named = if (description != null) Modifier.semantics { contentDescription = description } else Modifier
    Box(Modifier.size(THUMB_TARGET).then(named), contentAlignment = Alignment.Center) {
        Box(
            Modifier
                .graphicsLayer {
                    val grown = 1f + 0.2f * held.value
                    scaleX = grown
                    scaleY = grown
                }
                .size(THUMB)
                .outerShadow(CircleShape, t.shadows.sliderThumbShadow)
                .background(t.colors.sliderThumb, CircleShape),
        )
    }
}

/** How far a thumb is in the hand: 0 at rest, 1 while it is pressed or dragged. */
@Composable
private fun MutableInteractionSource.held(): State<Float> {
    val pressed by collectIsPressedAsState()
    val dragged by collectIsDraggedAsState()
    return animateFloatAsState(if (pressed || dragged) 1f else 0f, if (LocalReducedMotion.current) tween(0) else Motion.badgePop(), label = "held")
}

/**
 * The value of a thumb in the hand ([held]), in a bubble over it, where the
 * finger does not cover it; it stays between the slider's ends. Every new
 * value is felt as one tick. TalkBack has the value from the slider itself.
 */
@Composable
private fun Modifier.valueBubble(text: String?, fraction: Float, held: State<Float>): Modifier {
    if (text == null) return this
    val t = AppTheme.template
    val measurer = rememberTextMeasurer()
    val words = remember(text, t, measurer) { measurer.measure(text, t.type.chipStrong, maxLines = 1, softWrap = false) }
    val haptics = rememberHaptics()
    val inHand by remember(held) { derivedStateOf { held.value > 0.5f } }
    LaunchedEffect(text) { if (inHand) haptics(Touch.Select) }
    return drawWithContent {
        drawContent()
        val shown = held.value.coerceIn(0f, 1f)
        if (shown == 0f) return@drawWithContent
        val width = words.size.width + BUBBLE_SIDE.toPx() * 2f
        val height = words.size.height + BUBBLE_PAD.toPx() * 2f
        val thumb = size.width * if (layoutDirection == LayoutDirection.Rtl) 1f - fraction else fraction
        val left = (thumb - width / 2f).coerceIn(minOf(0f, size.width - width), maxOf(0f, size.width - width))
        val top = (size.height - THUMB.toPx()) / 2f - BUBBLE_GAP.toPx() - height
        scale(0.8f + 0.2f * shown, pivot = Offset(thumb, top + height)) {
            inset(left, top, size.width - left - width, size.height - top - height) {
                drawRoundRect(t.paints.primaryFill, cornerRadius = CornerRadius(height / 2f), alpha = shown)
            }
            drawText(words, t.colors.onPrimary, Offset(left + BUBBLE_SIDE.toPx(), top + BUBBLE_PAD.toPx()), alpha = shown)
        }
    }
}

private val BUBBLE_SIDE = 12.dp
private val BUBBLE_PAD = 5.dp
private val BUBBLE_GAP = 10.dp

/**
 * A slider: `--slider-fill` from the start (the right in Persian), a 24 dp
 * thumb, 48 dp to touch. Without [filled] (a value not chosen yet) the
 * track is drawn bare under the thumb. TalkBack reads [label] and
 * [valueText] («فاصله»، «تا ۲۵ کیلومتر») rather than a bare percentage, and
 * a finger on the thumb sees [valueText] over it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppSlider(
    value: Float,
    onValueChange: (Float) -> Unit,
    modifier: Modifier = Modifier,
    valueRange: ClosedFloatingPointRange<Float> = 0f..1f,
    steps: Int = 0,
    enabled: Boolean = true,
    filled: Boolean = true,
    label: String? = null,
    valueText: String? = null,
) {
    val t = AppTheme.template
    val named = if (label != null || valueText != null) {
        Modifier.semantics {
            if (label != null) contentDescription = label
            if (valueText != null) stateDescription = valueText
        }
    } else {
        Modifier
    }
    val interaction = remember { MutableInteractionSource() }
    val held = interaction.held()
    Slider(
        value = value,
        onValueChange = onValueChange,
        enabled = enabled,
        modifier = modifier.then(named).valueBubble(valueText, valueRange.share(value), held).trackToTheEdges(THUMB_TARGET),
        valueRange = valueRange,
        steps = steps,
        interactionSource = interaction,
        thumb = { SliderThumb(held) },
        track = { SliderTrack(0f, if (filled) valueRange.share(it.value) else 0f, t.paints.sliderFill, t.colors.sliderTrack) },
    )
}

/**
 * A range slider (two thumbs), `--slider-fill` between them. With a
 * [label], TalkBack names each thumb by its end: «سن، از ۲۳» and «سن، تا
 * ۳۴» ([startText], [endText]); a finger on a thumb sees its own value over
 * it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppRangeSlider(
    value: ClosedFloatingPointRange<Float>,
    onValueChange: (ClosedFloatingPointRange<Float>) -> Unit,
    modifier: Modifier = Modifier,
    valueRange: ClosedFloatingPointRange<Float> = 0f..1f,
    steps: Int = 0,
    enabled: Boolean = true,
    label: String? = null,
    startText: String? = null,
    endText: String? = null,
) {
    val t = AppTheme.template
    val startName = if (label != null && startText != null) brandString(R.string.a11y_range_from, label, startText) else null
    val endName = if (label != null && endText != null) brandString(R.string.a11y_range_to, label, endText) else null
    val startInteraction = remember { MutableInteractionSource() }
    val endInteraction = remember { MutableInteractionSource() }
    val startHeld = startInteraction.held()
    val endHeld = endInteraction.held()
    RangeSlider(
        value = value,
        onValueChange = onValueChange,
        enabled = enabled,
        modifier = modifier
            .valueBubble(startText, valueRange.share(value.start), startHeld)
            .valueBubble(endText, valueRange.share(value.endInclusive), endHeld)
            .trackToTheEdges(THUMB_TARGET),
        valueRange = valueRange,
        steps = steps,
        startInteractionSource = startInteraction,
        endInteractionSource = endInteraction,
        startThumb = { SliderThumb(startHeld, startName) },
        endThumb = { SliderThumb(endHeld, endName) },
        track = { SliderTrack(valueRange.share(it.activeRangeStart), valueRange.share(it.activeRangeEnd), t.paints.sliderFill, t.colors.sliderTrack) },
    )
}

/** Where [value] lies between the range's ends, 0 to 1. */
private fun ClosedFloatingPointRange<Float>.share(value: Float): Float {
    val span = endInclusive - start
    return if (span == 0f) 0f else ((value - start) / span).coerceIn(0f, 1f)
}

/** A 4 dp progress bar (`--progress-track`, `--progress-fill` from the start) at [fraction], growing or shrinking to it when it changes. */
@Composable
fun ProgressBar(fraction: Float, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val shown by animateFloatAsState(
        fraction.coerceIn(0f, 1f),
        tween(if (LocalReducedMotion.current) 0 else Motion.EMPHASIZED_MS, easing = Motion.EmphasizedDecelerate),
        label = "progress",
    )
    Box(modifier.fillMaxWidth().height(4.dp)) { SliderTrack(0f, shown, t.paints.progressFill, t.colors.progressTrack) }
}
