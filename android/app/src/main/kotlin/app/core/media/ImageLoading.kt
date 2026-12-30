package app.core.media

import android.app.ActivityManager
import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import app.core.model.Photo
import app.core.net.ApiHosts
import app.core.ui.theme.LocalReducedMotion
import coil3.ImageLoader
import coil3.compose.AsyncImage
import coil3.disk.DiskCache
import coil3.gif.AnimatedImageDecoder
import coil3.gif.GifDecoder
import coil3.memory.MemoryCache
import coil3.network.HttpException
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.ImageRequest
import coil3.request.crossfade
import coil3.size.Size
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okio.Path.Companion.toOkioPath
import java.io.IOException

/**
 * The app's one image loader (Coil): a memory cache sized to the phone, a
 * 256 MB disk cache, and photos fetched on a client of their own, with no API
 * header or session on it (photo URLs are signed CDN links).
 *
 * Cache keys are the URL without its query: the signature in the query
 * changes every time the server signs the link again, the path (photo id,
 * blob version, size) does not. A photo seen yesterday is therefore read from
 * disk today, not downloaded again.
 *
 * The server keeps every photo 1080, 640 and 320 pixels wide; which one is
 * fetched follows from where it is drawn ([PhotoUse], [variant]), so a face
 * in a list costs a tenth of what the open profile does.
 */
object ImageLoading {

    /** A fixed neutral folder name under the app's cache directory. */
    private const val DISK_FOLDER = "images"
    private const val DISK_BYTES = 256L * 1024 * 1024
    private const val MEMORY_SHARE = 0.20

    @Volatile private var loader: ImageLoader? = null

    /** The API hosts the panel's pictures come from ([LibraryPicture]), set by the graph and read at the first such picture. */
    @Volatile var hosts: (() -> ApiHosts)? = null

    fun loader(context: Context): ImageLoader =
        loader ?: synchronized(this) {
            loader ?: build(context.applicationContext).also { loader = it }
        }

    private fun build(context: Context): ImageLoader {
        val client = OkHttpClient.Builder().build()
        return ImageLoader.Builder(context)
            .components {
                add(LibraryPictureKeyer)
                add(LibraryPictureFetcher.Factory { hosts?.invoke() })
                add(OkHttpNetworkFetcherFactory(callFactory = { client }))
                // Animated WebP and GIF (chat GIFs). Below Android 9 a WebP decodes as its first frame.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) add(AnimatedImageDecoder.Factory()) else add(GifDecoder.Factory())
            }
            .memoryCache { MemoryCache.Builder().maxSizePercent(context, MEMORY_SHARE).build() }
            .diskCache {
                DiskCache.Builder()
                    .directory(context.cacheDir.resolve(DISK_FOLDER).toOkioPath())
                    .maxSizeBytes(DISK_BYTES)
                    .build()
            }
            .build()
    }

    private val _networkBack = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    /** The phone has a network again: photos that failed are asked for once more. */
    val networkBack: SharedFlow<Unit> = _networkBack.asSharedFlow()

    fun online() {
        _networkBack.tryEmit(Unit)
    }

    /** The cache key of a photo URL: its path, never its signature. */
    fun cacheKey(url: String): String = url.substringBefore('?')

    /** The narrowest link of [photo] that still looks sharp where it is drawn. */
    fun variant(context: Context, photo: Photo, use: PhotoUse): String {
        val screen = context.resources.displayMetrics.let { minOf(it.widthPixels, it.heightPixels) }
        return variant(photo, use, screen, lowMemory(context))
    }

    internal fun variant(photo: Photo, use: PhotoUse, screenPx: Int, lowMemory: Boolean): String {
        // A little under the drawn width: nobody sees the last few percent.
        val needed = screenPx * use.share * SHARP_ENOUGH
        val widest = if (lowMemory) SMALL_PX else FULL_PX
        return when {
            needed <= THUMB_PX && photo.thumb != null -> photo.thumb
            (needed <= SMALL_PX || widest == SMALL_PX) && photo.small != null -> photo.small
            else -> photo.url
        }
    }

    @Volatile private var lowMemory: Boolean? = null

    private fun lowMemory(context: Context): Boolean =
        lowMemory ?: (context.getSystemService(ActivityManager::class.java)?.isLowRamDevice == true).also { lowMemory = it }

    /** The request for [photo] where it is drawn; until it is there, a smaller copy already in memory stands in. */
    fun request(context: Context, photo: Photo, use: PhotoUse, crossfade: Boolean = false): ImageRequest {
        val url = variant(context, photo, use)
        val stand = listOfNotNull(photo.small, photo.thumb).firstOrNull { it != url && inMemory(context, it) }
        return request(context, url, crossfade).let { if (stand == null) it else it.newBuilder().placeholderMemoryCacheKey(cacheKey(stand)).build() }
    }

    private fun inMemory(context: Context, url: String): Boolean = loader(context).memoryCache?.get(MemoryCache.Key(cacheKey(url))) != null

    /**
     * The request for [url]. The size is the variant the URL names (the
     * server picks 320, 640 or 1080), decoded as is, so a preloaded copy and
     * the one a card draws are the same memory-cache entry.
     */
    fun request(context: Context, url: String, crossfade: Boolean = false): ImageRequest {
        val key = cacheKey(url)
        return ImageRequest.Builder(context)
            .data(url)
            .memoryCacheKey(key)
            .diskCacheKey(key)
            .size(Size.ORIGINAL)
            .crossfade(crossfade)
            .build()
    }
}

/** The widths the server keeps every photo in. */
private const val FULL_PX = 1080
private const val SMALL_PX = 640
private const val THUMB_PX = 320
private const val SHARP_ENOUGH = 0.85f

