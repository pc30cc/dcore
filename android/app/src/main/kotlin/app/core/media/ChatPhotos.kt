package app.core.media

import android.graphics.Bitmap
import android.net.Uri
import androidx.core.graphics.scale
import app.core.common.Diag
import app.core.model.ChatMediaUploadRequest
import app.core.model.Id
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.sync.PhotoOutbox
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** A photo picked for a chat, ready to send: its outbox file's name ([MediaFiles]), its type and size. */
data class PickedPhoto(val local: String, val mime: String, val width: Int, val height: Int)

/**
 * Turns a picked picture into what a photo message uploads: upright, at most
 * [LONG_SIDE] on its long side, JPEG, written to the photos' outbox.
 * Decoding re-encodes the pixels only, so nothing of the original file
 * (camera, time, position) travels; the server re-encodes again anyway.
 */
class ChatPhotoPrep(private val prep: PhotoPrep, private val files: MediaFiles, private val diag: Diag = Diag.Android) {

    /** The photo at [uri] in the outbox, or null when it is not a picture this phone can read. */
    suspend fun prepare(uri: Uri): PickedPhoto? {
        val bitmap = try {
            prep.load(uri)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            diag.warn(AREA, "photo unreadable: ${e.javaClass.simpleName}")
            return null
        }
        return try {
            val encoded = withContext(Dispatchers.Default) { encode(bitmap) } ?: return null
            withContext(Dispatchers.IO) {
                val out = files.newRecording(EXTENSION)
                out.writeBytes(encoded.bytes)
                PickedPhoto(out.name, MIME, encoded.width, encoded.height)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: IOException) {
            diag.warn(AREA, "photo not written: ${e.javaClass.simpleName}")
            null
        } finally {
            bitmap.recycle()
        }
    }

    private class Encoded(val bytes: ByteArray, val width: Int, val height: Int)

    private fun encode(bitmap: Bitmap): Encoded? {
        val (width, height) = fitted(bitmap.width, bitmap.height) ?: return null
        val scaled = if (width == bitmap.width && height == bitmap.height) bitmap else bitmap.scale(width, height)
        try {
            for (quality in QUALITIES) {
                val out = ByteArrayOutputStream(256 * 1024)
                if (!scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)) return null
                if (out.size() <= MAX_BYTES) return Encoded(out.toByteArray(), width, height).takeIf { it.bytes.size >= MIN_BYTES }
            }
            return null
        } finally {
            if (scaled !== bitmap) scaled.recycle()
        }
    }

    companion object {
        private const val AREA = "ChatPhoto"
        const val MIME = "image/jpeg"
        private const val EXTENSION = "jpg"

        /** The server keeps a chat photo at 1600 on its long side; more would only travel to be thrown away. */
        const val LONG_SIDE = 1600

        /** The server refuses a side shorter than this. */
        const val MIN_SIDE = 16

        /** The server's bounds on an upload. */
        const val MAX_BYTES = 4_000_000
        const val MIN_BYTES = 128

        /** Tried in turn until the file fits [MAX_BYTES]. */
        private val QUALITIES = intArrayOf(86, 72, 60)

        /** [width] × [height] fitted inside [LONG_SIDE], never enlarged; null when a side would be under [MIN_SIDE]. */
        fun fitted(width: Int, height: Int): Pair<Int, Int>? {
            if (width <= 0 || height <= 0) return null
            val factor = min(1f, LONG_SIDE.toFloat() / max(width, height))
            val w = (width * factor).roundToInt().coerceAtLeast(1)
            val h = (height * factor).roundToInt().coerceAtLeast(1)
            return if (min(w, h) < MIN_SIDE) null else w to h
        }
    }
}

/**
 * [PhotoOutbox] over the server and storage: a ticket for the photo's type
 * and size, then its bytes straight to storage. A storage that refuses or
 * does not answer is the network's fault, not the message's: the outbox
 * tries again with a new ticket.
 */
class ChatPhotoUploads(
    private val api: ServerApi,
    private val blobs: BlobTransport,
    private val files: MediaFiles,
) : PhotoOutbox {

    override suspend fun upload(conversationId: Id, local: String, mime: String): Id {
        val bytes = withContext(Dispatchers.IO) {
            files.outboxFile(local)?.readBytes() ?: throw IOException("photo gone")
        }
        val ticket = api.startChatMedia(
            conversationId,
            ChatMediaUploadRequest(kind = ChatMediaUploadRequest.IMAGE, mime = mime, bytes = bytes.size.toLong()),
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

    companion object {
        /** A stored chat photo is a WebP of at most 1600 px a side, well under this. */
        const val MAX_FETCH_BYTES = 6L * 1024 * 1024

        /** The shown copies' share of the cache. */
        const val SHOWN_MAX_BYTES = 60L * 1024 * 1024
    }
}
