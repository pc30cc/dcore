package app.core.feature.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.call.callDuration
import app.core.feature.call.rememberLanguage
import app.core.feature.card.currentLocale
import app.core.i18n.brandString
import app.core.media.VoicePlayback
import app.core.media.VoicePlayer
import app.core.ui.components.overhangingTarget
import app.core.ui.components.pressScale
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.abs

/**
 * A voice message: play, its wave, how long it is and, on the same line,
 * when it came. While it plays the wave fills smoothly, a finger on it goes
 * to that place, and a tap on the pace makes it talk faster. Sound runs from
 * left to right in every language, as on every player.
 */
@Composable
internal fun VoiceMessage(item: ChatItem.Bubble, playback: VoicePlayback?, lines: ThreadLines, ends: BubbleEnd?) {
    val t = AppTheme.template
    val message = item.message
    val media = message.media ?: return
    val mine = message.mine
    val own = LocalLayoutDirection.current
    val here = playback != null && !playback.loading
    // Playing it brought its sound to this phone: its wave can be read from now on.
    LaunchedEffect(media.id, media.local, here) { lines.waves.look(media) }
    val pace = lines.pace.value
    val length = playback?.durationMs?.takeIf { it > 0 } ?: media.durationMs ?: 0L
    var held by remember { mutableStateOf<Float?>(null) }
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Row(
            Modifier.width(voiceWidth(length)).padding(top = VoiceLayout.top),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(VoiceLayout.gap),
        ) {
            PlayButton(playback, mine, canSeek = here && pace != null, length, onPlay = { lines.actions.togglePlay(message) }, onSeek = { lines.actions.seekVoice(message, it) })
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Wave(
                        levels = lines.waves.of(media),
                        playback = playback,
                        rest = if (mine) t.colors.onBubbleOut.copy(alpha = VoiceLayout.REST_MINE) else t.colors.text3.copy(alpha = VoiceLayout.REST_THEIRS),
                        played = if (mine) SolidColor(t.colors.onBubbleOut) else t.paints.bubbleOut,
                        held = held,
                        onHold = if (here && pace != null) ({ held = it }) else null,
                        onLeave = { to -> lines.actions.seekVoice(message, to) },
                        modifier = Modifier.weight(1f).height(VoiceLayout.wave),
                    )
                    AnimatedVisibility(
                        visible = here && pace != null,
                        enter = expandHorizontally(tween(Motion.MEDIUM_MS), expandFrom = Alignment.Start) + fadeIn(tween(Motion.MEDIUM_MS)),
                        exit = shrinkHorizontally(tween(Motion.MEDIUM_MS), shrinkTowards = Alignment.Start) + fadeOut(tween(Motion.SHORT_MS)),
                    ) { Pace(pace ?: 1f, mine) { lines.actions.voicePace(nextPace(pace ?: 1f)) } }
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(
                        callDuration((shownMs(length, playback, held) + 999) / 1000, rememberLanguage()),
                        style = t.type.caption,
                        color = if (mine) t.colors.onBubbleOut2 else t.colors.text3,
                        maxLines = 1,
                    )
                    if (ends != null) CompositionLocalProvider(LocalLayoutDirection provides own) { ends(Color.Unspecified, Color.Unspecified) }
                }
            }
        }
    }
}

/** The clock of a voice message: its length, or what is left while it plays (from where the finger is, while it is held). */
private fun shownMs(length: Long, playback: VoicePlayback?, held: Float?): Long = when {
    playback == null || playback.loading -> length
    held != null -> length - (length * held).toLong()
    else -> (length - playback.positionMs).coerceAtLeast(0)
}

/** A longer message has a wider bubble, up to a minute of it. */
private fun voiceWidth(ms: Long): Dp {
    val share = (ms / 60_000f).coerceIn(0f, 1f)
    return VoiceLayout.least + (VoiceLayout.most - VoiceLayout.least) * share
}

