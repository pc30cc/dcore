package app.core.feature.call

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.isolate
import app.core.feature.chat.ChatIcons
import app.core.i18n.brandString
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.LiquidStyle
import app.core.ui.components.evenLines
import app.core.ui.components.liquidGlass
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Haptics
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** Which sheet lies over the call. */
internal enum class CallSheet { Routes, Menu, Reply }

/**
 * A sheet over the call, of the same glass as its buttons and a pane named
 * [paneTitle]. It is drawn in the call's own page, not in a window of its
 * own, so it is over the lock screen exactly while the call is. The dark
 * around it closes it, and so does a pull down ([SheetPull]).
 */
@Composable
private fun GlassSheet(
    open: Boolean,
    tag: String,
    paneTitle: String,
    backdrop: GlassBackdrop?,
    onDismiss: () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    val t = AppTheme.template
    val reduced = LocalReducedMotion.current
    val quick = if (reduced) Motion.REDUCED_MS else Motion.MEDIUM_MS
    AnimatedVisibility(open, enter = fadeIn(tween(quick)), exit = fadeOut(tween(Motion.SHORT_MS))) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
            Box(Modifier.fillMaxSize().background(t.colors.scrim).clickable(onClick = onDismiss, onClickLabel = brandString(R.string.action_close)))
            val pull = rememberSheetPull(onDismiss)
            Column(
                Modifier
                    .rises(this@AnimatedVisibility, reduced)
                    .offset { IntOffset(0, pull.down.roundToInt()) }
                    .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets(bottom = SheetLook.side)).union(WindowInsets.statusBars))
                    .padding(horizontal = SheetLook.side)
                    .widthIn(max = SheetLook.max)
                    .fillMaxWidth()
                    .liquidGlass(RoundedCornerShape(SheetLook.corner), SheetLook.glass, backdrop)
                    // The sheet takes its own taps: only the dark around it closes it.
                    .pointerInput(Unit) {}
                    .semantics { this.paneTitle = paneTitle }
                    .testTag(tag)
                    .nestedScroll(pull)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = SheetLook.inside)
                    .padding(top = SheetLook.top, bottom = SheetLook.bottom),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(Modifier.size(SheetLook.grabberW, SheetLook.grabberH).background(Color.White.copy(alpha = 0.4f), CircleShape))
                content()
            }
        }
    }
}

/** The sheet itself comes up from a little below its place; with less motion it only fades in with the dark. */
private fun Modifier.rises(sheet: AnimatedVisibilityScope, reduced: Boolean): Modifier =
    if (reduced) {
        this
    } else {
        with(sheet) {
            animateEnterExit(
                enter = slideInVertically(spring(dampingRatio = 0.82f, stiffness = 420f)) { it / 3 },
                exit = slideOutVertically(tween(Motion.SHORT_MS)) { it / 4 },
            )
        }
    }

/**
 * A sheet that goes down with the finger, by what its own scrolling leaves
 * over. Let go far or fast enough it closes, with one touch at the moment it
 * would; else it springs back to its place.
 */
@Stable
private class SheetPull(private val scope: CoroutineScope, private val enough: Float, private val thrown: Float, private val haptics: Haptics, private val close: () -> Unit) : NestedScrollConnection {
    /** How far it is from its place, in pixels. */
    var down by mutableFloatStateOf(0f)
        private set
    private var home: Job? = null

    // Pushed back up, the sheet comes first; only then does what is in it scroll.
    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset = if (available.y < 0f && down > 0f) follow(available.y) else Offset.Zero

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset =
        if (available.y > 0f && source == NestedScrollSource.UserInput) follow(available.y) else Offset.Zero

    override suspend fun onPreFling(available: Velocity): Velocity {
        if (down == 0f) return Velocity.Zero
        if (down > enough || available.y > thrown) close() else home = scope.launch { animate(down, 0f, animationSpec = Motion.snapBack()) { at, _ -> down = at } }
        return available
    }

    private fun follow(finger: Float): Offset {
        home?.cancel()
        // It may be a hair above its place, on the last of its spring.
        val before = down.coerceAtLeast(0f)
        down = (before + finger).coerceAtLeast(0f)
        if (before < enough && down >= enough) haptics(Touch.Threshold)
        return Offset(0f, down - before)
    }
}

