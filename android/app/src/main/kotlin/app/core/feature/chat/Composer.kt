package app.core.feature.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.call.callDuration
import app.core.feature.call.rememberLanguage
import app.core.feature.card.rememberNumbers
import app.core.i18n.brandString
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.LiquidStyle
import app.core.ui.components.lineTall
import app.core.ui.components.liquidGlass
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.insetShadow
import app.core.ui.theme.outerShadow
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** What the microphone can do here. */
internal class VoiceTouch(
    /** The plan does not give voice messages: a tap opens the plans. */
    val locked: Boolean,
    /** Whether a recording can start this moment: the plan gives it and the phone allowed the microphone. */
    val ready: () -> Boolean,
    /** Asks for what is missing: the permission (the recording starts by itself once it is given), or the plan. */
    val ask: () -> Unit,
    /** Starts recording; false when it could not. */
    val start: () -> Boolean,
    val send: () -> Unit,
    val cancel: () -> Unit,
)

/** The glass of what floats at the foot of a thread: the composer, and what stands in its place. */
internal fun footGlass(t: AppTemplate): LiquidStyle = LiquidStyle(
    fill = t.colors.tabbarFill.copy(alpha = 0.84f),
    solid = t.colors.tabbarFill,
    blur = t.sizes.tabbarBlur,
    bend = 16.dp,
    strength = 22.dp,
    rim = if (t.dark) Color.White.copy(alpha = 0.16f) else Color.White,
    saturation = 1.15f,
    shadow = t.shadows.tabbarShadow,
    ground = t.colors.bg,
)

/** The room under what floats at the foot: a little over the keyboard, and as the design has it over the screen's edge. */
@Composable
internal fun footGap(): Dp {
    val density = LocalDensity.current
    val navigation = with(density) { WindowInsets.navigationBars.getBottom(density).toDp() }
    val keyboard = WindowInsets.ime.getBottom(density) > 0
    return if (keyboard) FootLayout.least else maxOf(FootLayout.least, FootLayout.edge - navigation)
}

/**
 * The composer: one capsule of glass. «+» at its start opens what else can
 * be sent ([open]: it is), the words have the room between, and at the end
 * the microphone turns into the violet send as soon as there is something
 * to send.
 *
 * The microphone held records until the finger leaves it and sends; slid
 * toward the start the recording is thrown away, slid up it goes on with
 * the finger off. A short tap is the hands-free way from the start. The end
 * button is one element through all of it, so a hold is never cut short by
 * what is drawn around it.
 */
@Composable
internal fun Composer(
    draft: TextFieldValue,
    max: Int,
    onDraft: (TextFieldValue) -> Unit,
    onSend: () -> Unit,
    glass: GlassBackdrop?,
    recording: RecordingState? = null,
    voice: VoiceTouch? = null,
    onMore: (() -> Unit)? = null,
    open: Boolean = false,
    focus: FocusRequester = remember { FocusRequester() },
) {
    val t = AppTheme.template
    val tall = capsuleTall()
    val shape = RoundedCornerShape(tall / 2)
    val style = remember(t) { footGlass(t) }
    val hold = remember { Hold() }
    val held = hold.down && recording != null
    Column(Modifier.fillMaxWidth().padding(start = FootLayout.side, end = FootLayout.side, top = FootLayout.top, bottom = footGap())) {
        Counter(draft.text.length, max, Modifier.align(Alignment.End))
        Box(contentAlignment = Alignment.BottomEnd) {
            // The glass is cut to its shape; the held button outgrows it, so it is drawn over and not in it.
            Box(Modifier.matchParentSize().liquidGlass(shape, style, glass))
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                if (recording == null) {
                    if (onMore != null) MoreButton(open, tall, onMore)
                    Field(draft, max, onDraft, focus, tall, alone = onMore == null)
                } else {
                    RecordingLine(recording, held, hold, tall, onCancel = { voice?.cancel?.invoke() })
                }
                EndButton(draft.text, recording, voice, hold, tall, onSend)
            }
            // Over the button, and no part of the capsule's height.
            if (held) Box(Modifier.matchParentSize().wrapContentSize(Alignment.BottomEnd, unbounded = true)) { LockHint(hold, tall) }
        }
    }
}