/** Play, pause or the wait for the sound, on a 40 dp disc. TalkBack can also skip ahead and back from here. */
@Composable
private fun PlayButton(playback: VoicePlayback?, mine: Boolean, canSeek: Boolean, length: Long, onPlay: () -> Unit, onSeek: (Float) -> Unit) {
    val t = AppTheme.template
    val playing = playback?.playing == true
    val label = brandString(if (playing) R.string.chat_voice_pause else R.string.chat_voice_play)
    val ahead = brandString(R.string.chat_voice_forward)
    val back = brandString(R.string.chat_voice_back)
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    val press = pressScale(pressed, VoiceLayout.PRESSED)
    val disc: Brush = if (mine) SolidColor(t.colors.onBubbleOut) else t.paints.bubbleOut
    val ink = if (mine) cutOut(t) else t.colors.onBubbleOut
    val pause = animateFloatAsState(if (playing) 1f else 0f, tween(if (LocalReducedMotion.current) 0 else Motion.SHORT_MS), label = "play")
    Box(
        Modifier
            .clickable(touch, indication = null, role = Role.Button, onClick = onPlay)
            .semantics {
                contentDescription = label
                if (canSeek && length > 0) {
                    val at = playback?.positionMs ?: 0
                    customActions = listOf(
                        CustomAccessibilityAction(ahead) { onSeek((at + VoiceLayout.SKIP_MS).toFloat() / length); true },
                        CustomAccessibilityAction(back) { onSeek((at - VoiceLayout.SKIP_MS).toFloat() / length); true },
                    )
                }
            }
            .padding(vertical = VoiceLayout.touch)
            .graphicsLayer {
                scaleX = press.value
                scaleY = press.value
            }
            .size(VoiceLayout.disc)
            .background(disc, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        if (playback?.loading == true) {
            CircularProgressIndicator(color = ink, strokeWidth = 2.dp, modifier = Modifier.size(VoiceLayout.glyph))
        } else {
            Canvas(Modifier.size(VoiceLayout.glyph)) { drawPlayPause(pause.value, ink) }
        }
    }
}

/** The triangle of play whose two halves open into the bars of pause as [p] goes from 0 to 1. */
private fun DrawScope.drawPlayPause(p: Float, ink: Color) {
    val w = size.width
    val h = size.height
    // The triangle stands a little right of the middle, where its weight looks centred.
    val left = lerp(0.24f, 0.2f, p) * w
    val right = lerp(0.88f, 0.8f, p) * w
    val top = lerp(0.14f, 0.16f, p) * h
    val bottom = h - top
    val mid = (left + right) / 2
    val quarter = (bottom - top) / 4
    val bar = 0.2f * w
    fun half(x0: Float, x1: Float, y0: Float, y1: Float, y2: Float, y3: Float) = Path().apply {
        moveTo(x0, y0)
        lineTo(x1, y1)
        lineTo(x1, y2)
        lineTo(x0, y3)
        close()
    }
    val pen = Stroke(1.6.dp.toPx(), join = StrokeJoin.Round, cap = StrokeCap.Round)
    val first = half(left, lerp(mid, left + bar, p), top, lerp(top + quarter, top, p), lerp(bottom - quarter, bottom, p), bottom)
    val second = half(lerp(mid, right - bar, p), right, lerp(top + quarter, top, p), lerp((top + bottom) / 2, top, p), lerp((top + bottom) / 2, bottom, p), lerp(bottom - quarter, bottom, p))
    for (path in listOf(first, second)) {
        drawPath(path, ink)
        drawPath(path, ink, style = pen)
    }
}

/**
 * The wave of a voice message, filled as far as it was played. Its bars are
 * the sound's own [levels]; until those are known it is an even line of low
 * ones, which claims nothing. The fill moves between the player's reports,
 * and with the finger while it is [held].
 */
@Composable
private fun Wave(
    levels: FloatArray?,
    playback: VoicePlayback?,
    rest: Color,
    played: Brush,
    held: Float?,
    onHold: ((Float?) -> Unit)?,
    onLeave: (Float) -> Unit,
    modifier: Modifier,
) {
    val reduced = LocalReducedMotion.current
    val haptics = rememberHaptics()
    val at = playback?.takeIf { !it.loading }?.progress ?: 0f
    val fill = remember { Animatable(at) }
    LaunchedEffect(at, held) {
        val step = playback?.let { VoicePlayer.TICK_MS * 4f / it.durationMs.coerceAtLeast(1) } ?: 0f
        when {
            held != null -> fill.snapTo(held)
            // A jump (another place, the end) is one; what plays goes on evenly until the next report.
            reduced || playback?.playing != true || abs(at - fill.value) > step -> fill.snapTo(at)
            else -> fill.animateTo(at, tween(VoicePlayer.TICK_MS.toInt(), easing = LinearEasing))
        }
    }
    // The bars rise into their wave when it becomes known.
    val rise = remember { Animatable(if (levels == null) 0f else 1f) }
    LaunchedEffect(levels != null) { if (levels != null) rise.animateTo(1f, if (reduced) tween(0) else tween(Motion.LONG_MS, easing = Motion.EmphasizedDecelerate)) }
    val hold by rememberUpdatedState(onHold)
    val leave by rememberUpdatedState(onLeave)
    Box(
        modifier
            .testTag(VOICE_WAVE_TAG)
            .then(
                if (onHold == null) Modifier else Modifier.pointerInput(Unit) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        fun share(x: Float) = (x / size.width).coerceIn(0f, 1f)
                        var to = share(down.position.x)
                        val drag = awaitHorizontalTouchSlopOrCancellation(down.id) { change, _ -> change.consume() }
                        if (drag == null) {
                            // A tap goes there too; a long press or a scroll that took the finger away does not.
                            val now = currentEvent.changes.firstOrNull { it.id == down.id }
                            if (now != null && !now.pressed && !now.isConsumed && now.uptimeMillis - down.uptimeMillis < viewConfiguration.longPressTimeoutMillis) {
                                haptics(Touch.Select)
                                leave(to)
                            }
                            return@awaitEachGesture
                        }
                        to = share(drag.position.x)
                        haptics(Touch.Select)
                        hold?.invoke(to)
                        val let = horizontalDrag(drag.id) { change ->
                            change.consume()
                            to = share(change.position.x)
                            hold?.invoke(to)
                        }
                        if (let) leave(to)
                        hold?.invoke(null)
                    }
                },
            )
            .drawWithCache {
                val bar = VoiceLayout.bar.toPx()
                val step = bar + VoiceLayout.barGap.toPx()
                val count = ((size.width + step - bar) / step).toInt().coerceAtLeast(1)
                val heights = FloatArray(count) { levels?.let { l -> levelAt(l, it, count) } ?: VoiceLayout.CALM }
                val round = CornerRadius(bar / 2)
                onDrawBehind {
                    fun bars(brush: Brush) {
                        for (i in 0 until count) {
                            val share = lerp(VoiceLayout.CALM, heights[i].coerceAtLeast(VoiceLayout.CALM * 0.6f), rise.value)
                            val tall = (size.height * share).coerceAtLeast(bar)
                            drawRoundRect(brush, Offset(i * step, (size.height - tall) / 2), Size(bar, tall), round)
                        }
                    }
                    bars(SolidColor(rest))
                    val to = fill.value * size.width
                    if (to > 0f) clipRect(right = to) { bars(played) }
                }
            },
    )
}

