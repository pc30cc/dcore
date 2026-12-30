package app.core.feature.deck

import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorProducer
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.MeasurePolicy
import androidx.compose.ui.layout.boundsInParent
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.LiquidStyle
import app.core.ui.components.liquidGlass
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.launch
import kotlin.math.max

/** The header's boost: what it says ([label], with the minutes left while one runs), how much of a running one is [left] (0 to 1, null when none runs), and a tap. */
@Stable
class HeaderBoost(val label: String, val left: Float?, val onClick: () -> Unit)

/**
 * Discover's header, the same over the deck and over Explore so nothing
 * moves between the two: «پیشنهادی | کاوش» in the middle and, beside it, two
 * small groups of quiet buttons. At the start the rewind, only while there is a pass to undo
 * ([onRewind]), and the [boost]; at the end the social mode and the
 * filters. [glass]: it lies on a photo ([backdrop]) and all of it is one
 * clear glass.
 */
@Composable
fun DiscoverHeader(
    exploring: Boolean,
    onExploring: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    glass: Boolean = false,
    backdrop: GlassBackdrop? = null,
    onRewind: (() -> Unit)? = null,
    onFilters: (() -> Unit)? = null,
    onSocial: (() -> Unit)? = null,
    boost: HeaderBoost? = null,
) {
    val statusTop = maxOf(WindowInsets.statusBars.asPaddingValues().calculateTopPadding(), DeckLayout.statusBar)
    val narrow = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() } < HeaderLayout.narrow
    val pitch = if (narrow) HeaderLayout.tight else HeaderLayout.pitch
    val look = if (glass) Look(HeaderLayout.glass, backdrop) else null
    HeaderRow(
        modifier
            .padding(top = statusTop + DeckLayout.headerTop, start = HeaderLayout.side, end = HeaderLayout.side)
            .fillMaxWidth()
            .height(DeckLayout.header),
        start = {
            if (onRewind != null || boost != null) {
                Group(look) {
                    // Kept while it leaves: the button goes once the last pass was undone.
                    val last = remember { arrayOfNulls<() -> Unit>(1) }
                    if (onRewind != null) last[0] = onRewind
                    AnimatedVisibility(
                        visible = onRewind != null,
                        enter = expandHorizontally(spring(dampingRatio = 0.8f, stiffness = 500f)) + scaleIn(spring(dampingRatio = 0.6f, stiffness = 500f)) + fadeIn(tween(Motion.INSTANT_MS)),
                        exit = shrinkHorizontally(tween(Motion.MEDIUM_MS, delayMillis = HeaderLayout.LINGER_MS)) + scaleOut(tween(Motion.MEDIUM_MS, delayMillis = HeaderLayout.LINGER_MS)) +
                            fadeOut(tween(Motion.SHORT_MS, delayMillis = HeaderLayout.LINGER_MS)),
                    ) { RewindButton(look, pitch) { last[0]?.invoke() } }
                    if (boost != null) BoostButton(boost, look, pitch)
                }
            }
        },
        middle = { DiscoverSwitch(exploring, onExploring, look) },
        end = {
            if (onSocial != null || onFilters != null) {
                Group(look) {
                    if (onSocial != null) HeaderButton(AppIcons.People, brandString(R.string.social_title), onSocial, look, pitch, Modifier.testTag(SOCIAL_TAG))
                    if (onFilters != null) HeaderButton(AppIcons.Tune, brandString(R.string.deck_filters), onFilters, look, pitch)
                }
            }
        },
    )
}

/** On a photo the header is glass over what lies under it; off one it is plain, and this is null. */
@Stable
private class Look(val style: LiquidStyle, val backdrop: GlassBackdrop?)