/** One line of the capsule: 52 dp, and more where the letters are large. What stands beside the words is in its middle, and a recording takes no less than the words did. */
@Composable
private fun capsuleTall(): Dp {
    val words = AppTheme.template.type.bodyLg
    return with(LocalDensity.current) { maxOf(ComposerLayout.tall, lineTall(words) + ComposerLayout.fieldTop * 2) }
}

/** How much of the longest message is written, once it is close to it. */
@Composable
private fun Counter(length: Int, max: Int, modifier: Modifier) {
    if (length < max - COUNTER_AT) return
    val t = AppTheme.template
    val number = rememberNumbers()
    Text(
        brandString(R.string.chat_counter, number(length), number(max)),
        style = t.type.caption,
        color = if (length >= max) t.colors.error else t.colors.text2,
        modifier = modifier.padding(end = ComposerLayout.counterEnd, bottom = Space.xs),
    )
}

/** «+», turned into «×» while its card is open. */
@Composable
private fun MoreButton(open: Boolean, tall: Dp, onClick: () -> Unit) {
    val t = AppTheme.template
    val label = brandString(R.string.chat_attach)
    val turn = animateFloatAsState(if (open) 45f else 0f, if (LocalReducedMotion.current) tween(0) else Motion.snapBack(), label = "more")
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    val press = pressScale(pressed, ComposerLayout.PRESSED)
    Box(
        Modifier
            .size(ComposerLayout.end, tall)
            .clickable(touch, indication = null, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label }
            .testTag(MORE_TAG),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .graphicsLayer {
                    scaleX = press.value
                    scaleY = press.value
                }
                .size(ComposerLayout.disc)
                .background(t.colors.primaryTint, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(AppIcons.Plus, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(ComposerLayout.icon).graphicsLayer { rotationZ = turn.value })
        }
    }
}

/** The words, growing to five lines. [alone]: nothing stands before them. */
@Composable
private fun RowScope.Field(draft: TextFieldValue, max: Int, onDraft: (TextFieldValue) -> Unit, focus: FocusRequester, tall: Dp, alone: Boolean) {
    val t = AppTheme.template
    val hint = brandString(R.string.chat_composer_hint)
    BasicTextField(
        value = draft,
        onValueChange = { next -> onDraft(if (next.text.length <= max) next else TextFieldValue(next.text.take(max), TextRange(max))) },
        // The draft follows the direction of what is typed, not the app's.
        textStyle = t.type.bodyLg.copy(color = t.colors.text, textDirection = TextDirection.Content),
        cursorBrush = SolidColor(t.colors.caret),
        maxLines = COMPOSER_LINES,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        modifier = Modifier
            .weight(1f)
            .heightIn(min = tall)
            .focusRequester(focus)
            .semantics { contentDescription = hint },
        decorationBox = { field ->
            Box(
                Modifier.padding(start = if (alone) ComposerLayout.fieldAlone else ComposerLayout.field, end = ComposerLayout.field, top = ComposerLayout.fieldTop, bottom = ComposerLayout.fieldTop),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (draft.text.isEmpty()) Text(hint, style = t.type.bodyLg, color = t.colors.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                // The whole line is the field's: a short word of the other direction begins at its own side.
                Box(Modifier.fillMaxWidth(), propagateMinConstraints = true) { field() }
            }
        },
    )
}

// MARK: - Recording

/** The finger on the microphone while it records, and how far it went. */
@Stable
private class Hold {
    /** It holds the recording: letting go sends it. */
    var down by mutableStateOf(false)

    /** Its way toward the start of the line and up, in px; they go back by themselves once it is off. */
    val toward = Animatable(0f)
    val up = Animatable(0f)

    fun moved(scope: CoroutineScope, x: Float, y: Float) {
        scope.launch { toward.snapTo(x) }
        scope.launch { up.snapTo(y) }
    }

    fun off(scope: CoroutineScope) {
        down = false
        scope.launch { toward.animateTo(0f, Motion.snapBack()) }
        scope.launch { up.animateTo(0f, Motion.snapBack()) }
    }
}

/** The levels heard so far, the newest [LIVE_LEVELS] of them. */
@Stable
private class LiveLevels {
    private val ring = FloatArray(LIVE_LEVELS)
    private var count by mutableIntStateOf(0)

    fun push(level: Float) {
        ring[count % LIVE_LEVELS] = level
        count++
    }

    /** The level [back] steps before the newest; null before the recording began. */
    fun at(back: Int): Float? = if (back < minOf(count, LIVE_LEVELS)) ring[(count - 1 - back) % LIVE_LEVELS] else null
}

/** In the words' place while it records: how long it has run and the voice as it is heard; and either the way to throw it away, or where to slide for that. */
@Composable
private fun RowScope.RecordingLine(recording: RecordingState, held: Boolean, hold: Hold, tall: Dp, onCancel: () -> Unit) {
    val t = AppTheme.template
    val elapsed = callDuration(recording.elapsedMs / 1000, rememberLanguage())
    val label = brandString(R.string.chat_voice_recording, elapsed)
    val live = remember { LiveLevels() }
    // Each report of the microphone is one bar, and the bars glide by one until the next report.
    val glide = remember { Animatable(0f) }
    val reduced = LocalReducedMotion.current
    LaunchedEffect(recording.elapsedMs) {
        live.push(recording.level)
        if (!reduced) {
            glide.snapTo(1f)
            glide.animateTo(0f, tween(LIVE_STEP_MS, easing = LinearEasing))
        }
    }
    Box(Modifier.size(ComposerLayout.end, tall), contentAlignment = Alignment.Center) {
        if (held) RecordingDot(recording.level) else ThrowAway(tall, onCancel)
    }
    Row(
        Modifier
            .weight(1f)
            .heightIn(min = tall)
            // The held button outgrows its own place.
            .padding(end = if (held) ComposerLayout.heldRoom else 0.dp)
            .semantics(mergeDescendants = true) { contentDescription = label },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(ComposerLayout.gap),
    ) {
        Text(elapsed, style = t.type.bodyStrong, color = t.colors.text, maxLines = 1, softWrap = false, modifier = Modifier.widthIn(min = ComposerLayout.clock))
        LiveWave(live, glide.asState(), pushed = { hold.toward.value }, Modifier.weight(1f).height(ComposerLayout.wave))
        if (held) SlideHint(hold)
    }
}

@Composable
private fun ThrowAway(tall: Dp, onClick: () -> Unit) {
    val t = AppTheme.template
    val label = brandString(R.string.chat_voice_cancel)
    Box(
        Modifier
            .size(ComposerLayout.end, tall)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label }
            .testTag(RECORDING_CANCEL_TAG),
        contentAlignment = Alignment.Center,
    ) { Icon(AppIcons.Trash, contentDescription = null, tint = t.colors.error, modifier = Modifier.size(ComposerLayout.icon)) }
}

