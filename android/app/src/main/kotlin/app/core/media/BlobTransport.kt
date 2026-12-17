package app.core.media

import app.core.model.Problem
import app.core.model.UploadTarget
import app.core.net.ApiError
import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.HttpTimeoutConfig
import io.ktor.client.plugins.onUpload
import io.ktor.client.plugins.timeout
import io.ktor.client.request.headers
import io.ktor.client.request.prepareGet
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsChannel
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.content.ByteArrayContent
import io.ktor.http.content.OutgoingContent
import io.ktor.http.contentLength
import io.ktor.http.isSuccess
import io.ktor.utils.io.ByteWriteChannel
import io.ktor.utils.io.readRemaining
import io.ktor.utils.io.writeFully
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.io.readByteArray
import java.io.File

/**
 * Where an upload's bytes go, and a recording's come from: the presigned URL
 * the server handed out, never the API itself. Nothing of the session travels with it (no
 * `Authorization`, no client headers): the URL's signature is the only
 * credential, and it names the photo, never the person.
 */
interface BlobTransport {
    /**
     * Sends [body] to [target] with the headers the server signed.
     * [onProgress] gets 0..1 as bytes leave the phone. Throws [ApiError] on
     * failure ([ApiError.Network] when there was no answer).
     */
    suspend fun put(target: UploadTarget, body: ByteArray, contentType: String, onProgress: (Float) -> Unit = {})

    /**
     * Sends the file at [file] as [put] sends bytes. This default reads it
     * whole; [HttpBlobTransport] streams it from the disk, with no limit on
     * the whole request (a large file on a slow uplink takes as long as it
     * takes), only on a connection that stops moving.
     */
    suspend fun putFile(target: UploadTarget, file: File, contentType: String, onProgress: (Float) -> Unit = {}) {
        val body = withContext(Dispatchers.IO) { file.readBytes() }
        put(target, body, contentType, onProgress)
    }

    /**
     * The bytes at a presigned GET [url], at most [maxBytes] (a longer body
     * is refused, `413`). Throws [ApiError] on failure, as [put] does.
     */
    suspend fun get(url: String, maxBytes: Long): ByteArray
}

/** [BlobTransport] over plain HTTP(S), on its own client so no API header or token can leak into it. */
class HttpBlobTransport(engine: HttpClientEngine) : BlobTransport {

    private val http = HttpClient(engine) {
        expectSuccess = false
        install(HttpTimeout) {
            connectTimeoutMillis = 15_000
            // A slow uplink moves a 1-2 MB photo in well under this.
            requestTimeoutMillis = 120_000
            socketTimeoutMillis = SOCKET_TIMEOUT_MS
        }
    }

    override suspend fun put(target: UploadTarget, body: ByteArray, contentType: String, onProgress: (Float) -> Unit) {
        val answer = try {
            http.request(target.url) {
                method = HttpMethod.parse(target.method.uppercase())
                headers {
                    target.headers.forEach { (name, value) ->
                        // Content-Type travels with the body, below; the length and host are the
                        // engine's to set (the body is exactly the size the ticket was asked for).
                        if (ENGINE_HEADERS.none { it.equals(name, ignoreCase = true) }) append(name, value)
                    }
                }
                val type = target.headers.entries.firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value ?: contentType
                setBody(ByteArrayContent(body, ContentType.parse(type)))
                onUpload { sent, total ->
                    val all = total ?: body.size.toLong()
                    if (all > 0) onProgress((sent.toFloat() / all).coerceIn(0f, 1f))
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            throw ApiError.Network(error)
        }
        if (!answer.status.isSuccess()) {
            // Storage answers in XML or plain text: keep the status, not the body.
            runCatching { answer.bodyAsText() }
            throw ApiError.Http(answer.status.value, Problem(status = answer.status.value, code = null))
        }
        onProgress(1f)
    }

    override suspend fun putFile(target: UploadTarget, file: File, contentType: String, onProgress: (Float) -> Unit) {
        val type = target.headers.entries.firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value ?: contentType
        val length = withContext(Dispatchers.IO) { file.length() }
        val body = object : OutgoingContent.WriteChannelContent() {
            override val contentLength: Long = length
            override val contentType: ContentType = ContentType.parse(type)

            override suspend fun writeTo(channel: ByteWriteChannel) {
                withContext(Dispatchers.IO) { file.inputStream() }.use { input ->
                    val buffer = ByteArray(CHUNK)
                    while (true) {
                        val read = withContext(Dispatchers.IO) { input.read(buffer) }
                        if (read < 0) break
                        channel.writeFully(buffer, 0, read)
                    }
                }
            }
        }
        val answer = try {
            http.request(target.url) {
                method = HttpMethod.parse(target.method.uppercase())
                headers {
                    target.headers.forEach { (name, value) ->
                        if (ENGINE_HEADERS.none { it.equals(name, ignoreCase = true) }) append(name, value)
                    }
                }
                setBody(body)
                timeout {
                    // Up to 25 MiB: only a socket that stays silent ends it.
                    requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                    socketTimeoutMillis = SOCKET_TIMEOUT_MS
                }
                onUpload { sent, total ->
                    val all = total ?: length
                    if (all > 0) onProgress((sent.toFloat() / all).coerceIn(0f, 1f))
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            throw ApiError.Network(error)
        }
        if (!answer.status.isSuccess()) {
            runCatching { answer.bodyAsText() }
            throw ApiError.Http(answer.status.value, Problem(status = answer.status.value, code = null))
        }
        onProgress(1f)
    }

    override suspend fun get(url: String, maxBytes: Long): ByteArray {
        val bytes = try {
            http.prepareGet(url).execute { response ->
                if (!response.status.isSuccess()) {
                    runCatching { response.bodyAsText() }
                    throw ApiError.Http(response.status.value, Problem(status = response.status.value, code = null))
                }
                val declared = response.contentLength()
                if (declared != null && declared > maxBytes) throw ApiError.Http(TOO_LARGE, Problem(status = TOO_LARGE, code = null))
                response.bodyAsChannel().readRemaining(maxBytes + 1).readByteArray()
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (refused: ApiError) {
            throw refused
        } catch (error: Exception) {
            throw ApiError.Network(error)
        }
        if (bytes.size > maxBytes) throw ApiError.Http(TOO_LARGE, Problem(status = TOO_LARGE, code = null))
        return bytes
    }

    internal companion object {
        /** No byte moving either way for this long ends a request. */
        const val SOCKET_TIMEOUT_MS = 30_000L
        private const val TOO_LARGE = 413
        private const val CHUNK = 64 * 1024
        private val ENGINE_HEADERS = listOf("Content-Type", "Content-Length", "Host", "Transfer-Encoding")
    }
}
