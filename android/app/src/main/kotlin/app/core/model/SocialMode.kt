package app.core.model

import kotlinx.serialization.Serializable

// Social mode. A person is only ever in an H3 cell (resolution 7 or coarser),
// never at a position; the map shows counts per cell.

/** The mode as the configuration tells it: its purposes in the request's language, and the map's tiles or none. */
@Serializable
data class SocialConfig(
    val enabled: Boolean = false,
    val purposes: List<SocialPurpose> = emptyList(),
    val map: SocialMapTiles? = null,
    /** Social plans (`/v1/social/plans`) are on. */
    val plans: Boolean = false,
)

@Serializable
data class SocialPurpose(val id: Int, val label: String)

/** A raster tile source: an https template with `{z}`, `{x}`, `{y}` (and maybe `{s}`), its attribution, its deepest zoom. */
@Serializable
data class SocialMapTiles(
    val tiles: String,
    val attribution: String = "",
    val maxZoom: Int = 16,
) {
    /** Only a template the app can fill and fetch over https. */
    val usable: Boolean
        get() = tiles.startsWith("https://") && listOf("{z}", "{x}", "{y}").all(tiles::contains) && attribution.isNotBlank()

    fun url(z: Int, x: Int, y: Int): String =
        tiles.replace("{z}", z.toString()).replace("{x}", x.toString()).replace("{y}", y.toString())
            .replace("{s}", SUBDOMAINS[Math.floorMod(x + y, SUBDOMAINS.size)])

    private companion object {
        val SUBDOMAINS = listOf("a", "b", "c")
    }
}

/** `GET` and `PUT /v1/me/social`. */
@Serializable
data class SocialProfile(
    val on: Boolean = false,
    val purposes: List<Int> = emptyList(),
    val line: String? = null,
    val onMap: Boolean = true,
    /** The line was removed by the team: why, as the person reads it (until they write another). */
    val lineRejectReason: String? = null,
)

/** `GET /v1/social/map`: counts per cell at the resolution the server chose for the box. */
@Serializable
data class SocialMap(
    val res: Int = 7,
    val cells: List<SocialMapCell> = emptyList(),
    /** The centre of the viewer's own resolution-5 cell, where the map opens. */
    val me: LatLng? = null,
)

@Serializable
data class SocialMapCell(
    val id: String,
    val lat: Double,
    val lng: Double,
    val count: Int,
)

@Serializable
data class LatLng(val lat: Double, val lng: Double)

/** Someone in social mode: never a birth date, a cell or a position. */
@Serializable
data class SocialCard(
    val id: PublicUid,
    val name: String,
    val age: Int? = null,
    val verified: Boolean = false,
    val photos: List<Photo> = emptyList(),
    val city: City? = null,
    val traveling: Boolean = false,
    val distance: Distance? = null,
    val purposes: List<Int> = emptyList(),
    val line: String? = null,
    val wavedAtYou: Boolean = false,
)

@Serializable
data class SocialPeoplePage(
    val cards: List<SocialCard> = emptyList(),
    val nextCursor: String? = null,
    val building: Boolean = false,
)

/** The body of `PUT /v1/me/social`: every key but [line] always sent; no [line] clears it. */
@Serializable
data class SocialProfileBody(
    val on: Boolean,
    val purposes: List<Int>,
    val line: String? = null,
    val onMap: Boolean,
)

@Serializable
data class SocialWaveBody(val to: PublicUid)

/** A wave sent; [chat] when the other person had waved first and the conversation opened. */
@Serializable
data class SocialWaveResult(val chat: SocialWaveChat? = null)

@Serializable
data class SocialWaveChat(val conversationId: Id)

object SocialLimits {
    const val PURPOSES_MAX = 3
    const val LINE_MAX = 140
}
