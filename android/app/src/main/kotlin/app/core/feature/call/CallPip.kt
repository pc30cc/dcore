package app.core.feature.call

import android.os.Handler
import android.os.Looper
import android.util.Rational
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.isolate
import app.core.i18n.brandString
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.CallPalette
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Space
import app.core.ui.theme.outerShadow
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.launch
import java.time.Instant
import kotlin.math.roundToInt

/**
 * The call in the system's picture-in-picture window while the person is in
 * another app: the other person's picture edge to edge; with their camera
 * off, their photo in its ring and the time, on the call's own ground.
 * Nothing else, and nothing that moves: the window is small, and its two
 * buttons (mute, end) are the system's ([CallPictureInPicture]).
 */
@Composable
fun PipCallView(state: CallScreenState, picture: CallPicture?, modifier: Modifier = Modifier, now: () -> Instant = Instant::now) {
    BoxWithConstraints(modifier.fillMaxSize().background(CallPalette.stage).testTag(CallTags.PIP), contentAlignment = Alignment.Center) {
        val side = minOf(maxWidth, maxHeight)
        if (picture?.seen != true) CallGround(photoUrl = null, state.peer.blurhash)
        if (picture != null) {
            picture.draw(Modifier.fillMaxSize(), false)
        } else {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(side * SmallLayout.PIP_GAP)) {
                RingedFace(state.peer, side * SmallLayout.PIP_FACE, Rings.Still, beat = null)
                CallClock(state.phase, now, AppTheme.template.type.captionStrong, Modifier.padding(horizontal = Space.sm))
            }
        }
        if (state.muted) MutedMark(Modifier.align(Alignment.BottomStart).padding(Space.sm), brandString(R.string.call_mic_off))
    }
}

/**
 * The call, small, over the rest of the app while its screen is minimised:
 * the other person's photo in its ring and the time, on the call's own
 * ground, or their picture while a video call is on. It can be dragged
 * anywhere, goes to the nearer side when it is let go, and a tap brings the
 * call back.
 */
@Composable
fun FloatingCallBubble(state: CallScreenState, picture: CallPicture?, onOpen: () -> Unit, modifier: Modifier = Modifier, now: () -> Instant = Instant::now) {
    val t = AppTheme.template
    val shown = picture?.takeIf { state.video && state.phase is CallPhase.Live }
    val shape: Shape = if (shown != null) RoundedCornerShape(t.radii.xl) else CircleShape
    val label = brandString(R.string.call_bubble_return, isolate(peerName(state.peer.name)))
    // At first at the top on the end side, out of the way of a list's first rows and the back arrow.
    Floating(startsRight = LocalLayoutDirection.current == LayoutDirection.Ltr, modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(Space.md)) { drag ->
        Box(
            drag
                .outerShadow(shape, t.shadows.floatShadow)
                .clip(shape)
                .background(CallPalette.stage)
                .clickable(role = Role.Button, onClick = onOpen)
                .border(1.dp, Color.White.copy(alpha = SmallLayout.EDGE), shape)
                .semantics { contentDescription = label }
                .testTag(CallTags.BUBBLE),
        ) {
            if (shown?.seen != true) CallGround(photoUrl = null, state.peer.blurhash, Modifier.matchParentSize())
            if (shown != null) SmallPicture(state, shown, now) else SmallCall(state, now)
        }
    }
}

/** A voice call in the bubble, in one line: the photo, the time, and whether the microphone is off. */
@Composable
private fun SmallCall(state: CallScreenState, now: () -> Instant) {
    Row(
        Modifier.heightIn(min = SmallLayout.bar).widthIn(max = SmallLayout.barMax).padding(start = SmallLayout.barStart, end = SmallLayout.barEnd),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(SmallLayout.barGap),
    ) {
        RingedFace(state.peer, SmallLayout.barFace, Rings.Still, beat = null)
        CallClock(state.phase, now, AppTheme.template.type.label, Modifier.weight(1f, fill = false))
        if (state.muted) MutedIcon()
    }
}