/** The dot that says "recording", growing with the voice: the person sees that the microphone hears them. */
@Composable
private fun RecordingDot(level: Float) {
    val t = AppTheme.template
    val loud = animateFloatAsState(level, tween(LIVE_STEP_MS, easing = LinearEasing), label = "dot")
    Box(
        Modifier
            .size(ComposerLayout.dot)
            .graphicsLayer {
                val s = 0.7f + 0.3f * loud.value
                scaleX = s
                scaleY = s
            }
            .background(t.colors.error, CircleShape),
    )
}

/** The voice as it comes in: bars that enter beside the button and move away from it, [pushed] on by the finger that slides. */
@Composable
private fun LiveWave(live: LiveLevels, glide: State<Float>, pushed: () -> Float, modifier: Modifier) {
    val t = AppTheme.template
    val ink = t.colors.primary
    val quiet = t.colors.text3.copy(alpha = 0.45f)
    Canvas(modifier) {
        val bar = ComposerLayout.bar.toPx()
        val step = bar + ComposerLayout.barGap.toPx()
        val rtl = layoutDirection == LayoutDirection.Rtl
        val round = CornerRadius(bar / 2)
        var i = 0
        while (true) {
            val x = (i - glide.value) * step + pushed()
            if (x + bar > size.width) break
            val level = live.at(i)
            val tall = (size.height * (level ?: 0f)).coerceAtLeast(bar)
            if (x >= -bar) {
                // The end of the line is the left in Persian.
                val left = if (rtl) x else size.width - bar - x
                drawRoundRect(if (level == null) quiet else ink, Offset(left, (size.height - tall) / 2), Size(bar, tall), round)
            }
            i++
        }
    }
}

