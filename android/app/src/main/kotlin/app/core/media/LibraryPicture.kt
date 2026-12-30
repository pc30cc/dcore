package app.core.media

import android.content.Context
import androidx.compose.runtime.Immutable
import app.core.net.ApiHosts
import coil3.ImageLoader
import coil3.fetch.FetchResult
import coil3.fetch.Fetcher
import coil3.key.Keyer
import coil3.request.ImageRequest
import coil3.request.Options
import coil3.request.crossfade
import coil3.size.Size
import coil3.toUri
import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException

/**
 * A picture the panel put into the app, by its path on the API
 * (`/v1/pictures/<hash>.webp`): it comes from whichever API host answers,
 * and is kept under its path, which names its content, so it is fetched once.
 */
@Immutable
data class LibraryPicture(val path: String) {
    companion object {
        private val PATH = Regex("/v1/pictures/[0-9a-f]{32}\\.webp")

        /** Null for anything that is not a path of the library: an address of somewhere else is never fetched. */
        fun of(path: String?): LibraryPicture? = path?.takeIf(PATH::matches)?.let(::LibraryPicture)
    }
}

/** The request for [picture], decoded once at the size the library keeps it in. */
fun ImageLoading.request(context: Context, picture: LibraryPicture, crossfade: Boolean = false): ImageRequest =
    ImageRequest.Builder(context)
        .data(picture)
        .diskCacheKey(picture.path)
        .size(Size.ORIGINAL)
        .crossfade(crossfade)
        .build()

internal object LibraryPictureKeyer : Keyer<LibraryPicture> {
    override fun key(data: LibraryPicture, options: Options): String = data.path
}

/** Asks one API host after another, best first, as the app's own requests do. */
internal class LibraryPictureFetcher(
    private val picture: LibraryPicture,
    private val options: Options,
    private val loader: ImageLoader,
    private val hosts: ApiHosts,
) : Fetcher {
    override suspend fun fetch(): FetchResult? {
        var failure: Exception? = null
        for (base in hosts.candidates()) {
            try {
                return loader.components.newFetcher((base + picture.path).toUri(), options, loader)?.first?.fetch()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failure = e
            }
        }
        throw failure ?: IOException("no API host")
    }

    class Factory(private val hosts: () -> ApiHosts?) : Fetcher.Factory<LibraryPicture> {
        override fun create(data: LibraryPicture, options: Options, imageLoader: ImageLoader): Fetcher? =
            hosts()?.let { LibraryPictureFetcher(data, options, imageLoader, it) }
    }
}