@Composable
private fun rememberSheetPull(onDismiss: () -> Unit): SheetPull {
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    val density = LocalDensity.current
    val close by rememberUpdatedState(onDismiss)
    return remember(scope, haptics, density) { with(density) { SheetPull(scope, SheetLook.pulled.toPx(), SheetLook.thrown.toPx(), haptics) { close() } } }
}

@Composable
private fun SheetTitle(text: String) {
    val t = AppTheme.template
    Text(
        text,
        style = t.type.h3,
        color = t.colors.onPhoto,
        modifier = Modifier.fillMaxWidth().padding(top = Space.md, bottom = Space.sm, start = Space.sm, end = Space.sm).semantics { heading() },
    )
}

/** One line of a sheet: an icon on a clear disc, and what it does. */
@Composable
private fun SheetRow(icon: ImageVector, text: String, modifier: Modifier = Modifier, end: @Composable () -> Unit = {}) {
    val t = AppTheme.template
    Row(
        modifier.fillMaxWidth().heightIn(min = SheetLook.row).padding(horizontal = Space.sm, vertical = Space.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(SheetLook.gap),
    ) {
        Box(Modifier.size(SheetLook.disc).background(Color.White.copy(alpha = ControlLayout.QUIET), CircleShape), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = t.colors.onPhoto, modifier = Modifier.size(SheetLook.icon))
        }
        Text(text, style = t.type.bodyStrong, color = t.colors.onPhoto, modifier = Modifier.weight(1f))
        end()
    }
}

/**
 * «بیشتر» on a call: report, block and, once the call is on, the safety page.
 * Focus moves to its first line as it opens, off the call's buttons beneath.
 */
@Composable
internal fun CallMenuSheet(open: Boolean, name: String, backdrop: GlassBackdrop?, onReport: () -> Unit, onBlock: () -> Unit, onSafety: (() -> Unit)?, onDismiss: () -> Unit) {
    GlassSheet(open, CallTags.MENU_SHEET, brandString(R.string.profile_view_more), backdrop, onDismiss) {
        SheetRow(ChatIcons.Flag, brandString(R.string.profile_report, isolate(name)), Modifier.padding(top = Space.sm).takesFocus().sheetButton(CallTags.MENU_REPORT, onReport))
        SheetRow(ChatIcons.Block, brandString(R.string.profile_block), Modifier.sheetButton(CallTags.MENU_BLOCK, onBlock))
        if (onSafety != null) SheetRow(AppIcons.Shield, brandString(R.string.safety_title), Modifier.sheetButton(CallTags.MENU_SAFETY, onSafety))
    }
}

/** Where the sound goes, when a headset makes it more than loudspeaker or not. */
@Composable
internal fun AudioRouteSheet(open: Boolean, routes: AudioRoutes, backdrop: GlassBackdrop?, onSelect: (AudioRoute) -> Unit, onDismiss: () -> Unit) {
    val title = brandString(R.string.call_route_title)
    val haptics = rememberHaptics()
    GlassSheet(open, CallTags.ROUTES, title, backdrop, onDismiss) {
        SheetTitle(title)
        routes.available.forEach { route ->
            val selected = route == routes.selected
            val select = {
                if (!selected) haptics(Touch.Select)
                onSelect(route)
            }
            SheetRow(routeIcon(route), routeName(route), Modifier.clip(RoundedCornerShape(SheetLook.rowCorner)).selectable(selected = selected, role = Role.RadioButton, onClick = select)) {
                if (selected) Icon(AppIcons.CheckBold, contentDescription = brandString(R.string.call_route_selected), tint = AppTheme.template.colors.onPhoto)
            }
        }
    }
}

/**
 * «با یه پیام جواب بده»: [answers] as they will be sent, one tap each, and
 * one's own words in the chat ([onOwn]).
 */
