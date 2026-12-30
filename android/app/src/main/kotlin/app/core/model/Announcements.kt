@file:UseSerializers(InstantSerializer::class)

package app.core.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import java.time.Instant

/**
 * One of `config.announcements`: a banner or a dialog the panel wrote, in the
 * requested language only (one with no text in it is not sent). The server
 * sends those of this store that are published and not past their end; the
 * app itself checks the window against its clock, its version code and the
 * account's plan ([app.core.feature.announce.AnnouncementPicker]).
 */
@Serializable
data class Announcement(
    val id: Long = 0,
    val kind: AnnouncementKind = AnnouncementKind.Unknown,
    val title: String = "",
    val body: String = "",
    /** The button's text; none: the dialog's only button closes it, and a banner is tapped as a whole. */
    val action: String? = null,
    /** Where the button (or a tap on the banner) opens; none: it only closes. */
    val link: AnnouncementLink? = null,
    val startsAt: Instant? = null,
    val endsAt: Instant? = null,
    /** A banner the person may close; one that is not stays until its end. A dialog always closes. */
    val dismissible: Boolean = true,
    val plans: AnnouncementPlans = AnnouncementPlans.Any,
    /** Version codes, both inclusive; none: no bound. */
    val minVersion: Int? = null,
    val maxVersion: Int? = null,
    /** The pages a banner stands on; none: Discover ([standsOn]). */
    val places: List<AnnouncementPlace>? = null,
) {
    /** Whether this banner's place is the head of [place]. */
    fun standsOn(place: AnnouncementPlace): Boolean = places?.contains(place) ?: (place == AnnouncementPlace.Discover)
}

@Serializable(with = AnnouncementKind.Serializer::class)
enum class AnnouncementKind(override val wire: String) : WireEnum {
    Banner("banner"),
    Dialog("dialog"),
    Unknown("unknown"),
    ;

    internal object Serializer : WireEnumSerializer<AnnouncementKind>("AnnouncementKind", entries.toTypedArray(), Unknown)
}

/** A page a banner may stand at the head of. */
@Serializable(with = AnnouncementPlace.Serializer::class)
enum class AnnouncementPlace(override val wire: String) : WireEnum {
    Home("home"),
    Discover("discover"),
    Likes("likes"),
    Chats("chats"),
    Unknown("unknown"),
    ;

    internal object Serializer : WireEnumSerializer<AnnouncementPlace>("AnnouncementPlace", entries.toTypedArray(), Unknown)
}

/** Who sees it by plan: everyone, only those without a paid plan, or only those with one. */
@Serializable(with = AnnouncementPlans.Serializer::class)
enum class AnnouncementPlans(override val wire: String) : WireEnum {
    Any("any"),
    Free("free"),
    Paid("paid"),
    Unknown("unknown"),
    ;

    internal object Serializer : WireEnumSerializer<AnnouncementPlans>("AnnouncementPlans", entries.toTypedArray(), Unknown)
}

/**
 * The panel's link, as campaigns write it: a place in the app ([to]: `discover`,
 * `likes`, `chats`, `profile`, `profile_edit`, `plans`), never a web address,
 * and with `plans` the plan shown first.
 */
@Serializable
data class AnnouncementLink(
    val to: String = "",
    val plan: String? = null,
) {
    /** The in-app path a campaign push would carry for the same place (what `CampaignLink` reads). */
    fun deeplink(): String {
        val path = PATHS[to] ?: return "/"
        val key = plan
        return if (to == "plans" && key != null && PLAN.matches(key)) "$path?plan=$key" else path
    }

    private companion object {
        val PATHS = mapOf(
            "discover" to "/",
            "likes" to "/likes",
            "chats" to "/chats",
            "profile" to "/profile",
            "profile_edit" to "/profile/edit",
            "plans" to "/store",
        )
        val PLAN = Regex("^[a-z][a-z0-9_]{1,31}$")
    }
}

/**
 * The list leniently: an announcement that does not read (a newer server's
 * shape) is left out instead of failing the whole configuration, which the
 * app cannot start without.
 */
internal object AnnouncementListSerializer : KSerializer<List<Announcement>> {
    private val strict = ListSerializer(Announcement.serializer())

    override val descriptor: SerialDescriptor = strict.descriptor

    override fun serialize(encoder: Encoder, value: List<Announcement>) = strict.serialize(encoder, value)

    override fun deserialize(decoder: Decoder): List<Announcement> {
        val json = decoder as? JsonDecoder ?: return strict.deserialize(decoder)
        val array = json.decodeJsonElement() as? JsonArray ?: return emptyList()
        return array.mapNotNull { element ->
            runCatching { json.json.decodeFromJsonElement(Announcement.serializer(), element) }.getOrNull()
        }
    }
}

/** `POST /v1/announcements/:id/events`: what happened to it on this phone (`shown`, `tapped`, `dismissed`). */
@Serializable
data class AnnouncementEventBody(val event: String)