/** «‹ برای لغو بکش»: the finger pushes it along, and it fades on the way. */
@Composable
private fun SlideHint(hold: Hold) {
    val t = AppTheme.template
    val reduced = LocalReducedMotion.current
    val nudge = if (reduced) null else rememberInfiniteTransition(label = "slide").animateFloat(0f, 1f, infiniteRepeatable(tween(700, easing = Motion.Standard), RepeatMode.Reverse), label = "nudge")
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    Row(
        Modifier.clearAndSetSemantics { }.graphicsLayer {
            val way = ComposerLayout.cancelAt.toPx()
            alpha = 1f - (hold.toward.value / way).coerceIn(0f, 1f)
            translationX = (if (rtl) 1f else -1f) * hold.toward.value
        },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            AppIcons.ChevronEnd,
            contentDescription = null,
            tint = t.colors.text3,
            modifier = Modifier.size(ComposerLayout.hintIcon).graphicsLayer {
                // Toward the start of the line, where the finger should go.
                rotationZ = 180f
                translationX = (if (rtl) 1f else -1f) * ComposerLayout.nudge.toPx() * (nudge?.value ?: 0f)
            },
        )
        Text(brandString(R.string.chat_voice_slide_cancel), style = t.type.bodySm, color = t.colors.text2, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** Over the held microphone: slid up to here, the recording goes on by itself. */
@Composable
private fun LockHint(hold: Hold, tall: Dp) {
    val t = AppTheme.template
    val come = remember { Animatable(0f) }
    LaunchedEffect(come) { come.animateTo(1f, Motion.snapBack()) }
    Column(
        Modifier
            .offset(x = -(ComposerLayout.end - ComposerLayout.lock) / 2, y = -(tall + ComposerLayout.lockOver))
            .graphicsLayer {
                // It is there or it is not: half of it over a line of the thread cannot be read.
                val away = (hold.toward.value - ComposerLayout.lockStays.toPx()) / ComposerLayout.lockGoes.toPx()
                alpha = come.value.coerceIn(0f, 1f) * (1f - away.coerceIn(0f, 1f))
                translationY = (1f - come.value) * ComposerLayout.lockOver.toPx() - hold.up.value * 0.35f
            }
            .width(ComposerLayout.lock)
            .outerShadow(CircleShape, t.shadows.raisedShadow)
            .background(if (t.dark) t.colors.surface2 else t.colors.surface1, CircleShape)
            .insetShadow(CircleShape, t.shadows.cardShadow)
            .padding(vertical = Space.sm),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.xs),
    ) {
        Icon(AppIcons.Lock, contentDescription = null, tint = t.colors.text, modifier = Modifier.size(ComposerLayout.lockIcon))
        Icon(AppIcons.ChevronUp, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(ComposerLayout.hintIcon))
    }
}

// MARK: - The end button

/** What the button at the end of the composer is now. */
private enum class EndRole { Send, Record, SendVoice }

@Composable
private fun EndButton(draft: String, recording: RecordingState?, voice: VoiceTouch?, hold: Hold, tall: Dp, onSend: () -> Unit) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val held = hold.down && recording != null
    val role = when {
        recording != null -> EndRole.SendVoice
        draft.isBlank() && voice != null -> EndRole.Record
        else -> EndRole.Send
    }
    val can = role != EndRole.Send || draft.isNotBlank()
    var pressed by remember { mutableStateOf(false) }
    val act: () -> Unit = {
        when (role) {
            EndRole.Send -> if (can) {
                haptics(Touch.Success)
                onSend()
            }
            EndRole.SendVoice -> {
                haptics(Touch.Success)
                voice?.send?.invoke()
            }
            // TalkBack's and a keyboard's way: hands free from the start.
            EndRole.Record -> voice?.let { if (it.ready()) it.start() else it.ask() }
        }
    }
    val doIt by rememberUpdatedState(act)
    val now by rememberUpdatedState(role)
    val mic by rememberUpdatedState(voice)
    val label = brandString(
        when {
            role == EndRole.Send -> R.string.chat_send
            role == EndRole.SendVoice -> R.string.chat_voice_send
            voice?.locked == true -> R.string.chat_voice_record_locked
            else -> R.string.chat_voice_record
        },
    )
    val seePlans = brandString(R.string.upsell_see_plans)
    val locked = role == EndRole.Record && voice?.locked == true
    Box(Modifier.size(ComposerLayout.end, tall), contentAlignment = Alignment.Center) {
        Box(
            Modifier
                .matchParentSize()
                .semantics {
                    contentDescription = label
                    this.role = Role.Button
                    if (can) {
                        onClick(if (locked) seePlans else null) {
                            doIt()
                            true
                        }
                    } else {
                        disabled()
                    }
                }
                .testTag(
                    when (role) {
                        EndRole.Send -> SEND_TAG
                        EndRole.Record -> RECORD_TAG
                        EndRole.SendVoice -> RECORDING_SEND_TAG
                    },
                )
                .pointerInput(rtl) {
                    coroutineScope {
                        awaitEachGesture {
                            val down = awaitFirstDown()
                            down.consume()
                            val touch = mic
                            if (now == EndRole.Record && touch != null && touch.ready()) {
                                if (touch.start()) holdToRecord(down, hold, touch, rtl, this@coroutineScope, onTouch = { haptics(it) })
                                return@awaitEachGesture
                            }
                            pressed = true
                            val up = waitForUpOrCancellation()
                            pressed = false
                            if (up != null) {
                                up.consume()
                                doIt()
                            }
                        }
                    }
                },
        )
        EndFace(role, can, held, pressed, recording?.level ?: 0f, hold, rtl)
        // At the disc's edge, however tall the line is.
        if (locked) Box(Modifier.size(ComposerLayout.end)) { LockBadge(Modifier.align(Alignment.BottomEnd).padding(ComposerLayout.badgeInset).testTag(RECORD_TAG + LOCK_TAG_SUFFIX)) }
    }
}