@Composable
private fun SmallPicture(state: CallScreenState, picture: CallPicture, now: () -> Instant) {
    Box(Modifier.size(SmallLayout.cardWidth, SmallLayout.cardHeight)) {
        picture.draw(Modifier.fillMaxSize(), false)
        Row(
            Modifier
                .align(Alignment.BottomCenter)
                .padding(Space.sm)
                .background(SmallLayout.smoke, CircleShape)
                .padding(horizontal = SmallLayout.clockSide, vertical = SmallLayout.clockTop),
            horizontalArrangement = Arrangement.spacedBy(Space.xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CallClock(state.phase, now, AppTheme.template.type.captionStrong, Modifier.weight(1f, fill = false))
            if (state.muted) MutedIcon()
        }
    }
}

/** The time once both are on the line; the phase's own word before and after. */
@Composable
internal fun CallClock(phase: CallPhase, now: () -> Instant, style: TextStyle, modifier: Modifier = Modifier) {
    val text = when (phase) {
        is CallPhase.Live -> if (phase.reconnecting) brandString(R.string.call_status_reconnecting) else runningTime(phase.since, now)
        CallPhase.Connecting -> brandString(R.string.call_status_connecting)
        CallPhase.Ringing -> brandString(R.string.call_status_ringing)
        CallPhase.Placing -> brandString(R.string.call_status_calling)
        is CallPhase.Ended -> brandString(R.string.call_end_ended)
    }
    Text(
        text,
        style = style.copy(fontFeatureSettings = "tnum"),
        color = AppTheme.template.colors.onPhoto,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        textAlign = TextAlign.Center,
        modifier = modifier,
    )
}

@Composable
private fun MutedIcon() = Icon(AppIcons.MicOff, contentDescription = brandString(R.string.call_mic_off), tint = AppTheme.template.colors.onPhoto, modifier = Modifier.size(SmallLayout.muted))

/** The microphone is off, over any picture: the crossed microphone on a small smoke. */
@Composable
internal fun MutedMark(modifier: Modifier = Modifier, label: String? = null) {
    Box(modifier.size(SmallLayout.mark).background(SmallLayout.smoke, CircleShape), contentAlignment = Alignment.Center) {
        Icon(AppIcons.MicOff, contentDescription = label, tint = AppTheme.template.colors.onPhoto, modifier = Modifier.size(SmallLayout.muted))
    }
}

/**
 * [content] over the page, wherever a finger takes it by the modifier it is
 * given; let go, a spring takes it to the nearer side (or the one it was
 * thrown at). How far across it is is a part of the free room, from the left
 * in every language, so it stays at its side when it or the page changes
 * size.
 */
@Composable
private fun Floating(startsRight: Boolean, modifier: Modifier = Modifier, content: @Composable (drag: Modifier) -> Unit) {
    val fromTop = with(LocalDensity.current) { SmallLayout.fromTop.toPx() }
    val across = remember { Animatable(if (startsRight) 1f else 0f) }
    val down = remember { Animatable(fromTop) }
    val room = remember { FreeRoom() }
    val scope = rememberCoroutineScope()
    val reduced = LocalReducedMotion.current
    val drag = Modifier.pointerInput(reduced) {
        val velocity = VelocityTracker()
        var travelled = Offset.Zero
        fun letGo(speed: Float) {
            val side = if (across.value * room.across + speed * SmallLayout.FLICK_S < room.across / 2f) 0f else 1f
            scope.launch { if (reduced) across.snapTo(side) else across.animateTo(side, spring(dampingRatio = 0.78f, stiffness = Spring.StiffnessMediumLow)) }
        }
        detectDragGestures(
            onDragStart = {
                velocity.resetTracking()
                travelled = Offset.Zero
            },
            onDragEnd = { letGo(velocity.calculateVelocity().x) },
            onDragCancel = { letGo(0f) },
        ) { change, by ->
            change.consume()
            // It moves under the finger, so how far the finger came is what counts, not where on it the finger is.
            travelled += by
            velocity.addPosition(change.uptimeMillis, travelled)
            scope.launch {
                across.snapTo((across.value + by.x / room.across.coerceAtLeast(1f)).coerceIn(0f, 1f))
                down.snapTo((down.value + by.y).coerceIn(0f, room.down))
            }
        }
    }
    Layout({ content(drag) }, modifier) { measurables, constraints ->
        val it = measurables.single().measure(constraints.copy(minWidth = 0, minHeight = 0))
        room.across = (constraints.maxWidth - it.width).coerceAtLeast(0).toFloat()
        room.down = (constraints.maxHeight - it.height).coerceAtLeast(0).toFloat()
        layout(constraints.maxWidth, constraints.maxHeight) {
            it.place((across.value * room.across).roundToInt(), down.value.coerceAtMost(room.down).roundToInt())
        }
    }
}

/** How far what floats can go, in pixels, as it was last laid out. */
private class FreeRoom {
    var across = 0f
    var down = 0f
}

/** The small call's numbers. */
private object SmallLayout {
    /** In the picture-in-picture window, as parts of its shorter side. */
    const val PIP_FACE = 0.46f
    const val PIP_GAP = 0.09f

    /** The bubble's line. */
    val bar = 56.dp
    val barMax = 230.dp
    val barStart = 8.dp
    val barEnd = 18.dp
    val barGap = 12.dp
    val barFace = 40.dp

    /** The bubble with a picture. */
    val cardWidth = 112.dp
    val cardHeight = 152.dp
    val clockSide = 10.dp
    val clockTop = 3.dp

    /** Dark enough for white words over a white shirt. */
    val smoke = Color(0x99100E16)

    const val EDGE = 0.34f
    val muted = 16.dp
    val mark = 28.dp

    /** Where it first stands, and how much of a throw counts, in seconds. */
    val fromTop = 56.dp
    const val FLICK_S = 0.2f
}

/**
 * The shape of the picture [track] carries, for the picture-in-picture
 * window: null until a frame arrives. Read from the frames by a sink that
 * keeps nothing of them.
 */
@Composable
fun rememberVideoAspect(track: VideoTrack?): Rational? {
    var aspect by remember(track) { mutableStateOf<Rational?>(null) }
    DisposableEffect(track) {
        if (track == null) return@DisposableEffect onDispose { }
        val main = Handler(Looper.getMainLooper())
        var lastWidth = 0
        var lastHeight = 0
        val sink = livekit.org.webrtc.VideoSink { frame ->
            val w = frame.rotatedWidth
            val h = frame.rotatedHeight
            if (w > 0 && h > 0 && (w != lastWidth || h != lastHeight)) {
                lastWidth = w
                lastHeight = h
                main.post { aspect = pipAspect(w, h) }
            }
        }
        track.addRenderer(sink)
        onDispose {
            track.removeRenderer(sink)
            main.removeCallbacksAndMessages(null)
        }
    }
    return aspect
}

/** [width] by [height] as the system's picture-in-picture accepts it: between 1:2.39 and 2.39:1. */
fun pipAspect(width: Int, height: Int): Rational {
    if (width <= 0 || height <= 0) return VOICE_PIP_ASPECT
    val ratio = (width.toDouble() / height).coerceIn(PIP_MIN_RATIO, PIP_MAX_RATIO)
    return Rational((ratio * 1000).roundToInt(), 1000)
}

/** A face, a name and a timer: a little taller than wide. */
val VOICE_PIP_ASPECT = Rational(3, 4)

private const val PIP_MIN_RATIO = 1 / 2.38
private const val PIP_MAX_RATIO = 2.38
