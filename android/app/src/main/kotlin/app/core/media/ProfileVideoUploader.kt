package app.core.media

import app.core.common.Clock
import app.core.common.Diag
import app.core.model.Id
import app.core.model.OwnVideo
import app.core.model.ProblemCodes
import app.core.model.ProfileVideoTicket
import app.core.model.ProfileVideoUpload
import app.core.net.ApiError
import app.core.net.ServerApi
import io.ktor.client.plugins.HttpRequestTimeoutException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.File
import java.net.SocketTimeoutException
import java.time.Instant
import kotlin.coroutines.CoroutineContext

/**
 * The profile video, from a clip on the phone to "processing" on the server:
 *
 * 1. `POST /v1/me/video` for a presigned upload of the clip's size and length;
 * 2. the file goes straight to storage ([BlobTransport.putFile]), with the
 *    API's session nowhere near it;
 * 3. `POST /v1/me/video/:videoId/complete` hands it to the server, which
 *    re-encodes it and holds it for review.
 *
 * A failure leaves [Progress] where it got to, and calling again with it
 * goes on from there:
 * - not sent yet: the same ticket's PUT again (it is idempotent) while its
 *   link lives, else a new ticket;
 * - sent: only the completion, on the same id, for [COMPLETE_WINDOW_MS]
 *   (the server keeps the upload's intent that long; the PUT link is not
 *   needed again);
 * - the server no longer knows the upload (`404`, `upload_missing`,
 *   `conflict`): the file once more, on a new ticket unless the same link
 *   still lives.
 *
 * Sending the file is tried up to [PUT_ATTEMPTS] times on quick network
 * failures, but sent again at most once after a timeout: a slow uplink
 * gains nothing from sending the whole clip three times.
 */
class ProfileVideoUploader(
    private val api: ServerApi,
    private val blobs: BlobTransport,
    private val clock: Clock,
    private val diag: Diag,
    private val io: CoroutineContext = Dispatchers.IO,
) {
    /** Where an upload got to, for a retry that should not start over. */
    class Progress {
        @Volatile internal var ticket: ProfileVideoTicket? = null
        @Volatile internal var uploaded: Boolean = false
        @Volatile internal var uploadedAt: Instant? = null
        val videoId: Id? get() = ticket?.videoId

        internal fun clear() {
            ticket = null
            uploaded = false
            uploadedAt = null
        }
    }

    /**
     * Uploads [file] ([durationMs] long) and completes it. [onProgress] gets
     * the file's share sent, 0..1. Throws [ApiError] when it cannot finish
     * (storage failing reads as [ApiError.Network]).
     */
    suspend fun upload(file: File, durationMs: Long, progress: Progress, onProgress: (Float) -> Unit = {}): OwnVideo {
        val now = clock.now()
        if (progress.uploaded && progress.uploadedAt?.plusMillis(COMPLETE_WINDOW_MS)?.isBefore(now) == true) {
            diag.info(AREA, "upload intent outlived; starting over")
            progress.clear()
        }
        if (!progress.uploaded && progress.ticket?.let(::linkLives) == false) progress.ticket = null
        val ticket = progress.ticket ?: start(file, durationMs, progress)
        if (!progress.uploaded) send(ticket, file, progress, onProgress)
        return try {
            api.completeProfileVideo(ticket.videoId)
        } catch (e: ApiError.Http) {
            if (!uploadIsGone(e)) throw e
            // The server no longer holds this upload: the file once more, then complete.
            diag.info(AREA, "upload gone at complete (${e.status}); sending again")
            val again = if (e.code == ProblemCodes.UPLOAD_MISSING && linkLives(ticket)) ticket else start(file, durationMs, progress)
            progress.uploaded = false
            send(again, file, progress, onProgress)
            try {
                api.completeProfileVideo(again.videoId)
            } catch (twice: ApiError.Http) {
                if (uploadIsGone(twice)) progress.clear()
                throw twice
            }
        }
    }

    private suspend fun start(file: File, durationMs: Long, progress: Progress): ProfileVideoTicket {
        progress.clear()
        val bytes = withContext(io) { file.length() }
        return api.startProfileVideo(ProfileVideoUpload(ProfileVideoUpload.MIME, bytes, durationMs)).also { progress.ticket = it }
    }

    private suspend fun send(ticket: ProfileVideoTicket, file: File, progress: Progress, onProgress: (Float) -> Unit) {
        put(ticket, file, progress, onProgress)
        progress.uploaded = true
        progress.uploadedAt = clock.now()
    }

    private fun linkLives(ticket: ProfileVideoTicket): Boolean =
        ticket.upload.expiresAt?.isAfter(clock.now().plusSeconds(EXPIRY_MARGIN_S)) ?: true

    private fun uploadIsGone(e: ApiError.Http): Boolean =
        e.status == HTTP_NOT_FOUND || e.status == HTTP_CONFLICT || e.code == ProblemCodes.UPLOAD_MISSING

    private suspend fun put(ticket: ProfileVideoTicket, file: File, progress: Progress, onProgress: (Float) -> Unit) {
        var attempts = 0
        var timeouts = 0
        while (true) {
            try {
                blobs.putFile(ticket.upload, file, ProfileVideoUpload.MIME, onProgress)
                return
            } catch (e: ApiError.Network) {
                attempts++
                if (e.timedOut()) timeouts++
                if (attempts >= PUT_ATTEMPTS || timeouts > TIMEOUT_RESENDS) throw e
                delay(PUT_BACKOFF_MS * attempts)
            } catch (e: ApiError.Http) {
                // Storage refused the signature (expired, or the ticket swept): the next try asks for a new one.
                progress.clear()
                throw ApiError.Network(e)
            }
        }
    }

    internal companion object {
        private const val AREA = "ProfileVideoUploader"
        const val PUT_ATTEMPTS = 3

        /** Sending the whole clip again after a timeout: once. */
        const val TIMEOUT_RESENDS = 1
        private const val PUT_BACKOFF_MS = 1_500L
        private const val EXPIRY_MARGIN_S = 60L
        private const val HTTP_NOT_FOUND = 404
        private const val HTTP_CONFLICT = 409

        /** How long the server keeps a sent upload's intent for its completion (two hours), less a margin. */
        const val COMPLETE_WINDOW_MS = 115 * 60_000L

        private const val MAX_CAUSES = 8

        /** The storage request ran out of time (no byte moved within the socket timeout, or the request's own limit). */
        fun ApiError.Network.timedOut(): Boolean =
            generateSequence(cause) { it.cause }.take(MAX_CAUSES).any { it is SocketTimeoutException || it is HttpRequestTimeoutException }
    }
}