/**
 * The recording under the finger: let go it is sent, slid to the start it is
 * thrown away, slid up it goes on without the finger. A press shorter than a
 * hold leaves it running too, hands free.
 */
private suspend fun AwaitPointerEventScope.holdToRecord(
    down: PointerInputChange,
    hold: Hold,
    voice: VoiceTouch,
    rtl: Boolean,
    scope: CoroutineScope,
    onTouch: (Touch) -> Unit,
) {
    val cancelAt = ComposerLayout.cancelAt.toPx()
    val lockAt = ComposerLayout.lockAt.toPx()
    onTouch(Touch.Tap)
    hold.down = true
    try {
        while (true) {
            val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: return
            // The system took the finger away (a call, another app): the recording goes on, nothing is sent by itself.
            val taken = change.isConsumed
            change.consume()
            if (!change.pressed) {
                if (!taken && change.uptimeMillis - down.uptimeMillis >= HOLD_MS) {
                    onTouch(Touch.Success)
                    voice.send()
                }
                return
            }
            val toward = ((change.position.x - down.position.x) * (if (rtl) 1f else -1f)).coerceAtLeast(0f)
            val up = (down.position.y - change.position.y).coerceAtLeast(0f)
            // One way at a time: the one the finger is further along.
            hold.moved(scope, if (toward >= up) toward else 0f, if (up > toward) up else 0f)
            when {
                toward >= cancelAt -> {
                    onTouch(Touch.Threshold)
                    voice.cancel()
                    return
                }
                up >= lockAt -> {
                    onTouch(Touch.Threshold)
                    return
                }
            }
        }
    } finally {
        hold.off(scope)
    }
}

/** The button's look: the violet disc and its sign. Everything that moves is read while it is drawn. */
@Composable
private fun EndFace(role: EndRole, can: Boolean, held: Boolean, pressed: Boolean, level: Float, hold: Hold, rtl: Boolean) {
    val t = AppTheme.template
    val quick: AnimationSpec<Float> = tween(if (LocalReducedMotion.current) 0 else ComposerLayout.MORPH_MS)
    val lit = animateFloatAsState(if (role != EndRole.Record && can) 1f else 0f, quick, label = "lit")
    val sends = animateFloatAsState(if (role == EndRole.Record || held) 0f else 1f, quick, label = "sign")
    val grown = animateFloatAsState(if (held) 1f else 0f, spring(dampingRatio = 0.6f, stiffness = 420f), label = "grown")
    val press = pressScale(pressed, ComposerLayout.PRESSED)
    val loud = animateFloatAsState(level, tween(LIVE_STEP_MS, easing = LinearEasing), label = "loud")
    val fill = t.paints.bubbleOut
    val halo = t.colors.primary
    Box(
        Modifier
            .size(ComposerLayout.disc)
            .graphicsLayer {
                translationX = (if (rtl) 1f else -1f) * hold.toward.value
                translationY = -hold.up.value
                scaleX = press.value
                scaleY = press.value
            }
            .drawBehind {
                val r = size.minDimension / 2
                val g = grown.value
                if (g > 0f) drawCircle(halo.copy(alpha = 0.18f), r * (1f + (ComposerLayout.HELD - 1f + ComposerLayout.BREATH * loud.value + 0.18f) * g))
                val disc = r * (0.6f + 0.4f * lit.value) * (1f + (ComposerLayout.HELD - 1f) * g)
                if (lit.value > 0f) scale(disc / r) { drawCircle(fill, r, alpha = lit.value) }
            },
        contentAlignment = Alignment.Center,
    ) {
        val rest = if (role == EndRole.Send && !can) t.colors.text3 else t.colors.text
        Sign(AppIcons.Mic, rest, t.colors.onBubbleOut, shown = { 1f - sends.value }, lit = { lit.value })
        Sign(ChatIcons.Send, rest, t.colors.onBubbleOut, shown = { sends.value }, lit = { lit.value })
    }
}

