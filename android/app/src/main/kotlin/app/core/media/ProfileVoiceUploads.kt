package app.core.media

import app.core.model.Id
import app.core.model.VoicePromptUpload
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException

/** A voice answer's recording on its way to the profile: uploaded, then named by the profile edit. */
interface VoicePromptUploads {
    /** Uploads [take]; the id the profile edit names it by. Throws [ApiError] (offline: [ApiError.Network]) or [IOException]. */
    suspend fun upload(take: VoiceTake): Id

    /** The recording on this phone is no longer needed (saved, or thrown away). */
    suspend fun discard(take: VoiceTake)

    /** The file to listen to before saving; null once it is gone. */
    suspend fun preview(take: VoiceTake): java.io.File?

    companion object {
        /** The server's bounds for a voice answer (shared/api/me.ts). */
        const val MIN_MS = 1_000L
        const val MAX_MS = 30_000L
        const val MAX_BYTES = 640_000L
    }
}

/**
 * [VoicePromptUploads] over the server and storage: a ticket for the
 * recording's size, length and type, then its bytes straight to storage. A
 * storage that refuses or does not answer is the network's fault (a new
 * ticket is asked on the next try).
 */
class ProfileVoiceUploads(
    private val api: ServerApi,
    private val blobs: BlobTransport,
    private val files: MediaFiles,
) : VoicePromptUploads {

    override suspend fun upload(take: VoiceTake): Id {
        val bytes = withContext(Dispatchers.IO) { files.outboxFile(take.local)?.readBytes() } ?: throw IOException("recording gone")
        val ticket = api.startVoicePrompt(VoicePromptUpload(mime = take.mime, bytes = bytes.size.toLong(), durationMs = take.durationMs))
        try {
            blobs.put(ticket.upload, bytes, take.mime)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError.Network) {
            throw e
        } catch (e: ApiError) {
            throw ApiError.Network(e)
        }
        return ticket.mediaId
    }

    override suspend fun discard(take: VoiceTake) = withContext(Dispatchers.IO) { files.delete(take.local) }

    override suspend fun preview(take: VoiceTake): java.io.File? = withContext(Dispatchers.IO) { files.outboxFile(take.local) }
}
