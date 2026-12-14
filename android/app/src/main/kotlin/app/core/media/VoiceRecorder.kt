package app.core.media

import android.content.Context
import android.media.MediaRecorder
import android.os.Build
import android.os.SystemClock
import app.core.common.Diag
import java.io.File

/** A finished recording: its outbox file's name ([MediaFiles]), its type and length. */
data class VoiceTake(val local: String, val mime: String, val durationMs: Long)

/** The microphone, as the chat screen drives it: one recording at a time. */
interface VoiceCapture {
    val recording: Boolean

    /** Starts; false when the microphone could not open. [onMaxReached]: it stopped on its own at the limit. */
    fun start(onMaxReached: () -> Unit): Boolean

    /** Stops and keeps it; null when too short or failed (nothing is kept). */
    fun stop(): VoiceTake?

    /** Stops and throws it away. */
    fun cancel()

    fun elapsedMs(): Long

    /** The level since the last call, 0..1. */
    fun level(): Float
}

/**
 * One recording at a time, from the microphone to an AAC file in an MPEG-4
 * container (what the server takes as `audio/mp4`): mono, speech quality,
 * small enough that two minutes stay well under the server's limit.
 *
 * Not thread-safe: the chat screen drives it from the main thread.
 */
class VoiceRecorder(
    private val context: Context,
    private val files: MediaFiles,
    private val diag: Diag,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
    /** The bounds the server holds this kind of recording to (a message's by default; a voice answer's are shorter). */
    private val minMs: Long = MIN_MS,
    private val maxMs: Long = MAX_MS,
    private val maxBytes: Long = MAX_BYTES,
) : VoiceCapture {

    private var recorder: MediaRecorder? = null
    private var file: File? = null
    private var startedAt = 0L

    override val recording: Boolean get() = recorder != null

    /** How long the current recording has run, in ms (0 when none). */
    override fun elapsedMs(): Long = if (recorder != null) elapsed() - startedAt else 0L

    /**
     * Starts recording ([maxMs] at most; [onMaxReached] is called when the
     * recorder stopped on its own there). Returns false when the microphone
     * could not be opened (in use by a call, or refused).
     */
    override fun start(onMaxReached: () -> Unit): Boolean {
        cancel()
        val out = files.newRecording(EXTENSION)
        val next = newRecorder()
        return try {
            next.setAudioSource(MediaRecorder.AudioSource.MIC)
            next.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            next.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            next.setAudioChannels(1)
            next.setAudioSamplingRate(SAMPLE_RATE)
            next.setAudioEncodingBitRate(BIT_RATE)
            next.setMaxDuration(maxMs.toInt())
            next.setOutputFile(out.absolutePath)
            next.setOnInfoListener { _, what, _ ->
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) onMaxReached()
            }
            next.prepare()
            next.start()
            recorder = next
            file = out
            startedAt = elapsed()
            true
        } catch (e: Exception) {
            // IllegalStateException, IOException, RuntimeException: the microphone is busy or refused.
            diag.warn(AREA, "recorder did not start: ${e.javaClass.simpleName}")
            runCatching { next.release() }
            out.delete()
            false
        }
    }

    /**
     * Stops and keeps the recording, unless it is shorter than [minMs] or
     * the recorder failed (then it is deleted and null comes back).
     */
    override fun stop(): VoiceTake? {
        val current = recorder ?: return null
        val out = file
        val duration = (elapsed() - startedAt).coerceAtMost(maxMs)
        recorder = null
        file = null
        val ok = try {
            current.stop()
            true
        } catch (e: RuntimeException) {
            // Stopped before any audio was written.
            false
        } finally {
            runCatching { current.release() }
        }
        if (out == null) return null
        if (!ok || duration < minMs || out.length() < MIN_BYTES || out.length() > maxBytes) {
            out.delete()
            return null
        }
        return VoiceTake(out.name, MIME, duration)
    }

    /** Stops and throws the recording away. */
    override fun cancel() {
        val current = recorder ?: return
        val out = file
        recorder = null
        file = null
        runCatching { current.stop() }
        runCatching { current.release() }
        out?.delete()
    }

    /** The microphone's level since the last call, 0..1, for the recording bar. */
    override fun level(): Float {
        val current = recorder ?: return 0f
        val amplitude = runCatching { current.maxAmplitude }.getOrDefault(0)
        return (amplitude / MAX_AMPLITUDE).coerceIn(0f, 1f)
    }

    private fun newRecorder(): MediaRecorder =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            MediaRecorder(context)
        } else {
            @Suppress("DEPRECATION")
            MediaRecorder()
        }

    companion object {
        private const val AREA = "Voice"
        const val MIME = "audio/mp4"
        const val EXTENSION = "m4a"

        /** The server's bounds (shared/api/chat.ts). */
        const val MIN_MS = 500L
        const val MAX_MS = 120_000L
        const val MIN_BYTES = 64L
        const val MAX_BYTES = 2_500_000L

        private const val SAMPLE_RATE = 22_050
        private const val BIT_RATE = 32_000
        private const val MAX_AMPLITUDE = 20_000f
    }
}