/** The three parts on one line: the switch in the middle of the screen while the groups leave it the room, else in the middle of what they leave. */
@Composable
private fun HeaderRow(modifier: Modifier, start: @Composable () -> Unit, middle: @Composable () -> Unit, end: @Composable () -> Unit) {
    Layout(
        contents = listOf(start, middle, end),
        modifier = modifier,
    ) { (starts, middles, ends), constraints ->
        val free = Constraints(maxWidth = constraints.maxWidth, maxHeight = constraints.maxHeight)
        val a = starts.map { it.measure(free) }
        val b = ends.map { it.measure(free) }
        val gap = HeaderLayout.apart.roundToPx()
        val left = a.sumOf { it.width }.let { if (it > 0) it + gap else 0 }
        val right = b.sumOf { it.width }.let { if (it > 0) it + gap else 0 }
        val switch = middles.map { it.measure(free.copy(maxWidth = (constraints.maxWidth - left - right).coerceAtLeast(0))) }
        val wide = switch.maxOfOrNull { it.width } ?: 0
        val height = constraints.maxHeight
        layout(constraints.maxWidth, height) {
            a.forEach { it.placeRelative(0, (height - it.height) / 2) }
            val middle = (constraints.maxWidth - wide) / 2
            val at = middle.coerceIn(left, max(left, constraints.maxWidth - right - wide))
            switch.forEach { it.placeRelative(at, (height - it.height) / 2) }
            b.forEach { it.placeRelative(constraints.maxWidth - it.width, (height - it.height) / 2) }
        }
    }
}

/** One to two buttons on one piece of glass (nothing under them off a photo). */
@Composable
private fun Group(look: Look?, content: @Composable RowScope.() -> Unit) {
    Box(contentAlignment = Alignment.Center) {
        if (look != null) Box(Modifier.matchParentSize().padding(vertical = HeaderLayout.inset).liquidGlass(CircleShape, look.style, look.backdrop))
        Row(verticalAlignment = Alignment.CenterVertically, content = content)
    }
}

@Composable
private fun HeaderButton(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    look: Look?,
    pitch: Dp,
    modifier: Modifier = Modifier,
    side: Dp = HeaderLayout.icon,
    turn: () -> Float = { 0f },
    under: DrawScope.() -> Unit = {},
) {
    val c = AppTheme.template.colors
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val press by pressScale(pressed, HeaderLayout.PRESSED)
    Box(
        modifier
            .width(pitch)
            .height(DeckLayout.header)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label }
            .drawBehind(under),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = if (look != null) c.onPhoto else c.text,
            modifier = Modifier.size(side).graphicsLayer {
                scaleX = press
                scaleY = press
                rotationZ = turn()
            },
        )
    }
}

/** The arrow turns in as it appears, and once around backwards when it is used. */
@Composable
private fun RewindButton(look: Look?, pitch: Dp, onClick: () -> Unit) {
    val scope = rememberCoroutineScope()
    val reduced = LocalReducedMotion.current
    val turn = remember { Animatable(if (reduced) 0f else HeaderLayout.TURNS_IN) }
    LaunchedEffect(Unit) { turn.animateTo(0f, spring(dampingRatio = 0.6f, stiffness = 500f)) }
    HeaderButton(
        AppIcons.Rewind,
        brandString(R.string.ui_rewind),
        onClick = {
            if (!reduced) {
                scope.launch {
                    turn.snapTo(0f)
                    turn.animateTo(-360f, tween(Motion.EMPHASIZED_MS, easing = Motion.Standard))
                    turn.snapTo(0f)
                }
            }
            onClick()
        },
        look = look,
        pitch = pitch,
        side = HeaderLayout.rewind,
        turn = { turn.value },
    )
}

