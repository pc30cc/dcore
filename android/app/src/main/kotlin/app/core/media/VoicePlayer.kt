package app.core.media

import android.media.AudioAttributes
import android.media.MediaPlayer
import app.core.common.Diag
import app.core.model.Id
import app.core.model.MessageMedia
import app.core.net.ServerApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Where a voice message's sound (or a photo message's picture) is: this
 * phone's own file while it is on its way, the played copy once it was sent
 * or fetched, else fetched now through the conversation's short-lived link
 * (the message itself carries no address, and a link is asked only to play
 * or show). [maxFetchBytes] bounds one fetch, [keepBytes] the copies kept.
 */
class MediaSource(
    private val api: ServerApi,
    private val blobs: BlobTransport,
    private val files: MediaFiles,
    private val maxFetchBytes: Long = MAX_FETCH_BYTES,
    private val keepBytes: Long = MediaFiles.PLAYED_MAX_BYTES,
) {
    /** The file to play or show, or null when the message has none. Throws [app.core.net.ApiError] when it cannot be fetched. */
    suspend fun file(conversationId: Id, media: MessageMedia): File? {
        media.local?.let { local -> files.outboxFile(local)?.let { return it } }
        val id = media.id ?: return null
        withContext(Dispatchers.IO) { files.played(id) }?.let { cached ->
            cached.setLastModified(System.currentTimeMillis())
            return cached
        }
        val link = api.chatMediaLink(conversationId, id)
        val bytes = blobs.get(link.url, maxFetchBytes)
        return withContext(Dispatchers.IO) {
            val out = files.playedFile(id) ?: return@withContext null
            val part = File(out.parentFile, "${out.name}.part")
            part.writeBytes(bytes)
            if (!part.renameTo(out)) {
                part.delete()
                return@withContext null
            }
            files.trim(keepBytes)
            out
        }
    }

    companion object {
        /** A recording is at most 2.5 MB on the server; anything longer is not one. */
        const val MAX_FETCH_BYTES = 3L * 1024 * 1024
    }
}

/** The sound itself, behind an interface so the player's states are testable without a device. */
interface VoiceEngine {
    /** Starts [file] from its beginning; returns its length in ms. Throws when it cannot be played. */
    fun start(file: File, onEnd: () -> Unit, onError: () -> Unit): Long
    fun pause()
    fun resume()
    fun positionMs(): Long
    fun release()
}

/** [VoiceEngine] over [MediaPlayer], as speech. */
class MediaVoiceEngine : VoiceEngine {
    private var player: MediaPlayer? = null

    override fun start(file: File, onEnd: () -> Unit, onError: () -> Unit): Long {
        release()
        val next = MediaPlayer()
        try {
            next.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            next.setDataSource(file.absolutePath)
            next.setOnCompletionListener { onEnd() }
            next.setOnErrorListener { _, _, _ ->
                onError()
                true
            }
            next.prepare()
            next.start()
        } catch (e: Exception) {
            next.release()
            throw e
        }
        player = next
        return next.duration.toLong().coerceAtLeast(0)
    }

    override fun pause() {
        runCatching { player?.takeIf { it.isPlaying }?.pause() }
    }

    override fun resume() {
        runCatching { player?.start() }
    }

    override fun positionMs(): Long = runCatching { player?.currentPosition?.toLong() }.getOrNull() ?: 0L

    override fun release() {
        player?.let { runCatching { it.release() } }
        player = null
    }
}

/** What is playing: the message [key], where it is, and whether it is still being fetched. */
data class VoicePlayback(
    val key: String,
    val playing: Boolean,
    val loading: Boolean,
    val positionMs: Long = 0,
    val durationMs: Long = 0,
) {
    /** How much is played, 0..1. */
    val progress: Float get() = if (durationMs > 0) (positionMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f
}

/**
 * One voice message at a time, for one thread: a tap plays, a tap on the one
 * playing pauses, a tap on another stops the first. [onFailed] hears a
 * message that could not be fetched or played.
 */
class VoicePlayer(
    private val scope: CoroutineScope,
    private val source: suspend (Id, MessageMedia) -> File?,
    private val engine: VoiceEngine,
    private val diag: Diag,
    private val onFailed: (offline: Boolean) -> Unit = {},
    private val tickMs: Long = TICK_MS,
) {
    private val _state = MutableStateFlow<VoicePlayback?>(null)
    val state: StateFlow<VoicePlayback?> = _state.asStateFlow()

    private var job: Job? = null

    fun toggle(key: String, conversationId: Id, media: MessageMedia) = toggle(key, media.durationMs) { source(conversationId, media) }

    /** As above, for any recording: [fetch] gives the file to play (null: nothing to play; throws when it cannot be fetched). */
    fun toggle(key: String, durationMs: Long?, fetch: suspend () -> File?) {
        val current = _state.value
        if (current != null && current.key == key && !current.loading) {
            if (current.playing) {
                engine.pause()
                _state.value = current.copy(playing = false, positionMs = engine.positionMs())
            } else {
                engine.resume()
                _state.value = current.copy(playing = true)
                follow(key)
            }
            return
        }
        if (current?.key == key) return
        stop()
        _state.value = VoicePlayback(key, playing = false, loading = true, durationMs = durationMs ?: 0)
        job = scope.launch {
            val file = try {
                fetch()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                diag.warn(AREA, "voice not fetched: ${e.javaClass.simpleName}")
                failed(key, offline = e is app.core.net.ApiError.Network)
                return@launch
            }
            if (file == null || _state.value?.key != key) {
                if (file == null) failed(key, offline = false)
                return@launch
            }
            val length = try {
                engine.start(file, onEnd = { ended(key) }, onError = { failed(key, offline = false) })
            } catch (e: Exception) {
                diag.warn(AREA, "voice not played: ${e.javaClass.simpleName}")
                failed(key, offline = false)
                return@launch
            }
            _state.value = VoicePlayback(key, playing = true, loading = false, durationMs = length.takeIf { it > 0 } ?: (durationMs ?: 0))
            tick(key)
        }
    }

    /** Stops whatever plays (the screen left, a recording starts). */
    fun stop() {
        job?.cancel()
        job = null
        engine.release()
        _state.value = null
    }

    /** Pauses what plays, keeping its place (the app went to the background). */
    fun pause() {
        val current = _state.value ?: return
        if (current.loading) {
            stop()
            return
        }
        if (!current.playing) return
        job?.cancel()
        engine.pause()
        _state.value = current.copy(playing = false, positionMs = engine.positionMs())
    }

    private fun follow(key: String) {
        job?.cancel()
        job = scope.launch { tick(key) }
    }

    private suspend fun tick(key: String) {
        while (scope.isActive) {
            val current = _state.value
            if (current?.key != key || !current.playing) return
            _state.value = current.copy(positionMs = engine.positionMs().coerceAtMost(current.durationMs.takeIf { it > 0 } ?: Long.MAX_VALUE))
            delay(tickMs)
        }
    }

    private fun ended(key: String) {
        if (_state.value?.key != key) return
        job?.cancel()
        job = null
        engine.release()
        _state.value = null
    }

    private fun failed(key: String, offline: Boolean) {
        if (_state.value?.key != key) return
        job?.cancel()
        job = null
        engine.release()
        _state.value = null
        onFailed(offline)
    }

    companion object {
        private const val AREA = "Voice"
        const val TICK_MS = 100L
    }
}
