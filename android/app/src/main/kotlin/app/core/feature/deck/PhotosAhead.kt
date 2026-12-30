package app.core.feature.deck

import android.content.Context
import app.core.media.ImageLoading
import app.core.media.PhotoUse
import app.core.model.Photo
import app.core.model.ProfileCard
import coil3.annotation.ExperimentalCoilApi
import coil3.decode.BlackholeDecoder
import coil3.request.CachePolicy
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.launch

/** A photo to have before it is looked at: [ready] to draw, or its bytes on the disk only. */
internal data class WantedPhoto(val photo: Photo, val ready: Boolean)

/**
 * What the deck fetches ahead, the most wanted first: the first photo of the
 * next [ahead] cards, then the second one of the card on top (its first is
 * drawn by the card itself). Everything else on these cards comes only over
 * an [unmetered] network and stays on the disk: decoded it would push the
 * photo on screen out of a memory that holds a handful.
 */
internal fun photosAhead(cards: List<ProfileCard>, unmetered: Boolean, ahead: Int = CARDS_AHEAD): List<WantedPhoto> {
    fun ProfileCard.photo(index: Int): Photo? = photos.getOrNull(index)?.takeIf { it.url.isNotBlank() }
    val ready = cards.drop(1).take(ahead).mapNotNull { it.photo(0) } + listOfNotNull(cards.firstOrNull()?.photo(1))
    val rest = if (unmetered) cards.take(ahead + 1).flatMap { card -> card.photos.indices.drop(1).mapNotNull(card::photo) } - ready.toSet() else emptyList()
    return ready.map { WantedPhoto(it, ready = true) } + rest.map { WantedPhoto(it, ready = false) }
}

private const val CARDS_AHEAD = 3

/** Fetches one photo and comes back once it is there, or could not be had. */
fun interface PhotoFetcher {
    suspend fun fetch(photo: Photo, ready: Boolean)

    companion object {
        val None = PhotoFetcher { _, _ -> }
    }
}

/** Through the app's one loader, as a card draws it: a ready photo into its memory, any other as bytes on the disk. */
class CoilPhotoFetcher(context: Context) : PhotoFetcher {
    private val context = context.applicationContext

    @OptIn(ExperimentalCoilApi::class)
    override suspend fun fetch(photo: Photo, ready: Boolean) {
        val request = ImageLoading.request(context, photo, PhotoUse.Screen)
        ImageLoading.loader(context).execute(
            if (ready) request else request.newBuilder().memoryCachePolicy(CachePolicy.DISABLED).decoderFactory(BlackholeDecoder.Factory()).build(),
        )
    }
}

/**
 * Fetches what is wanted ([want]) in its order, a few at a time, so what the
 * reader sees next is never behind what they may never open. Each photo is
 * asked for once: the server signs its address again and again, its path
 * stays.
 */
internal class PhotosAhead(private val fetcher: PhotoFetcher) {
    private val wanted = MutableStateFlow<List<WantedPhoto>>(emptyList())
    private val asked = object : LinkedHashMap<Asked, Unit>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Asked, Unit>?): Boolean = size > REMEMBERED
    }

    fun want(photos: List<WantedPhoto>) {
        wanted.value = photos
    }

    /** Works until it is cancelled. */
    suspend fun run(): Unit = coroutineScope {
        repeat(LANES) {
            launch {
                while (true) {
                    val next = wanted.mapNotNull { photos -> photos.firstOrNull { it.key !in asked } }.first()
                    asked[next.key] = Unit
                    fetcher.fetch(next.photo, next.ready)
                }
            }
        }
    }

    private data class Asked(val path: String, val ready: Boolean)

    private val WantedPhoto.key: Asked get() = Asked(ImageLoading.cacheKey(photo.url), ready)

    private companion object {
        const val LANES = 2
        const val REMEMBERED = 200
    }
}