/** Where a photo is drawn, as the share of the screen's width it takes. */
enum class PhotoUse(internal val share: Float) {
    /** From edge to edge: a card, an open profile. */
    Screen(1f),

    /** Half the screen at most: a grid's tile, a row's portrait. */
    Tile(0.5f),

    /** A face in a circle. */
    Face(0.25f),
}

/**
 * Fetches photos before they are on screen (as wide as it), so the next card
 * never shows a placeholder for long. Remembers what it already asked for (a
 * bounded set), so calling it on every state change costs nothing.
 */
fun interface PhotoPreloader {
    fun preload(photos: List<Photo>)

    companion object {
        val None = PhotoPreloader { }
    }
}

class CoilPhotoPreloader(context: Context) : PhotoPreloader {
    private val context = context.applicationContext
    private val asked = object : LinkedHashMap<String, Unit>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Unit>?): Boolean = size > MAX_REMEMBERED
    }

    override fun preload(photos: List<Photo>) {
        if (photos.isEmpty()) return
        val loader = ImageLoading.loader(context)
        synchronized(asked) {
            for (photo in photos) {
                val url = ImageLoading.variant(context, photo, PhotoUse.Screen)
                val key = ImageLoading.cacheKey(url)
                if (asked.containsKey(key)) continue
                asked[key] = Unit
                loader.enqueue(ImageLoading.request(context, url))
            }
        }
    }

    private companion object {
        const val MAX_REMEMBERED = 200
    }
}

/**
 * Whether composables fetch photos over the network. Off in previews and in
 * screen tests, which then show the BlurHash placeholders only.
 */
val LocalRemoteImages = staticCompositionLocalOf { true }

/** How long a photo that got no answer waits before it is asked for again; after the last, for the network. */
private val RETRY_AFTER_MS = longArrayOf(1_000, 3_000, 8_000)

/** No answer, or a server that is away for a moment; a link that is gone stays gone. */
private fun mayComeLater(error: Throwable): Boolean = error is IOException || (error is HttpException && (error.response.code >= 500 || error.response.code == 429))

private val placeholders = LruCache<String, ImageBitmap>(96)

/** A BlurHash as a small bitmap, decoded once per hash (cached), or null when the hash is invalid. */
fun blurHashBitmap(hash: String): ImageBitmap? {
    if (hash.isEmpty()) return null
    placeholders.get(hash)?.let { return it }
    val pixels = BlurHash.decode(hash, PLACEHOLDER_W, PLACEHOLDER_H) ?: return null
    val bitmap = Bitmap.createBitmap(pixels, PLACEHOLDER_W, PLACEHOLDER_H, Bitmap.Config.ARGB_8888).asImageBitmap()
    placeholders.put(hash, bitmap)
    return bitmap
}

private const val PLACEHOLDER_W = 32
private const val PLACEHOLDER_H = 40

/** A BlurHash filling its bounds (cropped), or a flat surface colour when the hash is missing or invalid. */
@Composable
fun BlurHashImage(hash: String?, modifier: Modifier = Modifier) {
    val bitmap = remember(hash) { hash?.let(::blurHashBitmap) }
    if (bitmap == null) {
        Box(modifier.background(MaterialTheme.colorScheme.surfaceContainerHighest))
    } else {
        Image(
            bitmap = bitmap,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            filterQuality = FilterQuality.Low,
            modifier = modifier,
        )
    }
}

/**
 * A photo: its BlurHash at once, the image over it as soon as it is in a
 * cache or arrives (crossfaded, unless the system asks for less motion).
 *
 * [use] says where it is drawn, and so how wide a copy is fetched. One that
 * got no answer is asked for again a few times, and whenever the phone has a
 * network again.
 *
 * [blurredOnly] draws the placeholder and never fetches the image: the free
 * plan's view of who liked them. [placeholder] stands in for a missing or
 * undecodable BlurHash (under the image while it loads or when it fails);
 * without one that is a flat surface colour.
 */
@Composable
fun PhotoImage(
    photo: Photo?,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    blurredOnly: Boolean = false,
    scrim: Color = Color.Transparent,
    alignment: Alignment = Alignment.Center,
    use: PhotoUse = PhotoUse.Screen,
    placeholder: (@Composable BoxScope.() -> Unit)? = null,
) {
    val remote = LocalRemoteImages.current && !LocalInspectionMode.current && !blurredOnly
    val reduced = LocalReducedMotion.current
    val context = LocalContext.current
    Box(modifier) {
        val hash = photo?.blurhash
        val decoded = remember(hash) { hash?.let(::blurHashBitmap) }
        if (decoded == null && placeholder != null) placeholder() else BlurHashImage(hash, Modifier.fillMaxSize())
        if (remote && photo != null && photo.url.isNotBlank()) {
            val request = remember(photo.url, use, reduced) { ImageLoading.request(context, photo, use, crossfade = !reduced) }
            var tries by remember(photo.url) { mutableIntStateOf(0) }
            var failed by remember(photo.url) { mutableStateOf(false) }
            key(tries) {
                AsyncImage(
                    model = request,
                    contentDescription = contentDescription,
                    imageLoader = ImageLoading.loader(context),
                    contentScale = ContentScale.Crop,
                    alignment = alignment,
                    onSuccess = { failed = false },
                    onError = { failed = mayComeLater(it.result.throwable) },
                    modifier = Modifier.fillMaxSize(),
                )
            }
            if (failed) {
                LaunchedEffect(photo.url, tries) {
                    val wait = RETRY_AFTER_MS.getOrNull(tries)
                    if (wait == null) ImageLoading.networkBack.first() else withTimeoutOrNull(wait) { ImageLoading.networkBack.first() }
                    failed = false
                    tries++
                }
            }
        }
        if (scrim != Color.Transparent) Box(Modifier.fillMaxSize().background(scrim))
    }
}