/** The bolt; while a boost runs a thin ring around it empties by the minute, and a wave of light left it when it started. */
@Composable
private fun BoostButton(boost: HeaderBoost, look: Look?, pitch: Dp) {
    val c = AppTheme.template.colors
    val reduced = LocalReducedMotion.current
    val left by animateFloatAsState(boost.left ?: 0f, if (reduced) tween(0) else tween(Motion.EMPHASIZED_MS, easing = Motion.Standard), label = "boost left")
    val wave = remember { Animatable(1f) }
    val ran = remember { booleanArrayOf(boost.left != null) }
    LaunchedEffect(boost.left != null) {
        val started = boost.left != null && !ran[0]
        ran[0] = boost.left != null
        if (started && !reduced) {
            wave.snapTo(0f)
            wave.animateTo(1f, tween(HeaderLayout.WAVE_MS, easing = LinearEasing))
        }
    }
    val track = if (look != null) Color.White.copy(alpha = 0.26f) else c.line
    val run = if (look != null) HeaderLayout.boostOnPhoto else c.iconGrad1
    HeaderButton(
        AppIcons.Bolt,
        boost.label,
        boost.onClick,
        look = look,
        pitch = pitch,
        side = if (boost.left != null) HeaderLayout.boltInRing else HeaderLayout.icon,
        under = {
            val across = HeaderLayout.ring.toPx()
            if (left > 0f) {
                val line = Stroke(HeaderLayout.ringLine.toPx(), cap = StrokeCap.Round)
                val at = Offset(center.x - across / 2f, center.y - across / 2f)
                drawCircle(track, across / 2f, style = line)
                drawArc(run, -90f, -360f * left, useCenter = false, topLeft = at, size = Size(across, across), style = line)
            }
            if (wave.value < 1f) {
                val out = Motion.EmphasizedDecelerate.transform(wave.value)
                drawCircle(run, across / 2f * lerp(1f, HeaderLayout.WAVE_TO, out), alpha = (1f - wave.value) * 0.8f, style = Stroke(HeaderLayout.ringLine.toPx() * 1.5f))
            }
        },
    )
}

/**
 * Where the switch's thumb was when a word was tapped: the deck and Explore
 * are two pages with a header each, and the thumb slides from one into the
 * other.
 */
internal class SwitchMemory {
    private var from = 0f
    private var at = 0L

    fun leaves(place: Float) {
        from = place
        at = SystemClock.uptimeMillis()
    }

    /** Where to start for [place]: from where it just left, else there already. */
    fun start(place: Float): Float = if (SystemClock.uptimeMillis() - at < HeaderLayout.JUST_MS) from else place
}

private val LocalSwitchMemory = staticCompositionLocalOf { SwitchMemory() }

/** «پیشنهادی | کاوش»: the deck or Explore's lists, one capsule with one thumb that slides. Its words grow with the reader's text size only as far as the header has room. */
@Composable
private fun DiscoverSwitch(exploring: Boolean, onExploring: (Boolean) -> Unit, look: Look?) {
    val c = AppTheme.template.colors
    val haptics = rememberHaptics()
    val density = LocalDensity.current
    val memory = LocalSwitchMemory.current
    val reduced = LocalReducedMotion.current
    val place = if (exploring) 1f else 0f
    val slide = remember { Animatable(memory.start(place)) }
    LaunchedEffect(place) { if (reduced) slide.snapTo(place) else slide.animateTo(place, Motion.tabDrop()) }
    val words = remember { mutableStateListOf(Rect.Zero, Rect.Zero) }
    val thumb = if (look != null) HeaderLayout.thumbOnPhoto else c.segThumb
    val on = if (look != null) HeaderLayout.inkOnThumb else c.onSegThumb
    val off = if (look != null) c.onPhoto else c.text2
    fun choose(explore: Boolean) {
        if (explore == exploring) return
        haptics(Touch.Select)
        memory.leaves(slide.value)
        onExploring(explore)
    }
    Box(contentAlignment = Alignment.Center) {
        val ground = Modifier.matchParentSize().padding(vertical = HeaderLayout.inset)
        if (look != null) Box(ground.liquidGlass(CircleShape, look.style, look.backdrop)) else Box(ground.background(c.surface2, CircleShape))
        CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale.coerceAtMost(MAX_TEXT))) {
            Layout(
                modifier = Modifier
                    .height(DeckLayout.header)
                    .drawBehind {
                        val (first, second) = words
                        if (second == Rect.Zero) return@drawBehind
                        val at = slide.value
                        val edge = HeaderLayout.thumbEdge.toPx()
                        val top = HeaderLayout.inset.toPx() + edge
                        val left = lerp(first.left, second.left, at) + edge
                        val right = lerp(first.right, second.right, at) - edge
                        val tall = size.height - 2 * top
                        drawRoundRect(thumb, Offset(left, top), Size(right - left, tall), CornerRadius(tall / 2f))
                    }
                    .selectableGroup(),
                content = {
                    SwitchWord(brandString(R.string.discover_for_you), !exploring, Modifier.onPlaced { words[0] = it.boundsInParent() }, { lerp(on, off, slide.value.coerceIn(0f, 1f)) }) { choose(false) }
                    SwitchWord(brandString(R.string.tab_explore), exploring, Modifier.onPlaced { words[1] = it.boundsInParent() }, { lerp(off, on, slide.value.coerceIn(0f, 1f)) }) { choose(true) }
                },
                measurePolicy = sideBySide,
            )
        }
    }
}

