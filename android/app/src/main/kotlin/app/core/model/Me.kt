@file:UseSerializers(InstantSerializer::class, LocalDateSerializer::class)

package app.core.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.UseSerializers
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import java.time.Instant
import java.time.LocalDate

// The account itself: /v1/me, profile, photos, location, devices, verification.

@Serializable
data class Travel(
    val city: City,
    val until: Instant? = null,
)

/**
 * Where the account is, as far as anyone is told: a city and a country, never
 * a position. [source] is how the home was last set; [travel] a stay in
 * another city that has not ended (`PUT /v1/me/travel` answers this too).
 */
@Serializable
data class AccountLocation(
    val city: City? = null,
    val country: String? = null,
    val source: LocationSource? = null,
    val travel: Travel? = null,
)

@Serializable
data class PendingDeletion(val purgeAt: Instant)

/**
 * The review of a new profile while the account waits for it. [message] is
 * the team's text, in the person's language: what to change, or why the
 * profile was not accepted (never sent while it only waits).
 */
@Serializable
data class ProfileReview(
    val state: ReviewState = ReviewState.Unknown,
    val message: String? = null,
    val decidedAt: Instant? = null,
)

/** `POST /v1/me/review/resubmit`: the profile waits for a decision again. */
@Serializable
data class ReviewResubmitted(val review: ProfileReview)

/**
 * `GET /v1/me`. A deleted account in its grace period gets a minimal answer
 * (no profile, no preferences), so everything below the status is optional.
 */
@Serializable
data class Me(
    val id: PublicUid,
    val status: AccountStatus = AccountStatus.Unknown,
    val onboardingStep: Int = 0,
    val store: StoreName = StoreName.Unknown,
    /** The store-side account reference purchases are bound to. */
    val billingRef: String? = null,
    val profile: OwnProfile? = null,
    val preferences: DiscoveryPreferences? = null,
    val location: AccountLocation? = null,
    val notifications: NotificationPrefs? = null,
    /** The panel's app flags that are on or off for this account ([flag]); none of the app's features reads one yet. */
    @Serializable(with = FeatureFlagsSerializer::class)
    val flags: Map<String, Boolean> = emptyMap(),
    /** The suspensions and bans in force now (never a warning or a lifted one); the history is a separate read. */
    val moderation: List<ModerationAction> = emptyList(),
    val deletion: PendingDeletion? = null,
    /** Legal texts whose current version the person has not accepted yet. */
    val consentsDue: List<ConsentKind> = emptyList(),
    /** While the account waits for its review (`pending_review`). */
    val review: ProfileReview? = null,
    /** The unit distances are shown in (the account's country's); kilometres from a server that does not send it. */
    val distanceUnit: DistanceUnit = DistanceUnit.Km,
) {
    /** Whether the app flag [key] is on for this account: a flag the server did not send is off. */
    fun flag(key: String): Boolean = flags[key] == true
}

/**
 * `flags` of `GET /v1/me`: key to on or off. Lenient on purpose: a value
 * that is not a boolean drops its key (read as off), and anything but an
 * object is no flags, so a newer server's flags can never fail the read of
 * the account.
 */
internal object FeatureFlagsSerializer : KSerializer<Map<String, Boolean>> {
    private val delegate = MapSerializer(String.serializer(), Boolean.serializer())

    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): Map<String, Boolean> {
        val input = decoder as? JsonDecoder ?: throw SerializationException("flags are JSON only")
        val body = input.decodeJsonElement() as? JsonObject ?: return emptyMap()
        return buildMap {
            for ((key, value) in body) {
                val on = (value as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull ?: continue
                put(key, on)
            }
        }
    }

    override fun serialize(encoder: Encoder, value: Map<String, Boolean>) = delegate.serialize(encoder, value)
}

@Serializable
data class BasicsRequest(
    val birthDate: LocalDate,
    val gender: Gender,
    /** The legal text versions the person was shown and accepted. */
    val consents: ConsentVersions,
)

/**
 * A field edit. With none of the four values set the field's answer is
 * removed.
 */
@Serializable
data class FieldEdit(
    val fieldId: Int,
    val option: Int? = null,
    val options: List<Int>? = null,
    val number: Int? = null,
    val text: String? = null,
)

/**
 * A prompt in a position: a written question takes [answer], a spoken one
 * [audio] (a recording uploaded with [VoicePromptTicket]); [answer] `null`
 * without [audio] removes whatever is at that position. On the wire it
 * carries one of the two, never both ([PromptEditSerializer]).
 */
@Serializable(with = PromptEditSerializer::class)
data class PromptEdit(
    val position: Int,
    val promptId: Int,
    val answer: String?,
    val audio: PromptAudio? = null,
)

/** A voice answer's recording, by the id its upload ticket gave. */
@Serializable
data class PromptAudio(val mediaId: Id)

/**
 * [PromptEdit] as the server reads it: `audio` when set, else `answer`
 * (a string, or `null` to remove), so a spoken answer never sends a null
 * `answer` beside it.
 */
internal object PromptEditSerializer : KSerializer<PromptEdit> {
    override val descriptor: SerialDescriptor = JsonObject.serializer().descriptor

    override fun serialize(encoder: Encoder, value: PromptEdit) {
        val output = encoder as? JsonEncoder ?: throw SerializationException("prompt edits are JSON only")
        val body = buildJsonObject {
            put("position", value.position)
            put("promptId", value.promptId)
            val audio = value.audio
            if (audio != null) putJsonObject("audio") { put("mediaId", audio.mediaId) } else put("answer", value.answer)
        }
        output.encodeJsonElement(body)
    }