/** One of the button's two signs, coming and going with [shown], in the ink of what it lies on. */
@Composable
private fun Sign(icon: ImageVector, rest: Color, on: Color, shown: () -> Float, lit: () -> Float) {
    val painter = rememberVectorPainter(icon)
    Canvas(Modifier.size(ComposerLayout.icon)) {
        val p = shown()
        if (p <= 0f) return@Canvas
        scale(0.5f + 0.5f * p) { with(painter) { draw(size, alpha = p, colorFilter = ColorFilter.tint(lerp(rest, on, lit()))) } }
    }
}

/** The plan's lock at the corner of something it does not give: a padlock ringed in the page's colour. */
@Composable
internal fun LockBadge(modifier: Modifier) {
    val t = AppTheme.template
    Box(
        modifier
            .size(ComposerLayout.badge)
            .background(t.colors.surface1, CircleShape)
            .padding(ComposerLayout.badgeRing)
            .background(t.colors.surface3, CircleShape),
        contentAlignment = Alignment.Center,
    ) { Icon(AppIcons.Lock, contentDescription = null, tint = t.colors.text2, modifier = Modifier.size(ComposerLayout.badgeIcon)) }
}

private const val COUNTER_AT = 100
private const val COMPOSER_LINES = 5

/** A press this long holds the recording; a shorter one starts it hands free. */
private const val HOLD_MS = 280L

/** The microphone reports this often ([ChatViewModel]'s tick), and the live wave keeps this many reports. */
private const val LIVE_STEP_MS = 100
private const val LIVE_LEVELS = 96

/** Test tags of the composer. */
internal const val SEND_TAG = "chat.send"
internal const val MORE_TAG = "chat.more"
internal const val RECORD_TAG = "chat.record"
internal const val PHOTO_TAG = "chat.photo"

/** Added to a media button's tag: its lock, while the plan does not give it. */
internal const val LOCK_TAG_SUFFIX = ".lock"
internal const val RECORDING_SEND_TAG = "chat.recording.send"
internal const val RECORDING_CANCEL_TAG = "chat.recording.cancel"

/** Where what floats at the foot of a thread lies. */
internal object FootLayout {
    val side = 12.dp
    val top = 8.dp

    /** Over the screen's edge, the system's navigation area counted in; and the least over the keyboard. */
    val edge = 24.dp
    val least = 8.dp
}

private object ComposerLayout {
    val tall = 52.dp
    val end = 52.dp
    val disc = 40.dp
    val icon = 22.dp
    val field = 6.dp
    val fieldAlone = 20.dp
    val fieldTop = 12.dp
    val counterEnd = 16.dp
    const val MORPH_MS = 120
    const val PRESSED = 0.9f

    val gap = 10.dp
    val clock = 34.dp
    val dot = 12.dp
    val wave = 24.dp
    val bar = 2.5.dp
    val barGap = 2.dp
    val hintIcon = 16.dp
    val nudge = 4.dp

    /** The held button's size beside its own, and how much more a loud voice makes of its halo. */
    const val HELD = 1.6f
    const val BREATH = 0.5f
    val heldRoom = 14.dp
    val cancelAt = 104.dp
    val lockAt = 72.dp
    val lock = 40.dp
    val lockIcon = 18.dp
    val lockOver = 20.dp

    /** How far the finger slides to cancel before the lock goes, and until it is gone. */
    val lockStays = 16.dp
    val lockGoes = 28.dp

    val badge = 18.dp
    val badgeRing = 2.dp
    val badgeIcon = 10.dp
    val badgeInset = 4.dp
}
