package app.core.feature.call

import android.view.Display
import androidx.compose.animation.core.withInfiniteAnimationFrameMillis
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.media.BlurHashImage
import app.core.media.ImageLoading
import app.core.media.LocalRemoteImages
import app.core.ui.components.AvatarFocus
import app.core.ui.components.closerFace
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.CallPalette
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.outerShadow
import coil3.compose.AsyncImage
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sqrt

/** What the rings around the other person's photo say. */
internal enum class Rings {
    /** Nothing: two quiet rings (the call is over, small, or its reader asked for less motion). */
    Still,

    /** It rings: they go out from the photo, slowly, one after the other. */
    Ringing,

    /** They follow the other person's voice. */
    Voice,
}

/**
 * The one clock of everything that moves on a call: the rings and the answer
 * button's swing. [time] in seconds and [voice] as the eye wants it (quick to
 * rise, slow to fall) are read only while drawing, so a beat draws those two
 * layers and composes nothing.
 */
@Stable
internal class CallBeat {
    var time by mutableFloatStateOf(0f)
        private set
    var voice by mutableFloatStateOf(0f)
        private set

    /** The voice as it is now, at once. */
    fun hear(level: Float) {
        voice = loudness(level)
    }

    fun advance(seconds: Float, level: Float) {
        time += seconds
        val to = loudness(level)
        val takes = if (to > voice) RISES_S else FALLS_S
        val next = voice + (to - voice) * (1f - exp(-seconds / takes))
        voice = if (to == 0f && next < SILENT) 0f else next
    }
}

/**
 * The page's [CallBeat] for [rings], at [FRAME_MS] a frame at most and only
 * while something moves: nothing at all while [Rings.Still], while they
 * follow a voice nothing between two sentences, and not on a [dark] screen.
 */
@Composable
internal fun rememberCallBeat(rings: Rings, voice: StateFlow<Float>, dark: (() -> Boolean)? = null): CallBeat {
    val beat = remember { CallBeat() }
    val view = LocalView.current
    val isDark by rememberUpdatedState(dark ?: { view.display?.state == Display.STATE_OFF })
    val moves = if (LocalReducedMotion.current) Rings.Still else rings
    LaunchedEffect(moves, voice) {
        beat.hear(if (moves == Rings.Voice) voice.value else 0f)
        if (moves == Rings.Still) return@LaunchedEffect
        var last = 0L
        var frames = 0
        while (true) {
            if (moves == Rings.Voice && beat.voice == 0f && voice.value == 0f) {
                voice.first { it > 0f }
                last = 0L
            }
            // The phone is at the ear, its screen off: there is nobody to draw for. Not asked with every frame: on an
            // older phone the answer comes from another process.
            if (frames++ % LOOKS_AFTER == 0) while (isDark()) {
                delay(DARK_MS)
                last = 0L
            }
            withInfiniteAnimationFrameMillis { frame ->
                val step = if (last == 0L) 0f else ((frame - last) / 1000f).coerceAtMost(LONGEST_STEP_S)
                last = frame
                beat.advance(step, if (moves == Rings.Voice) voice.value else 0f)
            }
            delay(FRAME_MS)
        }
    }
    return beat
}

/** A level as heard: speech lies low on a media server's scale, and this lifts it. */
internal fun loudness(level: Float): Float = sqrt(level.coerceIn(0f, 1f))

/** Thirty frames a second at most, whatever the screen's own rate (60, 90 and 120 Hz all come round at 33 ms). */
private const val FRAME_MS = 28L
private const val DARK_MS = 400L

/** About half a second of frames. */
private const val LOOKS_AFTER = 15
private const val LONGEST_STEP_S = 0.1f
private const val RISES_S = 0.08f
private const val FALLS_S = 0.3f
private const val SILENT = 0.01f

/**
 * The other person's photo, sharp and round, [size] wide in a thin white
 * edge, with two rings around it that [rings] moves by [beat]. The rings are
 * a layer of their own behind the photo and take no room. [onFetched]: a
 * copy of the photo is there.
 */
@Composable
internal fun RingedFace(peer: CallPeer, size: Dp, rings: Rings, beat: CallBeat?, modifier: Modifier = Modifier, onFetched: () -> Unit = {}) {
    val color = AppTheme.template.colors.onPhoto
    val moves = rings.takeUnless { LocalReducedMotion.current } ?: Rings.Still
    Box(modifier.size(size), contentAlignment = Alignment.Center) {
        Box(
            Modifier
                .requiredSize(size * RingLayout.REACH)
                .graphicsLayer {}
                .drawBehind {
                    val radius = size.toPx() / 2f
                    when {
                        beat == null || moves == Rings.Still -> aroundVoice(color, radius, voice = 0f, time = 0f)
                        moves == Rings.Voice -> aroundVoice(color, radius, beat.voice, beat.time)
                        else -> goingOut(color, radius, beat.time)
                    }
                },
        )
        val large = size >= RingLayout.largeFrom
        CallFace(
            peer,
            size,
            Modifier.then(if (large) Modifier.outerShadow(CircleShape, RingLayout.shadow) else Modifier).border(if (large) RingLayout.edge else RingLayout.edgeSmall, color, CircleShape),
            onFetched,
        )
    }
}