    override fun deserialize(decoder: Decoder): PromptEdit {
        val input = decoder as? JsonDecoder ?: throw SerializationException("prompt edits are JSON only")
        val body = input.decodeJsonElement().jsonObject
        val position = body["position"]?.jsonPrimitive?.intOrNull ?: throw SerializationException("position")
        val promptId = body["promptId"]?.jsonPrimitive?.intOrNull ?: throw SerializationException("promptId")
        val answer = (body["answer"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val mediaId = (body["audio"] as? JsonObject)?.get("mediaId")?.jsonPrimitive?.content
        return PromptEdit(position, promptId, answer, mediaId?.let(::PromptAudio))
    }
}

/** `POST /v1/me/prompts/voice`: a recording for a voice answer, 1 to 30 seconds. */
@Serializable
data class VoicePromptUpload(
    val mime: String,
    val bytes: Long,
    val durationMs: Long,
)

/** Where the recording goes (a presigned PUT), and the id the profile edit names it by. */
@Serializable
data class VoicePromptTicket(
    val mediaId: Id,
    val upload: UploadTarget,
)

/** `PATCH /v1/me/profile`: only the fields set are changed. */
@Serializable
data class ProfilePatch(
    val displayName: String? = null,
    val about: String? = null,
    val jobTitle: String? = null,
    val intention: Intention? = null,
    val modeRomance: Boolean? = null,
    val onboardingStep: Int? = null,
    val fields: List<FieldEdit>? = null,
    val prompts: List<PromptEdit>? = null,
    /** `{ instagram?, spotify? }`, each a value or null to remove it ([ProfileLinks.patch]). */
    val links: JsonObject? = null,
)

/** `PATCH /v1/me/preferences`; `filters` needs the advanced-filters feature. */
@Serializable
data class PreferencesPatch(
    val interestedIn: List<Gender>? = null,
    val ageMin: Int? = null,
    val ageMax: Int? = null,
    val maxDistanceKm: Int? = null,
    val wholeCountry: Boolean? = null,
    val verifiedOnly: Boolean? = null,
    val intents: List<Intention>? = null,
    val filters: Map<String, List<Int>>? = null,
    /** 1, 3 or 7 days; 0 lifts it (null leaves it). */
    val activeWithinDays: Int? = null,
)

/** `PATCH /v1/me/settings`; `incognito` needs its feature, `snoozed` pauses discovery. */
@Serializable
data class SettingsPatch(
    val incognito: Boolean? = null,
    val hideAge: Boolean? = null,
    val hideDistance: Boolean? = null,
    val showOnline: Boolean? = null,
    val showBirthday: Boolean? = null,
    val acceptCalls: Boolean? = null,
    val modeRomance: Boolean? = null,
    val snoozed: Boolean? = null,
    /** `default` or a template id. */
    val template: String? = null,
)

/** `PATCH /v1/me/notifications`. Offers is not here: it moves only with the marketing consent (`PUT /v1/me/consents/marketing_push`). */
@Serializable
data class NotificationPrefsPatch(
    val messages: Boolean? = null,
    val matches: Boolean? = null,
    val likes: Boolean? = null,
    val calls: Boolean? = null,
    val previews: Boolean? = null,
)

/**
 * `PUT /v1/me/location`. The server keeps only a coarse cell of it; the body
 * itself is never logged, here or there. A city picked from the list
 * (`source = city`) is sent as its [cityId] alone, without a position.
 */
@Serializable
data class LocationUpdate(
    val lat: Double? = null,
    val lng: Double? = null,
    val source: LocationSource,
    val accuracyM: Int? = null,
    val cityId: Int? = null,
)

@Serializable
data class LocationResult(
    val city: City? = null,
    val country: String? = null,
)

@Serializable
data class CityList(val items: List<City> = emptyList())

/**
 * `PUT /v1/me/travel` (a plan feature): the account is placed in [cityId]
 * for [days] (1 to [MAX_DAYS]; the server's default, [DEFAULT_DAYS], when
 * null). A new stay replaces the running one.
 */
@Serializable
data class TravelUpdate(val cityId: Int, val days: Int? = null) {
    companion object {
        const val MAX_DAYS = 14
        const val DEFAULT_DAYS = 7
    }
}

@Serializable
data class PhotoUploadRequest(
    /** 0-8. */
    val position: Int,
    val mime: PhotoMime,
    /** Size in bytes, at most 15 MB. */
    val bytes: Long,
)

/** A presigned PUT to the private bucket. The photo is not shown to anyone until processed and approved. */
@Serializable
data class UploadTarget(
    val url: String,
    val method: String = "PUT",
    val headers: Map<String, String> = emptyMap(),
    val expiresAt: Instant? = null,
)

@Serializable
data class PhotoUploadTicket(
    val photoId: Id,
    val upload: UploadTarget,
)

@Serializable
data class PhotoProcessing(
    val id: Id,
    val position: Int,
    val status: PhotoStatus = PhotoStatus.Processing,
)

@Serializable
data class PhotoCompleted(val photo: PhotoProcessing)

@Serializable
data class PhotoOrderRequest(val photoIds: List<Id>)

/**
 * `PUT /v1/devices/current`. [pushToken] is always sent: `null` says this
 * phone has no push (no Google Play services) or turned it off.
 */
@Serializable
data class DeviceUpdate(
    val pushToken: String?,
    val notificationsEnabled: Boolean,
    val appVersion: String,
    val locale: String,
)

/** A face-verification session; [params] is whatever the provider's SDK needs to start. */
@Serializable
data class VerificationSession(
    val id: Id,
    val provider: String? = null,
    val expiresAt: Instant? = null,
    val params: Map<String, String> = emptyMap(),
)

@Serializable
data class VerificationState(
    val status: VerificationStatus = VerificationStatus.Unknown,
    val reason: String? = null,
)
