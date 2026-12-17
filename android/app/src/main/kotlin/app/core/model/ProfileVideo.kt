package app.core.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull

// The short profile video: the switch in the configuration, the account's
// own video in any state, the approved one on a card, and its upload.

/**
 * `config.profileVideo`: whether new videos may be sent ([enabled]) and the
 * longest one in seconds ([maxSeconds], 5 to 30). A server that does not
 * send it is read as off with 15 seconds.
 */
@Serializable(with = ProfileVideoConfigSerializer::class)
data class ProfileVideoConfig(
    val enabled: Boolean = false,
    val maxSeconds: Int = DEFAULT_SECONDS,
) {
    /** The longest clip in milliseconds. */
    val maxMs: Long get() = maxSeconds * 1_000L

    companion object {
        const val DEFAULT_SECONDS = 15
        const val MIN_SECONDS = 5
        const val MAX_SECONDS = 30
    }
}

/**
 * [ProfileVideoConfig] leniently: anything but an object reads as off, an
 * `enabled` that is not a JSON boolean as false, and a `maxSeconds` that is
 * not a number as the default; a number out of range is brought into 5-30.
 */
internal object ProfileVideoConfigSerializer : KSerializer<ProfileVideoConfig> {
    @Serializable
    private data class Shape(val enabled: Boolean = false, val maxSeconds: Int = ProfileVideoConfig.DEFAULT_SECONDS)

    private val strict = Shape.serializer()

    override val descriptor: SerialDescriptor = strict.descriptor

    override fun serialize(encoder: Encoder, value: ProfileVideoConfig) = strict.serialize(encoder, Shape(value.enabled, value.maxSeconds))

    override fun deserialize(decoder: Decoder): ProfileVideoConfig {
        val json = decoder as? JsonDecoder ?: return strict.deserialize(decoder).let { ProfileVideoConfig(it.enabled, it.maxSeconds) }
        val body = json.decodeJsonElement() as? JsonObject ?: return ProfileVideoConfig()
        val enabled = (body["enabled"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull ?: false
        val seconds = (body["maxSeconds"] as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull
            ?.coerceIn(ProfileVideoConfig.MIN_SECONDS, ProfileVideoConfig.MAX_SECONDS)
            ?: ProfileVideoConfig.DEFAULT_SECONDS
        return ProfileVideoConfig(enabled, seconds)
    }
}

/**
 * The account's own video, in any moderation state. [url] and [posterUrl]
 * are signed links, present once the server processed it and while its
 * files exist (in review and approved); a rejected one has neither, only
 * [rejectReason] in the person's language.
 */
@Serializable
data class OwnVideo(
    val id: Id,
    val status: PhotoStatus = PhotoStatus.Unknown,
    val rejectReason: String? = null,
    val durationMs: Long? = null,
    val w: Int? = null,
    val h: Int? = null,
    val blurhash: String? = null,
    val posterUrl: String? = null,
    val url: String? = null,
)

/** An approved video on someone's card: signed links like the photos', its size and length. */
@Serializable
data class CardVideo(
    val url: String,
    val posterUrl: String,
    val w: Int = 0,
    val h: Int = 0,
    val durationMs: Long = 0,
    val blurhash: String? = null,
)

/** `POST /v1/me/video`: an MP4 of [bytes] bytes, [durationMs] long. */
@Serializable
data class ProfileVideoUpload(
    val mime: String,
    val bytes: Long,
    val durationMs: Long,
) {
    companion object {
        const val MIME = "video/mp4"

        /** The largest upload the server takes (25 MiB). */
        const val MAX_BYTES = 25L * 1024 * 1024
    }
}

/** Where the clip goes (a presigned PUT, 15 minutes) and the id its completion names. */
@Serializable
data class ProfileVideoTicket(
    val videoId: Id,
    val upload: UploadTarget,
)

/** `POST /v1/me/video/:videoId/complete`: the video as the server now holds it (processing). */
@Serializable
data class ProfileVideoCompleted(val video: OwnVideo)

/**
 * An optional object that never fails the object around it: one that does
 * not decode (a field missing, a wrong type) is read as absent. Cards and
 * the account carry their video through this, so a newer or broken video
 * shape costs the video, not the card.
 */
internal abstract class LenientOptional<T : Any>(private val strict: KSerializer<T>) : KSerializer<T?> {
    private val nullable = strict.nullable

    override val descriptor: SerialDescriptor = nullable.descriptor

    override fun serialize(encoder: Encoder, value: T?) = nullable.serialize(encoder, value)

    override fun deserialize(decoder: Decoder): T? {
        val json = decoder as? JsonDecoder ?: return nullable.deserialize(decoder)
        val element: JsonElement = json.decodeJsonElement()
        if (element == JsonNull || element !is JsonObject) return null
        return try {
            json.json.decodeFromJsonElement(strict, element)
        } catch (_: SerializationException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}

internal object CardVideoOrNull : LenientOptional<CardVideo>(CardVideo.serializer())

internal object OwnVideoOrNull : LenientOptional<OwnVideo>(OwnVideo.serializer())