/** The loudest of the levels bar [i] of [count] stands for. */
internal fun levelAt(levels: FloatArray, i: Int, count: Int): Float {
    val from = i * levels.size / count
    val to = ((i + 1) * levels.size / count).coerceIn(from + 1, levels.size.coerceAtLeast(from + 1))
    var most = 0f
    for (k in from until to) most = maxOf(most, levels[k.coerceIn(0, levels.size - 1)])
    return most
}

/** How fast it plays, in a small capsule; a tap goes to the next pace. */
@Composable
private fun Pace(pace: Float, mine: Boolean, onNext: () -> Unit) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val locale = currentLocale()
    val shown = remember(pace, locale) { paceText(pace, locale) }
    val label = brandString(R.string.chat_voice_speed, shown)
    val ink = if (mine) t.colors.onBubbleOut else t.colors.primary
    Box(
        Modifier
            .padding(start = VoiceLayout.gap)
            .overhangingTarget(
                onClick = {
                    haptics(Touch.Select)
                    onNext()
                },
                target = VoiceLayout.paceTarget,
            )
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            "$shown×",
            style = t.type.captionStrong,
            color = ink,
            maxLines = 1,
            softWrap = false,
            textAlign = TextAlign.Center,
            modifier = Modifier
                .background(ink.copy(alpha = VoiceLayout.PACE_FILL), CircleShape)
                .widthIn(min = VoiceLayout.pace)
                .padding(horizontal = VoiceLayout.pacePadH, vertical = VoiceLayout.pacePadV),
        )
    }
}

/** 1, 1.5 or 2 in the reader's digits. */
internal fun paceText(pace: Float, locale: Locale): String = NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 1 }.format(pace.toDouble())

internal const val VOICE_WAVE_TAG = "chat.voice.wave"

private object VoiceLayout {
    val least = 212.dp
    val most = 258.dp
    val top = 2.dp
    val gap = 10.dp
    val disc = 40.dp
    val glyph = 18.dp

    /** The disc's touch reaches 48 dp. */
    val touch = 4.dp
    const val PRESSED = 0.9f
    const val SKIP_MS = 5_000L

    val wave = 28.dp
    val bar = 2.5.dp
    val barGap = 2.dp

    /** The height of the even line, as a share of the wave's. */
    const val CALM = 0.2f
    const val REST_MINE = 0.42f
    const val REST_THEIRS = 0.5f

    val pace = 34.dp
    val paceTarget = 44.dp
    val pacePadH = 6.dp
    val pacePadV = 2.dp
    const val PACE_FILL = 0.16f
}
