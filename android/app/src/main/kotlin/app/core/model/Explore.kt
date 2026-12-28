@file:UseSerializers(InstantSerializer::class)

package app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import java.time.Instant

/** What an Explore tab lists; `Visitors` is the profile views list (`GET /v1/views`). */
@Serializable(with = ExploreKind.Serializer::class)
enum class ExploreKind(override val wire: String) : WireEnum {
    Top("top"), Online("online"), Nearby("nearby"), New("new"), Goal("goal"), Visitors("visitors"), Collection("collection"), Birthday("birthday"), Unknown("");

    internal object Serializer : WireEnumSerializer<ExploreKind>("ExploreKind", ExploreKind.entries.toTypedArray(), ExploreKind.Unknown)
}

/**
 * One Explore tab as the panel defined it: its [label] is in the app's
 * language; [locked] when the plan lacks [feature] (a server key, such as
 * `profile_views`).
 */
@Serializable
data class ExploreTab(
    val id: String,
    val kind: ExploreKind = ExploreKind.Unknown,
    val label: String = "",
    val locked: Boolean = false,
    val feature: String? = null,
    /** A [ExploreKind.Collection] tab (this week's collection): when it changes. */
    val until: Instant? = null,
)

/** `GET /v1/explore`. */
@Serializable
data class ExploreTabs(val tabs: List<ExploreTab> = emptyList())

/** `GET /v1/explore/{tab}`: one page, best first; [building] while the server prepares the list (ask again shortly). */
@Serializable
data class ExplorePage(
    val cards: List<ProfileCard> = emptyList(),
    val nextCursor: String? = null,
    val building: Boolean = false,
)
