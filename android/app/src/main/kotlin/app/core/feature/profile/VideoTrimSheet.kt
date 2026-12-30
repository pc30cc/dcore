package app.core.feature.profile

import android.net.Uri
import androidx.annotation.OptIn
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.compose.ContentFrame
import androidx.media3.ui.compose.SURFACE_TYPE_TEXTURE_VIEW
import app.core.R
import app.core.feature.call.callDuration
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.LocalVideoPlayers
import app.core.media.SourceVideo
import app.core.media.TrimWindow
import app.core.media.VideoTrim
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppIconButton
import app.core.ui.components.IconButtonKind
import app.core.ui.components.SheetBody
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import kotlinx.coroutines.delay

/**
 * The trim step for a clip longer than the limit: the chosen part playing as
 * its page will show it (muted, again and again; with animations off, once
 * the play button is pressed), and under it the whole clip as a film with a
 * frame around that part, always [maxMs] long, to move along it. The film
 * runs left to right in every language, as a video's timeline does. TalkBack
 * hears the frame as a slider, «شروع قسمت», with the part's times
 * («از ۰:۰۵ تا ۰:۲۰»).
 */
@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VideoTrimSheet(
    source: Uri,
    video: SourceVideo,
    maxMs: Long,
    onUse: (TrimWindow) -> Unit,
    onDismiss: () -> Unit,
) {
    val t = AppTheme.template
    val language = screenLanguage()
    var fraction by rememberSaveable(source) { mutableFloatStateOf(0f) }
    val window = VideoTrim.window(video.durationMs, maxMs, VideoTrim.startAt(fraction, video.durationMs, maxMs))
    val seconds = Numerals.format((maxMs / 1_000).toInt(), language)
    // Both ends to the nearest second, so that they stay as far apart as the part is long.
    val range = brandString(R.string.edit_video_trim_range, callDuration((window.startMs + 500) / 1_000, language), callDuration((window.endMs + 500) / 1_000, language))
    val size = LocalWindowInfo.current.containerSize
    val film = rememberFilm(source, video, size.width)
    var at by remember(source) { mutableStateOf<Long?>(null) }
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(
            title = brandString(R.string.edit_video_trim_title, seconds),
            body = brandString(R.string.edit_video_trim_body, seconds),
            action = brandString(R.string.edit_video_trim_use),
            onAction = { onUse(window) },
        ) {
            val high = with(LocalDensity.current) { (size.height * TrimLayout.PREVIEW_SHARE).toDp() }.coerceAtMost(TrimLayout.preview)
            TrimPreview(source, window, still = film.firstOrNull(), onAt = { at = it }, modifier = Modifier.align(Alignment.CenterHorizontally).height(high).aspectRatio(TrimLayout.RATIO))
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                FilmStrip(
                    frames = film,
                    share = maxMs.toFloat() / video.durationMs,
                    fraction = fraction,
                    onFraction = { fraction = it },
                    at = { at?.let { it.toFloat() / video.durationMs } },
                    name = brandString(R.string.edit_video_trim_start),
                    said = range,
                    modifier = Modifier.padding(top = TrimLayout.filmTop),
                )
            }
            Text(
                range,
                style = t.type.bodyStrong,
                color = t.colors.text,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(top = TrimLayout.rangeTop).clearAndSetSemantics { },
            )
        }
    }
}

/**
 * The part [window] of [source], muted and cut to the shape of a profile's
 * picture, on one of the app's players (held while the sheet shows and the
 * app is in front, given back after); [onAt] hears where in the clip it is.
 * It plays on its own with animations on; with them off it waits for the
 * play button. Until its first picture, and where the app's players are not
 * provided (previews, tests), [still] stands in.
 */
@OptIn(UnstableApi::class)
@Composable
private fun TrimPreview(source: Uri, window: TrimWindow, still: ImageBitmap?, onAt: (Long?) -> Unit, modifier: Modifier) {
    val t = AppTheme.template
    val players = LocalVideoPlayers.current
    val reduced = LocalReducedMotion.current
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val inFront = lifecycle.isAtLeast(Lifecycle.State.STARTED)
    var playing by rememberSaveable(source) { mutableStateOf(!reduced) }
    var player by remember { mutableStateOf<ExoPlayer?>(null) }
    val part by rememberUpdatedState(window)
    val stand: @Composable () -> Unit = {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            if (still != null) Image(still, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
    }
    Box(modifier.clip(RoundedCornerShape(t.radii.xl)).background(Color.Black)) {
        if (players == null) {
            stand()
            return@Box
        }
        DisposableEffect(players, source, inFront) {
            if (!inFront) return@DisposableEffect onDispose { }
            val owner = Any()
            val held = players.pool.acquire(owner) { player = null }
            held.repeatMode = Player.REPEAT_MODE_OFF
            held.volume = 0f
            held.setMediaItem(MediaItem.fromUri(source))
            held.seekTo(part.startMs)
            held.prepare()
            player = held
            onDispose {
                if (player === held) player = null
                players.pool.release(owner)
            }
        }
        val current = player
        if (current == null) {
            stand()
            return@Box
        }
        LaunchedEffect(current, playing) { current.playWhenReady = playing }
        LaunchedEffect(current, window.startMs) { current.seekTo(window.startMs) }
        // Held inside the part: back to its start once it has played through.
        LaunchedEffect(current) {
            while (true) {
                delay(TrimLayout.CHECK_MS)
                val now = current.currentPosition
                if (now >= part.endMs || now < part.startMs - TrimLayout.SLACK_MS || current.playbackState == Player.STATE_ENDED) {
                    current.seekTo(part.startMs)
                }
                onAt(now)
            }
        }
        ContentFrame(
            player = current,
            modifier = Modifier.fillMaxSize().clearAndSetSemantics { },
            surfaceType = SURFACE_TYPE_TEXTURE_VIEW,
            contentScale = ContentScale.Crop,
            shutter = stand,
        )
        AppIconButton(
            icon = if (playing) AppIcons.Pause else AppIcons.Play,
            contentDescription = brandString(if (playing) R.string.card_video_pause else R.string.card_video_play),
            onClick = { playing = !playing },
            modifier = Modifier.align(Alignment.BottomEnd).padding(TrimLayout.buttonInset),
            kind = IconButtonKind.Glass,
            size = TrimLayout.button,
            iconSize = TrimLayout.buttonIcon,
        )
    }
}

private object TrimLayout {
    /** The preview: a profile picture's shape, as high as this or as this share of the window. */
    val preview = 300.dp
    const val PREVIEW_SHARE = 0.34f
    const val RATIO = 0.75f
    val filmTop = 16.dp
    val rangeTop = 10.dp
    val button = 40.dp
    val buttonIcon = 20.dp
    val buttonInset = 8.dp
    const val CHECK_MS = 40L
    const val SLACK_MS = 250L
}
