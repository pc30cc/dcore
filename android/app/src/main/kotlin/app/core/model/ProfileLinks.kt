package app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * A person's Instagram and Spotify, shown only to the people they have a
 * conversation with. The server keeps them reduced: [instagram] a handle in
 * lower case, [spotify] `<kind>:<id>`. Anything else this build would draw is
 * left out, so no address it builds can point anywhere else.
 */
@Serializable
data class ProfileLinks(
    val instagram: String? = null,
    val spotify: String? = null,
) {
    /** `https://instagram.com/<handle>`, or null for none or a value the server would not keep. */
    val instagramUrl: String? get() = instagram?.takeIf(::isHandle)?.let { "https://instagram.com/$it" }

    /** What the Spotify link is (a song, an artist…), or null for none or a value this build cannot name. */
    val spotifyKind: SpotifyKind? get() = spotifyParts()?.first

    /** `https://open.spotify.com/<kind>/<id>`, or null. */
    val spotifyUrl: String? get() = spotifyParts()?.let { (kind, id) -> "https://open.spotify.com/${kind.wire}/$id" }

    /** Nothing this build would show. */
    val isEmpty: Boolean get() = instagramUrl == null && spotifyUrl == null

    private fun spotifyParts(): Pair<SpotifyKind, String>? {
        val value = spotify ?: return null
        val kind = SpotifyKind.entries.firstOrNull { value.startsWith("${it.wire}:") } ?: return null
        val id = value.substring(kind.wire.length + 1)
        val ok = if (kind == SpotifyKind.User) USER_ID.matches(id) else BASE62_ID.matches(id)
        return if (ok) kind to id else null
    }

    companion object {
        private val HANDLE = Regex("^[a-z0-9._]{1,30}$")
        private val USER_ID = Regex("^[A-Za-z0-9._-]{1,64}$")
        private val BASE62_ID = Regex("^[A-Za-z0-9]{22}$")

        /** A handle the server would keep: no dot at either end, no two in a row. */
        fun isHandle(handle: String): Boolean =
            HANDLE.matches(handle) && !handle.startsWith('.') && !handle.endsWith('.') && ".." !in handle

        /**
         * `PATCH /v1/me/profile`'s `links`: [instagram] and [spotify] as typed
         * (the server reduces them), blank removing one; null leaves it as it is.
         */
        fun patch(instagram: String? = null, spotify: String? = null): JsonObject = JsonObject(
            buildMap {
                instagram?.let { put("instagram", it.trim().ifEmpty { null }?.let(::JsonPrimitive) ?: JsonNull) }
                spotify?.let { put("spotify", it.trim().ifEmpty { null }?.let(::JsonPrimitive) ?: JsonNull) }
            },
        )
    }
}

/** What a Spotify link opens; the app names each in its own strings. */
enum class SpotifyKind(val wire: String) {
    Track("track"), Artist("artist"), Album("album"), Playlist("playlist"), User("user"),
}
