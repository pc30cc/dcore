package app.core.media

import app.core.model.ChatMediaUploadRequest
import app.core.model.Id
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.sync.VoiceOutbox
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.UUID

/**
 * One kind of chat media on this phone (the recordings; the photos are a
 * second pair of folders), in two places:
 *
 * - the outbox's ([outboxDir], app storage): a file from the moment it is
 *   made until it is sent or discarded. A row names its file by name only
 *   ([newRecording]), never by path, so a restored backup or a moved data
 *   folder still finds it.
 * - the played (or shown) copies ([playedDir], the cache, which the system
 *   may clear): a sent file kept under its media id, and those fetched.
 */
class MediaFiles(private val outboxDir: File, private val playedDir: File) {

    /** A new outbox file for a recording or photo about to be made (not created yet). */
    fun newRecording(extension: String): File {
        outboxDir.mkdirs()
        return File(outboxDir, "r-${UUID.randomUUID()}.$extension")
    }

    /** The outbox file a row names, when it is still there. */
    fun outboxFile(local: String): File? = nameOf(local)?.let { File(outboxDir, it) }?.takeIf { it.isFile }

    /** The played copy of [mediaId], when this phone has it. */
    fun played(mediaId: Id): File? = playedFile(mediaId)?.takeIf { it.isFile && it.length() > 0 }

    /** Where the copy of [mediaId] goes once fetched; null for an id that is not one. */
    fun playedFile(mediaId: Id): File? {
        if (!ID.matches(mediaId)) return null
        playedDir.mkdirs()
        return File(playedDir, mediaId)
    }

    /** A sent recording: its file becomes the played copy of [mediaId] (moved, so it is not uploaded or read twice). */
    fun keep(local: String, mediaId: Id) {
        val from = outboxFile(local) ?: return
        val to = playedFile(mediaId)
        if (to == null || !from.renameTo(to)) from.delete()
    }

    fun delete(local: String) {
        outboxFile(local)?.delete()
    }

    /**
     * Deletes the outbox files no row names any more ([keep]: those the outbox
     * holds) and older than [graceMs], so a recording being made right now is
     * left alone. Returns how many went.
     */
    fun sweep(keep: Set<String>, nowMillis: Long, graceMs: Long = SWEEP_GRACE_MS): Int {
        val files = outboxDir.listFiles() ?: return 0
        return files.count { file ->
            file.isFile && file.name !in keep && nowMillis - file.lastModified() > graceMs && file.delete()
        }
    }

    /** The played copies beyond [maxBytes] go, the least recently used first. */
    fun trim(maxBytes: Long = PLAYED_MAX_BYTES) {
        val files = playedDir.listFiles()?.filter { it.isFile }?.sortedByDescending { it.lastModified() } ?: return
        var total = 0L
        files.forEach { file ->
            total += file.length()
            if (total > maxBytes) file.delete()
        }
    }

    /** Signing out: no recording of this account stays on the phone. */
    fun clear() {
        outboxDir.deleteRecursively()
        playedDir.deleteRecursively()
    }

    private fun nameOf(local: String): String? = local.takeIf { LOCAL.matches(it) }

    companion object {
        /** A recording in the outbox may be this old before a sweep counts it as left behind. */
        const val SWEEP_GRACE_MS = 60 * 60_000L

        /** The played copies' share of the cache. */
        const val PLAYED_MAX_BYTES = 40L * 1024 * 1024

        private val LOCAL = Regex("r-[0-9a-f-]{36}\\.[a-z0-9]{2,4}")
        private val ID = Regex("[0-9]{1,20}")
    }
}

/**
 * [VoiceOutbox] over the server and storage: a ticket for the recording's
 * size, length and type, then its bytes straight to storage. A storage that
 * refuses or does not answer is the network's fault, not the message's: the
 * outbox tries again with a new ticket.
 */
class ChatVoiceUploads(
    private val api: ServerApi,
    private val blobs: BlobTransport,
    private val files: MediaFiles,
) : VoiceOutbox {

    override suspend fun upload(conversationId: Id, local: String, mime: String, durationMs: Long): Id {
        val bytes = withContext(Dispatchers.IO) {
            files.outboxFile(local)?.readBytes() ?: throw IOException("recording gone")
        }
        val ticket = api.startChatMedia(
            conversationId,
            ChatMediaUploadRequest(kind = ChatMediaUploadRequest.VOICE, mime = mime, bytes = bytes.size.toLong(), durationMs = durationMs),
        )
        try {
            blobs.put(ticket.upload, bytes, mime)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError.Network) {
            throw e
        } catch (e: ApiError) {
            throw ApiError.Network(e)
        }
        return ticket.mediaId
    }

    override suspend fun sent(local: String, mediaId: Id) = withContext(Dispatchers.IO) { files.keep(local, mediaId) }

    override suspend fun discard(local: String) = withContext(Dispatchers.IO) { files.delete(local) }
}