/** One word of the switch: its touch is the header's full height. */
@Composable
private fun SwitchWord(label: String, on: Boolean, modifier: Modifier, color: ColorProducer, onClick: () -> Unit) {
    Box(
        modifier
            .fillMaxHeight()
            .selectable(selected = on, interactionSource = null, indication = null, role = Role.Tab, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            label,
            style = AppTheme.template.type.chipStrong,
            color = color,
            maxLines = 1,
            modifier = Modifier.whole(),
        )
    }
}

/** The switch's words next to each other: with too little room for both, each gives up its share. */
private val sideBySide = MeasurePolicy { words, constraints ->
    val height = constraints.maxHeight
    val wants = words.map { it.maxIntrinsicWidth(height) }
    val share = (constraints.maxWidth.toFloat() / max(1, wants.sum())).coerceAtMost(1f)
    val placed = words.mapIndexed { i, word -> word.measure(Constraints.fixed((wants[i] * share).toInt(), height)) }
    layout(placed.sumOf { it.width }, height) {
        var x = 0
        placed.forEach {
            it.placeRelative(x, 0)
            x += it.width
        }
    }
}

/** A word is never cut: where it has little room the air beside it goes first, then it is drawn a little smaller. */
private fun Modifier.whole(): Modifier = layout { text, constraints ->
    val word = text.measure(Constraints())
    val width = constraints.constrainWidth(word.width + 2 * HeaderLayout.word.roundToPx())
    val fit = ((width - 2 * HeaderLayout.wordTight.toPx()) / max(1, word.width)).coerceIn(0f, 1f)
    layout(width, word.height) {
        word.placeWithLayer((width - word.width) / 2, 0) {
            scaleX = fit
            scaleY = fit
        }
    }
}

private const val MAX_TEXT = 1.15f

private object HeaderLayout {
    /** Under this width the buttons stand closer. */
    val narrow = 360.dp

    /** One button's width: its touch is that by the header's 48 dp. */
    val pitch = 48.dp
    val tight = 42.dp
    val side = 14.dp

    /** The least room between the switch and a group. */
    val apart = 6.dp

    /** The glass inside the header's 48 dp. */
    val inset = 4.dp
    val icon = 22.dp
    val rewind = 20.dp
    const val PRESSED = 0.88f

    /** How the rewind comes and goes: it stays for one turn of its arrow. */
    const val TURNS_IN = 90f
    const val LINGER_MS = 260

    /** The ring of a running boost, and the wave when it starts. */
    val ring = 31.dp
    val ringLine = 2.dp
    val boltInRing = 17.dp
    val boostOnPhoto = Color(0xFFFFD166)
    const val WAVE_MS = 600
    const val WAVE_TO = 2.4f

    /** The room beside a word, and the thumb's distance from the glass's edge. */
    val word = 15.dp
    val wordTight = 8.dp
    val thumbEdge = 3.dp
    val thumbOnPhoto = Color.White.copy(alpha = 0.92f)
    val inkOnThumb = Color(0xFF17131F)

    /** The other page's header takes the thumb over within this time of the tap. */
    const val JUST_MS = 600L

    /** Smoked just enough for the switch's quiet word: small white type over the brightest sky. */
    val glass = LiquidStyle(
        fill = Color(0x66100E16),
        solid = Color(0x7A100E16),
        blur = 10.dp,
        bend = 10.dp,
        strength = 18.dp,
        rim = Color.White.copy(alpha = 0.6f),
    )
}
