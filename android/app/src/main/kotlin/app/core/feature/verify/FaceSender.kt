package app.core.feature.verify

import app.core.common.Clock
import app.core.common.Diag
import app.core.media.BlobTransport
import app.core.media.ProfileVideoUploader.Companion.timedOut
import app.core.model.Id
import app.core.model.ProblemCodes
import app.core.model.UploadTarget
import app.core.model.Verification
import app.core.model.VerificationUpload
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.coroutines.CoroutineContext

/** What became of sending a film. */
sealed interface Sent {
    /** The team has it; [said] is where the person stands now. */
    data class Arrived(val said: Verification) : Sent

    /** This film will never do: another one, with the same movements. */
    data class FilmAgain(val why: FaceTrouble) : Sent

    /** The server no longer knows the check: its hour is over, or another phone sent one. Where the person stands says which. */
    data object Over : Sent

    /** The main photo is not an approved one any more: there is nothing to compare the film with. */
    data object NoPhoto : Sent

    /** It did not get through. The film stays, for another try. */
    data class Held(val why: FaceTrouble) : Sent
}

/**
 * Sends a film to the team: a link for exactly its size, the file straight
 * to storage with the API's session nowhere near it, and the word that it is
 * there. To the person this is one tap.
 *
 * A failure leaves [Way] where it got to, and sending again goes on from
 * there: a file that is up is not sent twice, a link is used while it lives.
 * What can be repaired without the person is: storage that refused the link
 * gets a new one, once, and so does a file the server says never came.
 */
class FaceSender(
    private val api: ServerApi,
    private val blobs: BlobTransport,
    private val clock: Clock,
    private val diag: Diag,
    private val io: CoroutineContext = Dispatchers.IO,
) {
    /** How far a film has got. */
    class Way {
        internal var link: UploadTarget? = null
        internal var up: Boolean = false
    }

    /** [onShare] gets how much of the file is up, 0..1. */
    suspend fun send(checkId: Id, film: File, way: Way, onShare: (Float) -> Unit): Sent {
        val bytes = withContext(io) { film.length() }
        if (bytes <= 0) return Sent.FilmAgain(FaceTrouble.Unreadable)
        if (bytes > VerificationUpload.MAX_BYTES) return Sent.FilmAgain(FaceTrouble.TooHeavy)
        return try {
            up(checkId, film, bytes, way, onShare)
            try {
                Sent.Arrived(api.submitVerification(checkId))
            } catch (e: ApiError.Http) {
                if (e.code != ProblemCodes.UPLOAD_MISSING) throw e
                // Storage said yes and the server found nothing: the file once more, by itself this once.
                diag.info(AREA, "file missing at submit; sending it again")
                way.up = false
                up(checkId, film, bytes, way, onShare)
                Sent.Arrived(api.submitVerification(checkId))
            }
        } catch (e: ApiError) {
            if ((e as? ApiError.Http)?.code == ProblemCodes.UPLOAD_MISSING) way.up = false
            endOf(e).also { diag.info(AREA, "not sent: ${reason(e)}") }
        }
    }

    private suspend fun up(checkId: Id, film: File, bytes: Long, way: Way, onShare: (Float) -> Unit) {
        if (way.up) return onShare(1f)
        try {
            put(link(checkId, bytes, way), film, onShare)
        } catch (e: ApiError.Http) {
            // Storage's own refusal has no code: the link ran out, or was made for another size.
            if (e.code != null) throw e
            way.link = null
            put(link(checkId, bytes, way), film, onShare)
        }
        way.up = true
    }

    private suspend fun link(checkId: Id, bytes: Long, way: Way): UploadTarget =
        way.link?.takeIf { it.expiresAt?.isAfter(clock.now().plusSeconds(MARGIN_S)) ?: true }
            ?: api.verificationUpload(checkId, bytes).also { way.link = it }

    private suspend fun put(link: UploadTarget, film: File, onShare: (Float) -> Unit) {
        var tries = 0
        var slow = 0
        while (true) {
            try {
                return blobs.putFile(link, film, VerificationUpload.MIME, onShare)
            } catch (e: ApiError.Network) {
                tries++
                if (e.timedOut()) slow++
                // A slow line gains nothing from the same file three times over.
                if (tries >= PUT_TRIES || slow > 1) throw e
                delay(PUT_PAUSE_MS * tries)
            }
        }
    }

    private fun endOf(e: ApiError): Sent = when (e.code) {
        ProblemCodes.UPLOAD_MISSING -> Sent.Held(FaceTrouble.NotArrived)
        ProblemCodes.MAIN_PHOTO_REQUIRED -> Sent.NoPhoto
        ProblemCodes.NOT_FOUND -> Sent.Over
        ProblemCodes.PAYLOAD_TOO_LARGE -> Sent.FilmAgain(FaceTrouble.TooHeavy)
        ProblemCodes.UNSUPPORTED_MEDIA_TYPE, ProblemCodes.VALIDATION_FAILED -> Sent.FilmAgain(FaceTrouble.Unreadable)
        ProblemCodes.RATE_LIMITED, ProblemCodes.QUOTA_EXCEEDED -> Sent.Held(FaceTrouble.TooFast)
        else -> Sent.Held(if (e is ApiError.Network) FaceTrouble.Offline else FaceTrouble.Busy)
    }

    private fun reason(e: ApiError): String = when (e) {
        is ApiError.Http -> "${e.status} ${e.code ?: "-"}"
        else -> e.javaClass.simpleName
    }

    private companion object {
        const val AREA = "FaceSender"
        const val PUT_TRIES = 3
        const val PUT_PAUSE_MS = 1_500L

        /** A link about to run out is not worth starting with. */
        const val MARGIN_S = 60L
    }
}
