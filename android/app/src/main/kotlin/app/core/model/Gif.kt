package app.core.model

import kotlinx.serialization.Serializable

/** `GET /v1/config`'s `gif`: the picker is offered only while [enabled]. */
@Serializable
data class GifConfig(
    val enabled: Boolean = false,
    /** The provider's required credit line, shown under the picker. */
    val attribution: String? = null,
)

/** One result of `GET /v1/gifs`: [still] a still WebP, [anim] an animated one, both on the media host. */
@Serializable
data class GifItem(
    val id: String,
    val w: Int = 0,
    val h: Int = 0,
    val still: String,
    val anim: String,
)

@Serializable
data class GifPage(
    val items: List<GifItem> = emptyList(),
    val nextCursor: String? = null,
)

object GifLimits {
    const val QUERY_MAX = 50
    const val PAGE = 24
    /** Two letters for the provider, a colon, its own id. */
    val ID = Regex("^[a-z]{2}:[A-Za-z0-9_-]{1,64}$")
}
