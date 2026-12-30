@file:UseSerializers(InstantSerializer::class)

package app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import java.time.Instant

// The face check («نشون بده خودتی»): a short clip of the person's face, compared
// with their approved photos by the team. `/v1/me/verification`, only while
// `config.verification.enabled`.

/**
 * `GET /v1/me/verification` and the answer of a submit: where the person
 * stands. A field that does not apply to [state] is null.
 */
@Serializable
data class Verification(
    val state: VerificationStatus = VerificationStatus.Unknown,
    /** The check a clip can still be sent for ([VerificationStatus.Started]), or the one that waits. */
    val checkId: Id? = null,
    /** [VerificationStatus.Started]: until then its clip may be sent. */
    val expiresAt: Instant? = null,
    val sentAt: Instant? = null,
    val decidedAt: Instant? = null,
    /** [VerificationStatus.None]: when the last clip was given up, because nobody looked at it in time. It did not count. */
    val expiredAt: Instant? = null,
    val reason: VerificationRefusal? = null,
    /** Why it was a no, in the language of the request: what the screen shows, whatever [reason] is. */
    val reasonText: String? = null,
    /** The day's starts are used: before this a start is refused. Null: now. */
    val nextStartAt: Instant? = null,
    /** A yes would also bring one super like (once in an account's life). Means nothing once verified. */
    val superLike: Boolean = false,
)

/** `POST /v1/me/verification`: the movements to make, in this order, and until when their clip may be sent. */
@Serializable
data class VerificationTicket(
    val checkId: Id,
    val prompts: List<VerificationPrompt> = emptyList(),
    val expiresAt: Instant,
) {
    /** Every movement is one this build can ask for; otherwise nothing is filmed, and the person is told to update. */
    val isKnown: Boolean get() = prompts.isNotEmpty() && VerificationPrompt.Unknown !in prompts
}

/** `POST /v1/me/verification/:checkId/upload`: the exact size of the clip. */
@Serializable
data class VerificationUpload(val bytes: Long) {
    companion object {
        const val MIME = "video/mp4"

        /** The largest clip the server takes. */
        const val MAX_BYTES = 2_500_000L

        /** The shortest and the longest clip it opens, and its longest side. */
        const val MIN_MS = 4_000L
        const val MAX_MS = 15_000L
        const val MAX_SIDE = 1_280
    }
}

/** Where the clip goes: a presigned PUT for exactly the size that was named. */
@Serializable
data class VerificationLink(val upload: UploadTarget)