/** Two rings on their way out, half a round apart: born at the photo's edge, gone before they are far. */
private fun DrawScope.goingOut(color: Color, radius: Float, time: Float) = repeat(2) { i ->
    val way = (time / RingLayout.ROUND_S + RingLayout.FIRST + i * 0.5f) % 1f
    val out = 1f - (1f - way) * (1f - way)
    val seen = (way / RingLayout.BORN).coerceAtMost(1f) * (1f - way)
    ring(color, radius * (1f + RingLayout.OUT * out), line = RingLayout.LINE * seen, fill = RingLayout.FILL * seen)
}

/** Two rings that stand close around the photo and swell with the [voice], the outer one further and a little uneasily. */
private fun DrawScope.aroundVoice(color: Color, radius: Float, voice: Float, time: Float) {
    val sway = voice * RingLayout.SWAY * sin(time * RingLayout.SWAY_S * 2f * PI.toFloat())
    ring(color, radius * (RingLayout.OUTER + RingLayout.OUTER_SWELL * voice + sway), line = 0.24f + 0.26f * voice, fill = 0.05f + 0.09f * voice)
    ring(color, radius * (RingLayout.INNER + RingLayout.INNER_SWELL * voice), line = 0.42f + 0.38f * voice, fill = 0.08f + 0.12f * voice)
}

private fun DrawScope.ring(color: Color, radius: Float, line: Float, fill: Float) {
    drawCircle(color, radius, alpha = fill.coerceIn(0f, 1f))
    drawCircle(color, radius, alpha = line.coerceIn(0f, 1f), style = Stroke(RingLayout.line.toPx()))
}

/**
 * The match's face: the photo's blurhash at once, the photo over it once
 * loaded and, where it is drawn large, its sharp copy over that; a person
 * silhouette on a quiet circle only while nothing of the face is known (no
 * blurhash; under a photo still loading or that never loads). Never a
 * letter. Photos load through the app's own image cache.
 */
@Composable
internal fun CallFace(peer: CallPeer, size: Dp, modifier: Modifier = Modifier, onFetched: () -> Unit = {}) {
    val remote = LocalRemoteImages.current && !LocalInspectionMode.current
    val large = size >= RingLayout.largeFrom
    Box(
        modifier
            .size(size)
            .clip(CircleShape)
            .background(CallPalette.tile),
        contentAlignment = Alignment.Center,
    ) {
        // Bottom up: the silhouette only when nothing of the face is known,
        // the blurhash at once, the photo over it once it loads (and while it
        // loads, or if it never does, what is under it shows).
        if (peer.blurhash != null) {
            BlurHashImage(peer.blurhash, Modifier.fillMaxSize().testTag(CallTags.FACE_BLURHASH))
        } else {
            Icon(
                AppIcons.Person,
                contentDescription = null,
                tint = AppTheme.template.colors.onPhoto2,
                modifier = Modifier.size(size * 0.6f).testTag(CallTags.FACE_SILHOUETTE),
            )
        }
        if (remote) {
            if (peer.photoUrl != null) FaceCopy(peer.photoUrl, large, Modifier.testTag(CallTags.FACE_PHOTO), onFetched)
            if (peer.sharpUrl != null && large) FaceCopy(peer.sharpUrl, large, onFetched = onFetched)
        }
    }
}

/** One copy of the photo; a portrait in a [large] circle comes a little closer, so the face fills it. */
@Composable
private fun FaceCopy(url: String, large: Boolean, modifier: Modifier = Modifier, onFetched: () -> Unit) {
    val context = LocalContext.current
    AsyncImage(
        model = remember(url) { ImageLoading.request(context, url) },
        contentDescription = null,
        imageLoader = ImageLoading.loader(context),
        onSuccess = { onFetched() },
        contentScale = ContentScale.Crop,
        alignment = AvatarFocus,
        modifier = modifier.fillMaxSize().then(if (large) Modifier.closerFace() else Modifier),
    )
}

/** The rings' numbers; lengths are in photo radii unless they are dp. */
private object RingLayout {
    /** The rings' own layer, in photo widths: wider than the furthest of them. */
    const val REACH = 1.62f

    /** On their way out: how long a round takes, how far they get, where the first one is at the clock's zero, and when one is fully seen. */
    const val ROUND_S = 3.6f
    const val OUT = 0.5f
    const val FIRST = 0.2f
    const val BORN = 0.12f
    const val LINE = 0.7f
    const val FILL = 0.16f

    /** Around a voice: where they stand in silence and how much further a full voice takes them. */
    const val INNER = 1.07f
    const val INNER_SWELL = 0.13f
    const val OUTER = 1.16f
    const val OUTER_SWELL = 0.34f
    const val SWAY = 0.025f
    const val SWAY_S = 1.4f

    val line = 1.5.dp

    /** The photo's own white edge, and from which size it is the larger one and the face is drawn closer. */
    val edge = 3.dp
    val edgeSmall = 1.5.dp
    val largeFrom = 100.dp
    val shadow = listOf(ShadowLayer(0.dp, 16.dp, 36.dp, (-6).dp, Color.Black.copy(alpha = 0.4f)))
}
