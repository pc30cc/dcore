package app.core.net

import app.core.model.ProfileLinks
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * `PATCH /v1/me/profile`'s `links` in the sample backend, reduced as the
 * server reduces them: Instagram to a lower-case handle, Spotify to
 * `<type>:<id>`. A value it cannot reduce names its key in [Invalid].
 */
internal object SampleLinks {

    class Invalid(val key: String) : IllegalArgumentException(key)

    private val INSTAGRAM_URL = Regex("^(?:https?://)?(?:www\\.|m\\.)?instagram\\.com/([^/?#]+)/?(?:[?#].*)?$", RegexOption.IGNORE_CASE)
    private val INSTAGRAM_RESERVED = setOf("p", "reel", "reels", "stories", "explore", "accounts")
    private val SPOTIFY_URL = Regex("^(?:https?://)?open\\.spotify\\.com/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?([a-z]+)/([^/?#]+)/?(?:[?#].*)?$", RegexOption.IGNORE_CASE)
    private val SPOTIFY_URI = Regex("^spotify:([a-z]+):([^:]+)$")
    private const val RAW_MAX = 300

    /** [current] after [patch]: a key set to null removes that link, an absent key keeps it. */
    fun apply(current: ProfileLinks?, patch: JsonObject): ProfileLinks? {
        var next = current ?: ProfileLinks()
        patch["instagram"]?.let { value -> next = next.copy(instagram = if (value is JsonNull) null else instagram(text(value, "instagram"))) }
        patch["spotify"]?.let { value -> next = next.copy(spotify = if (value is JsonNull) null else spotify(text(value, "spotify"))) }
        return next.takeIf { it.instagram != null || it.spotify != null }
    }

    private fun text(value: Any, key: String): String =
        (value as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.takeIf { it.length in 1..RAW_MAX } ?: throw Invalid(key)

    fun instagram(raw: String): String {
        val handle = INSTAGRAM_URL.matchEntire(raw)?.groupValues?.get(1)?.takeUnless { it.lowercase() in INSTAGRAM_RESERVED }
            ?: raw.removePrefix("@")
        return handle.lowercase().takeIf(ProfileLinks::isHandle) ?: throw Invalid("instagram")
    }

    fun spotify(raw: String): String {
        val (type, id) = (SPOTIFY_URL.matchEntire(raw) ?: SPOTIFY_URI.matchEntire(raw))?.destructured ?: throw Invalid("spotify")
        val value = "${type.lowercase()}:$id"
        return value.takeIf { ProfileLinks(spotify = it).spotifyUrl != null } ?: throw Invalid("spotify")
    }
}
