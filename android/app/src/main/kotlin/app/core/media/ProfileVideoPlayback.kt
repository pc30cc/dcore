package app.core.media

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.annotation.MainThread
import androidx.annotation.OptIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.getSystemService
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.CacheKeyFactory
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.RenderersFactory
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.MediaCodecAudioRenderer
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.video.MediaCodecVideoRenderer
import java.io.File

/**
 * Whether a card's video starts on its own: only on an unmetered network
 * and with the system's animations on. Otherwise the poster shows with a
 * play button, and a tap plays.
 */
fun videoAutoplays(unmetered: Boolean, animationsOn: Boolean): Boolean = unmetered && animationsOn

/**
 * The disk cache's key of a video link: its path without the query. The
 * signature in the query changes each time the server signs the link again;
 * the path names one file that never changes (a new upload has a new id),
 * so a re-signed link is read from the cache.
 */
@OptIn(UnstableApi::class)
object VideoCacheKey {
    fun of(url: String): String = url.substringBefore('?').substringBefore('#')

    val factory: CacheKeyFactory = CacheKeyFactory { spec -> spec.key ?: of(spec.uri.toString()) }
}

/**
 * At most [max] players alive at once, each held by one owner (a video on
 * screen). Asking for one when all are held takes the oldest from its owner
 * ([acquire]'s `onEvicted` tells it, and it shows its poster again); an
 * owner leaving the screen releases its player at once. Main thread only,
 * like the players themselves.
 */
class VideoPlayerPool<P : Any>(
    private val max: Int,
    private val create: () -> P,
    private val destroy: (P) -> Unit,
) {
    private class Lease<P>(val owner: Any, val player: P, val onEvicted: () -> Unit)

    private val leases = ArrayDeque<Lease<P>>()

    /** How many players are alive now. */
    val alive: Int get() = leases.size

    /** [owner]'s player: the one it holds, or a new one (the oldest lease goes first when all are taken). */
    @MainThread
    fun acquire(owner: Any, onEvicted: () -> Unit): P {
        leases.firstOrNull { it.owner === owner }?.let { return it.player }
        while (leases.size >= max) {
            val oldest = leases.removeFirst()
            destroy(oldest.player)
            oldest.onEvicted()
        }
        return create().also { leases.addLast(Lease(owner, it, onEvicted)) }
    }

    /** [owner] no longer shows its video: its player is released. */
    @MainThread
    fun release(owner: Any) {
        val lease = leases.firstOrNull { it.owner === owner } ?: return
        leases.remove(lease)
        destroy(lease.player)
    }

    /** Every player released (the app went to the background). */
    @MainThread
    fun releaseAll() {
        while (leases.isNotEmpty()) {
            val lease = leases.removeFirst()
            destroy(lease.player)
            lease.onEvicted()
        }
    }

    fun holds(owner: Any): Boolean = leases.any { it.owner === owner }
}

/**
 * The profile videos' players and their disk cache (LRU, [CACHE_BYTES]) in
 * [cacheDir], keyed by [VideoCacheKey]. Video links are signed CDN links: they
 * are fetched with no API header or session. A clip on the phone (`content:`
 * or `file:`, the editor's trim step) is read in place, past the cache.
 */
@OptIn(UnstableApi::class)
class ProfileVideoPlayers(context: Context, private val cacheDir: File) {
    private val context = context.applicationContext

    private val cache: SimpleCache by lazy {
        SimpleCache(cacheDir, LeastRecentlyUsedCacheEvictor(CACHE_BYTES), StandaloneDatabaseProvider(this.context))
    }

    private val sources: CacheDataSource.Factory by lazy {
        CacheDataSource.Factory()
            .setCache(cache)
            .setCacheKeyFactory(VideoCacheKey.factory)
            .setUpstreamDataSourceFactory(
                DefaultHttpDataSource.Factory()
                    .setConnectTimeoutMs(TIMEOUT_MS)
                    .setReadTimeoutMs(TIMEOUT_MS)
                    .setAllowCrossProtocolRedirects(false),
            )
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
    }

    val pool: VideoPlayerPool<ExoPlayer> = VideoPlayerPool(MAX_PLAYERS, ::build) { it.release() }

    private fun build(): ExoPlayer =
        ExoPlayer.Builder(context, videoAudioRenderers(context), ProgressiveMediaSource.Factory(DefaultDataSource.Factory(context, sources)))
            .build()
            .apply {
                repeatMode = Player.REPEAT_MODE_ONE
                volume = 0f
                setVideoScalingMode(C.VIDEO_SCALING_MODE_SCALE_TO_FIT_WITH_CROPPING)
            }

    companion object {
        /** Two: the card in front and an open profile. */
        const val MAX_PLAYERS = 2
        const val CACHE_BYTES = 50L * 1024 * 1024
        private const val TIMEOUT_MS = 15_000

        /** The cache folder's name under the app's cache directory. */
        const val FOLDER = "videos"
    }
}

/**
 * The players' renderers: MediaCodec video and audio, with the defaults
 * DefaultRenderersFactory gives them. The profile videos carry no text,
 * metadata or image tracks; leaving that factory unreferenced (no
 * `ExoPlayer.Builder(Context)`) lets R8 drop its other renderers and its
 * extension lookups.
 */
@OptIn(UnstableApi::class)
fun videoAudioRenderers(context: Context): RenderersFactory {
    val app = context.applicationContext
    return RenderersFactory { handler, video, audio, _, _ ->
        arrayOf(
            MediaCodecVideoRenderer.Builder(app)
                .setMediaCodecSelector(MediaCodecSelector.DEFAULT)
                .setAllowedJoiningTimeMs(VIDEO_JOINING_MS)
                .setEventHandler(handler)
                .setEventListener(video)
                .setMaxDroppedFramesToNotify(DROPPED_FRAMES_TO_NOTIFY)
                .build(),
            MediaCodecAudioRenderer(app, MediaCodecSelector.DEFAULT, handler, audio, DefaultAudioSink.Builder(app).build()),
        )
    }
}

private const val VIDEO_JOINING_MS = 5_000L
private const val DROPPED_FRAMES_TO_NOTIFY = 50

/** The app's video players; null where nothing plays (previews, tests): the poster shows. */
val LocalVideoPlayers = staticCompositionLocalOf<ProfileVideoPlayers?> { null }

/** Whether the network counts as unmetered; null follows the phone's own network ([rememberUnmetered]). */
val LocalUnmeteredNetwork = staticCompositionLocalOf<Boolean?> { null }

/** Whether the phone's network is unmetered now (Wi-Fi, mostly), following changes while shown. */
@Composable
fun rememberUnmetered(): Boolean {
    val context = LocalContext.current
    val connectivity = remember(context) { context.getSystemService<ConnectivityManager>() }
    var unmetered by remember(connectivity) { mutableStateOf(connectivity?.let { runCatching { !it.isActiveNetworkMetered }.getOrDefault(false) } ?: false) }
    DisposableEffect(connectivity) {
        val manager = connectivity ?: return@DisposableEffect onDispose { }
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                unmetered = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
            }

            override fun onLost(network: Network) {
                unmetered = false
            }
        }
        val registered = runCatching { manager.registerDefaultNetworkCallback(callback) }.isSuccess
        onDispose { if (registered) runCatching { manager.unregisterNetworkCallback(callback) } }
    }
    return unmetered
}
