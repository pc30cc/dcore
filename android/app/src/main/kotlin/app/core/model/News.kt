@file:UseSerializers(InstantSerializer::class)

package app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import java.time.Instant

// News without Google: the pushes Firebase could not bring, asked for now and
// then or over one quiet connection. The same pushes, with the same ids.

/** `config.news`. */
@Serializable
data class NewsConfig(
    /** The phone may ask for its news. */
    val enabled: Boolean = false,
    /** How often it asks from the background (15 to 720 minutes). */
    val checkMinutes: Int = 15,
    /** It may also keep the quiet connection. Always false while [enabled] is. */
    val live: Boolean = false,
)

/**
 * How this phone wants its news ([DeviceUpdate.news]). From the moment a phone
 * says [Checks] or [Live], Google's pushes to it are data only: a build that
 * sends one of the two has to draw every push itself, unknown types included.
 */
@Serializable(with = NewsMode.Serializer::class)
enum class NewsMode(override val wire: String) : WireEnum {
    None("none"), Checks("checks"), Live("live"), Unknown("");

    internal object Serializer : WireEnumSerializer<NewsMode>("NewsMode", NewsMode.entries.toTypedArray(), NewsMode.Unknown)
}

/** `GET /v1/devices/current/news`: what waits for this phone, the oldest first. */
@Serializable
data class NewsPage(
    /** The server's clock: what an item's [NewsItem.expiresAt] is compared with, never the phone's. */
    val now: Instant,
    val nextCheckSeconds: Long = DEFAULT_CHECK_SECONDS,
    val items: List<NewsItem> = emptyList(),
) {
    companion object {
        const val DEFAULT_CHECK_SECONDS = 900L
    }
}

/** One push that waited: [data] is the map Google would have brought ([PushData.parse] reads it). */
@Serializable
data class NewsItem(
    /** The push's own id, the same by both ways: what a phone shows is shown once. */
    val id: Id,
    val sentAt: Instant,
    val expiresAt: Instant,
    val data: Map<String, String> = emptyMap(),
)

/** `POST /v1/devices/current/news/token`: a connection that opens [channel] and nothing else. */
@Serializable
data class NewsToken(
    val wsUrl: String,
    val token: String,
    val expiresAt: Instant,
    val channel: String,
) {
    // A credential: never in a log line.
    override fun toString(): String = "NewsToken(wsUrl=$wsUrl, token=…, expiresAt=$expiresAt)"
}

internal object NewsConfigSerializer : LenientOr<NewsConfig>(NewsConfig.serializer(), NewsConfig())
