package app.core.feature.card

import androidx.annotation.OptIn
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.compose.ContentFrame
import androidx.media3.ui.compose.SURFACE_TYPE_TEXTURE_VIEW
import app.core.R
import app.core.feature.auth.brandPlural
import app.core.i18n.brandString
import app.core.media.LocalUnmeteredNetwork
import app.core.media.LocalVideoPlayers
import app.core.media.PhotoImage
import app.core.media.VideoCacheKey
import app.core.media.rememberUnmetered
import app.core.media.videoAutoplays
import app.core.model.CardVideo
import app.core.model.Photo
import app.core.model.ProfileCard
import app.core.ui.components.AppIconButton
import app.core.ui.components.IconButtonKind
import app.core.ui.icons.AppIcons
import app.core.ui.theme.LocalReducedMotion

/** One item of a card's media pager. */
sealed interface CardMedia {
    /** The card's photo number [index] (0-based among the photos). */
    data class Picture(val index: Int, val photo: Photo) : CardMedia

    data class Clip(val video: CardVideo) : CardMedia
}

/**
 * A card's pager: the first photo, then the video, then the other photos.
 * Without a video, the photos alone, as before.
 */
fun cardMedia(photos: List<Photo>, video: CardVideo?): List<CardMedia> {
    val pictures = photos.mapIndexed { index, photo -> CardMedia.Picture(index, photo) }
    if (video == null || video.url.isBlank()) return pictures
    return buildList {
        pictures.firstOrNull()?.let(::add)
        add(CardMedia.Clip(video))
        addAll(pictures.drop(1))
    }
}

fun ProfileCard.media(): List<CardMedia> = cardMedia(photos, video)

/** The clip's length in whole seconds, rounded, at least one; null when the server gave none. */
fun videoSeconds(durationMs: Long): Int? = if (durationMs <= 0) null else ((durationMs + 500) / 1000).coerceAtLeast(1).toInt()

/** What TalkBack hears for the video item: "Video, N seconds". */
@Composable
fun videoLabel(video: CardVideo, number: (Int) -> String): String {
    val seconds = videoSeconds(video.durationMs) ?: return brandString(R.string.card_video_plain)
    return brandPlural(R.plurals.card_video, seconds, number(seconds))
}

/**
 * One card's video: whether the person asked for it, paused it or turned
 * its sound on (for this card only), and the player it holds while it
 * plays.
 */
@Stable
class CardVideoState(val video: CardVideo) {
    /** Asked for by a tap (or TalkBack's action): it plays even where it would not start on its own. */
    var requested by mutableStateOf(false)
        private set
    var paused by mutableStateOf(false)
        private set
    var soundOn by mutableStateOf(false)
        private set

    /** Its player went to another video, or playback failed: the poster, until a tap. */
    var stopped by mutableStateOf(false)
        internal set

    internal var exoPlayer by mutableStateOf<ExoPlayer?>(null)

    val player: Player? get() = exoPlayer

    fun play() {
        requested = true
        paused = false
        stopped = false
    }

    fun pause() {
        paused = true
        requested = false
    }

    /** Sound on or off; turning it on also plays. */
    fun toggleSound() {
        soundOn = !soundOn
        if (soundOn) play()
    }

    /** Whether it plays now: on screen ([visible]) and either starting on its own ([autoplay]) or asked for. */
    fun plays(visible: Boolean, autoplay: Boolean): Boolean = visible && !stopped && !paused && (autoplay || requested)
}

@Composable
fun rememberCardVideoState(key: Any, video: CardVideo): CardVideoState = remember(key, video.url) { CardVideoState(video) }

/** Whether a video starts on its own here and now ([videoAutoplays]). */
@Composable
fun rememberVideoAutoplay(): Boolean {
    val forced = LocalUnmeteredNetwork.current
    val unmetered = if (forced != null) forced else rememberUnmetered()
    return videoAutoplays(unmetered, animationsOn = !LocalReducedMotion.current)
}

/**
 * Holds a player for [state] while it plays ([CardVideoState.plays], the
 * app in the foreground) and gives it back the moment it does not. Without
 * the app's players (previews, tests) nothing plays and the poster stays.
 */
@OptIn(UnstableApi::class)
@Composable
fun CardVideoPlayback(state: CardVideoState, visible: Boolean, autoplay: Boolean) {
    val players = LocalVideoPlayers.current ?: return
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val plays = state.plays(visible && lifecycle.isAtLeast(Lifecycle.State.STARTED), autoplay)
    DisposableEffect(state, players, plays) {
        if (!plays) return@DisposableEffect onDispose { }
        val player = players.pool.acquire(state) {
            state.exoPlayer = null
            state.stopped = true
        }
        val listener = cardPlaybackListener(state, player)
        player.addListener(listener)
        val url = state.video.url
        player.setMediaItem(MediaItem.Builder().setUri(url).setCustomCacheKey(VideoCacheKey.of(url)).build())
        applySound(player, state.soundOn)
        player.prepare()
        player.playWhenReady = true
        state.exoPlayer = player
        onDispose {
            player.removeListener(listener)
            if (state.exoPlayer === player) state.exoPlayer = null
            players.pool.release(state)
        }
    }
    val held = state.exoPlayer
    LaunchedEffect(held, state.soundOn) { held?.let { applySound(it, state.soundOn) } }
}

