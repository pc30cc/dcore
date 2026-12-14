package app.core.media

import androidx.compose.runtime.staticCompositionLocalOf
import app.core.common.Diag
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest

/**
 * The voice answers of profiles (a card's, one's own), one at a time across
 * the app: fetched from their signed links and kept in the cache, so a second
 * play needs no network. A recording never changes under its address (a new
 * one has a new address), so the cache is keyed by the address without its
 * signature, which changes every day.
 */
class ProfileVoice(
    scope: CoroutineScope,
    private val blobs: BlobTransport,
    private val dir: File,
    engine: VoiceEngine,
    diag: Diag,
    private val keep: Int = KEEP,
) {
    private val _failures = MutableSharedFlow<Boolean>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    /** A recording that could not be played; true when the phone was offline. */
    val failures: SharedFlow<Boolean> = _failures.asSharedFlow()

    private val player = VoicePlayer(scope, { _, _ -> null }, engine, diag, onFailed = { offline -> _failures.tryEmit(offline) })

    /** What plays, by the recording's [keyOf] its link. */
    val state: StateFlow<VoicePlayback?> = player.state

    /** Plays [url] (a tap on the one playing pauses it, on another stops the first). */
    fun toggle(url: String, durationMs: Long?) = player.toggle(keyOf(url), durationMs) { file(url) }

    /** Plays a file on this phone (a recording before it is saved) under [key]. */
    fun toggleFile(key: String, durationMs: Long?, file: suspend () -> File?) = player.toggle(key, durationMs, file)

    fun stop() = player.stop()

    /** Pauses what plays, keeping its place (the screen went to the background). */
    fun pause() = player.pause()

    /** The cached file of [url], fetched first when it is not there. Throws [app.core.net.ApiError] when it cannot be fetched. */
    internal suspend fun file(url: String): File? {
        val out = withContext(Dispatchers.IO) {
            dir.mkdirs()
            File(dir, nameOf(keyOf(url)))
        }
        if (withContext(Dispatchers.IO) { out.isFile && out.length() > 0 }) {
            withContext(Dispatchers.IO) { out.setLastModified(System.currentTimeMillis()) }
            return out
        }
        val bytes = blobs.get(url, MAX_FETCH_BYTES)
        if (bytes.isEmpty()) return null
        return withContext(Dispatchers.IO) {
            val part = File(dir, "${out.name}.part")
            part.writeBytes(bytes)
            if (!part.renameTo(out)) {
                part.delete()
                return@withContext null
            }
            trim()
            out
        }
    }

    /** The [keep] most recently played stay; the rest go. */
    private fun trim() {
        val files = dir.listFiles { f -> f.isFile && !f.name.endsWith(".part") }.orEmpty()
        if (files.size <= keep) return
        files.sortedByDescending { it.lastModified() }.drop(keep).forEach { it.delete() }
    }

    companion object {
        /** A voice answer is at most 640 KB on the server; anything longer is not one. */
        const val MAX_FETCH_BYTES = 1L * 1024 * 1024
        const val KEEP = 40

        /** A recording's address without its signature (what stays the same from one day's link to the next). */
        fun keyOf(url: String): String = url.substringBefore('?').substringBefore('#')

        private fun nameOf(key: String): String =
            MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).joinToString("") { "%02x".format(it) }.take(40)
    }
}

/** The app's [ProfileVoice]; null where nothing plays (previews, tests): the card then says playing is not available. */
val LocalProfileVoice = staticCompositionLocalOf<ProfileVoice?> { null }