@Composable
internal fun ReplySheet(open: Boolean, answers: List<String>, backdrop: GlassBackdrop?, onReply: (String) -> Unit, onOwn: () -> Unit, onDismiss: () -> Unit) {
    val t = AppTheme.template
    val title = brandString(R.string.call_action_reply)
    val shape = RoundedCornerShape(SheetLook.rowCorner)
    val haptics = rememberHaptics()
    GlassSheet(open, CallTags.REPLY_SHEET, title, backdrop, onDismiss) {
        SheetTitle(title)
        Column(verticalArrangement = Arrangement.spacedBy(Space.sm)) {
            answers.forEachIndexed { i, answer ->
                Text(
                    answer,
                    style = t.type.bodyStrong.evenLines(),
                    color = t.colors.onPhoto,
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(if (i == 0) Modifier.takesFocus() else Modifier)
                        .background(Color.White.copy(alpha = ControlLayout.QUIET), shape)
                        .sheetButton(CallTags.REPLY_ANSWER) {
                            haptics(Touch.Success)
                            onReply(answer)
                        }
                        .heightIn(min = SheetLook.answer)
                        .padding(horizontal = Space.lg, vertical = Space.md),
                )
            }
        }
        SheetRow(AppIcons.Pencil, brandString(R.string.call_reply_own), Modifier.padding(top = Space.sm).sheetButton(CallTags.REPLY_OWN, onOwn))
    }
}

/** A line of a sheet that does something, clipped to its own round corners. */
@Composable
private fun Modifier.sheetButton(tag: String, onClick: () -> Unit): Modifier {
    val touches = remember { MutableInteractionSource() }
    return clip(RoundedCornerShape(SheetLook.rowCorner))
        .indication(seenTouches(touches), ripple(color = Color.White))
        .clickable(interactionSource = touches, indication = null, role = Role.Button, onClick = onClick)
        .testTag(tag)
}

/** What of [touches] is shown: a press, and the focus only of somebody who moves it with keys, not the one a sheet gives its first line for TalkBack. */
@Composable
private fun seenTouches(touches: InteractionSource): InteractionSource {
    val input = LocalInputModeManager.current
    return remember(touches, input) {
        object : InteractionSource {
            override val interactions = touches.interactions.filter { it is PressInteraction || input.inputMode == InputMode.Keyboard }
        }
    }
}

/** This line has the focus once the sheet is laid out, so the accessibility service has seen the line it is told about. */
@Composable
private fun Modifier.takesFocus(): Modifier {
    val first = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        withFrameNanos { }
        withFrameNanos { }
        runCatching { first.requestFocus() }
    }
    return focusRequester(first).focusProperties { canFocus = true }
}

@Composable
private fun routeName(route: AudioRoute): String = when (route) {
    AudioRoute.Earpiece -> brandString(R.string.call_route_earpiece)
    AudioRoute.Speaker -> brandString(R.string.call_route_speaker)
    AudioRoute.Wired -> brandString(R.string.call_route_wired)
    is AudioRoute.Bluetooth -> route.name.ifBlank { "Bluetooth" }
}

/** The call's sheets' numbers. */
private object SheetLook {
    val side = 12.dp
    val inside = 12.dp
    val max = 480.dp
    val corner = 32.dp
    val top = 10.dp
    val bottom = 14.dp
    val grabberW = 36.dp
    val grabberH = 4.dp
    val row = 56.dp
    val rowCorner = 20.dp
    val answer = 48.dp
    val disc = 40.dp
    val icon = 20.dp
    val gap = 14.dp

    /** Let go this far down, or this fast in a second, it closes. */
    val pulled = 72.dp
    val thrown = 480.dp

    /** The letter's glass, a little deeper: a call's words are short and must be read at a glance. */
    val glass = LiquidStyle(
        fill = Brush.verticalGradient(0f to Color(0x5C5B4F85), 0.34f to Color(0x6B2C2247), 1f to Color(0x731C1431)),
        solid = SolidColor(Color(0xF21F1830)),
        blur = 20.dp,
        bend = 18.dp,
        strength = 34.dp,
        rim = Color.White.copy(alpha = 0.6f),
        saturation = 1.6f,
        shadow = listOf(ShadowLayer(0.dp, 18.dp, 44.dp, (-14).dp, Color(0x8C08040F))),
    )
}