/**
 * What [player] tells [state] while it holds it: a failure shows the poster
 * until a tap; a pause the player made on its own (headphones coming out,
 * another app taking the sound) shows as paused, with the play button.
 */
internal fun cardPlaybackListener(state: CardVideoState, player: ExoPlayer): Player.Listener = object : Player.Listener {
    override fun onPlayerError(error: PlaybackException) {
        state.stopped = true
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (!playWhenReady && reason != Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST && state.exoPlayer === player) state.pause()
    }
}

private val movie: AudioAttributes by lazy {
    AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build()
}

/**
 * Muted: no sound, no audio focus (what else plays goes on) and headphones
 * coming out change nothing. Sound on takes the focus and pauses when the
 * headphones come out.
 */
private fun applySound(player: ExoPlayer, on: Boolean) {
    player.setAudioAttributes(movie, on)
    player.setHandleAudioBecomingNoisy(on)
    player.volume = if (on) 1f else 0f
}

/** The poster, then the playing video over it once its first frame is drawn. */
@OptIn(UnstableApi::class)
@Composable
fun CardVideoFrame(state: CardVideoState, modifier: Modifier = Modifier, alignment: Alignment = Alignment.Center) {
    val video = state.video
    val poster = remember(video.posterUrl, video.blurhash, video.w, video.h) { posterOf(video) }
    Box(modifier.clipToBounds(), contentAlignment = Alignment.Center) {
        val player = state.player
        if (player != null) {
            ContentFrame(
                player = player,
                modifier = Modifier.fillMaxSize(),
                surfaceType = SURFACE_TYPE_TEXTURE_VIEW,
                contentScale = ContentScale.Crop,
                keepContentOnReset = false,
            ) {
                PhotoImage(poster, contentDescription = null, alignment = alignment, modifier = Modifier.fillMaxSize())
            }
        } else {
            PhotoImage(poster, contentDescription = null, alignment = alignment, modifier = Modifier.fillMaxSize())
        }
    }
}

/** TalkBack's actions on the video's page: play or pause, and sound on or off. */
@Composable
fun videoActions(state: CardVideoState, playing: Boolean): List<CustomAccessibilityAction> {
    val play = brandString(R.string.card_video_play)
    val pause = brandString(R.string.card_video_pause)
    val soundOn = brandString(R.string.card_video_sound_on)
    val soundOff = brandString(R.string.card_video_sound_off)
    return listOf(
        if (playing) CustomAccessibilityAction(pause) { state.pause(); true } else CustomAccessibilityAction(play) { state.play(); true },
        CustomAccessibilityAction(if (state.soundOn) soundOff else soundOn) { state.toggleSound(); true },
    )
}

/** The poster as a photo, for the image loader (its cache key drops the query too). */
fun posterOf(video: CardVideo): Photo = Photo(id = "video-poster", w = video.w, h = video.h, blurhash = video.blurhash.orEmpty(), url = video.posterUrl)

/**
 * Over the video: the speaker ([VideoLayout.speaker], at the top end,
 * [top] from the top) and, while it is not playing, the play button in the
 * middle. Both are buttons TalkBack names.
 */
@Composable
fun BoxScope.CardVideoControls(state: CardVideoState, playing: Boolean, top: Dp) {
    CardVideoPlayButton(state, playing)
    CardVideoSoundButton(state, Modifier.align(Alignment.TopEnd).padding(top = top, end = VideoLayout.edge))
}

/** The play button in the middle of the video, while it is not playing. */
@Composable
fun BoxScope.CardVideoPlayButton(state: CardVideoState, playing: Boolean) {
    if (playing) return
    AppIconButton(
        icon = AppIcons.Play,
        contentDescription = brandString(R.string.card_video_play),
        onClick = state::play,
        modifier = Modifier.align(Alignment.Center),
        kind = IconButtonKind.Glass,
        size = VideoLayout.play,
        iconSize = VideoLayout.playIcon,
    )
}

/** The speaker: sound on or off for this video, said as what a tap does. */
@Composable
fun CardVideoSoundButton(state: CardVideoState, modifier: Modifier = Modifier) {
    AppIconButton(
        icon = if (state.soundOn) AppIcons.Speaker else AppIcons.SpeakerOff,
        contentDescription = brandString(if (state.soundOn) R.string.card_video_sound_off else R.string.card_video_sound_on),
        onClick = state::toggleSound,
        modifier = modifier,
        kind = IconButtonKind.Glass,
        size = VideoLayout.speaker,
        iconSize = VideoLayout.speakerIcon,
    )
}

object VideoLayout {
    val speaker = 48.dp
    val speakerIcon = 22.dp
    val play = 64.dp
    val playIcon = 28.dp
    val edge = 12.dp

    /** The speaker's distance under the story bars. */
    val belowStories = 14.dp

    /** The speaker's distance above the name on a photo edge to edge (bleed), clear of the deck's header. */
    val aboveInfo = 8.dp
}
