package app.core.media

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import androidx.activity.result.contract.ActivityResultContract
import androidx.annotation.OptIn
import androidx.core.content.FileProvider
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.model.ProfileVideoUpload
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.roundToLong

/** The part of a clip that is kept, in milliseconds from its start. */
data class TrimWindow(val startMs: Long, val endMs: Long) {
    val lengthMs: Long get() = endMs - startMs
}

/**
 * Where a long clip is cut: a window of the longest length allowed, its start
 * chosen on a slider. A clip no longer than that (with [GRACE_MS] of slack, a
 * camera stopping a little after its limit) is kept whole.
 */
object VideoTrim {
    /** How far past the limit a clip may run and still be kept whole. */
    const val GRACE_MS = 500L

    fun needsTrim(durationMs: Long, maxMs: Long): Boolean = durationMs > maxMs + GRACE_MS

    /** The latest start a window of [maxMs] can have; 0 for a clip kept whole. */
    fun maxStartMs(durationMs: Long, maxMs: Long): Long =
        if (needsTrim(durationMs, maxMs)) (durationMs - maxMs).coerceAtLeast(0) else 0

    /** The window starting at [startMs] (held inside the clip), or the whole clip when it needs no trim. */
    fun window(durationMs: Long, maxMs: Long, startMs: Long = 0): TrimWindow {
        if (!needsTrim(durationMs, maxMs)) return TrimWindow(0, durationMs.coerceAtLeast(0))
        val start = startMs.coerceIn(0, maxStartMs(durationMs, maxMs))
        return TrimWindow(start, start + maxMs)
    }

    /** The start a slider at [fraction] (0..1) stands for. */
    fun startAt(fraction: Float, durationMs: Long, maxMs: Long): Long =
        (fraction.coerceIn(0f, 1f) * maxStartMs(durationMs, maxMs)).roundToLong()

    /** Where a window starting at [startMs] puts the slider (0..1). */
    fun fractionOf(startMs: Long, durationMs: Long, maxMs: Long): Float {
        val max = maxStartMs(durationMs, maxMs)
        return if (max <= 0) 0f else (startMs.toFloat() / max).coerceIn(0f, 1f)
    }
}

/** The output's size: a short side of at most [SHORT_SIDE], never scaled up. */
object ClipScale {
    const val SHORT_SIDE = 720

    /** The short side to scale to, or null when the source's is already that or less (kept as it is). */
    fun shortSide(width: Int, height: Int): Int? {
        val short = minOf(width, height)
        return if (short > SHORT_SIDE) SHORT_SIDE else null
    }
}

/** A picked or recorded clip as the phone reads it. */
data class SourceVideo(val durationMs: Long, val width: Int, val height: Int)

/** What making the clip came to. */
sealed interface ClipResult {
    /** The clip to upload, [durationMs] long. */
    data class Made(val file: File, val durationMs: Long) : ClipResult

    /** Larger than the server takes (25 MiB): nothing kept. */
    data object TooLarge : ClipResult

    /** Shorter than a second. */
    data object TooShort : ClipResult

    /** Not a video this phone could read or encode. */
    data object Unreadable : ClipResult
}

/** Reads a clip and makes the one to upload from it. */
interface VideoClipMaker {
    /** The clip's length and size; null when it is not a video this phone can read. */
    suspend fun probe(source: Uri): SourceVideo?

    /** The [window] of [source] as an MP4: short side at most 720, H.264 and AAC. */
    suspend fun make(source: Uri, video: SourceVideo, window: TrimWindow): ClipResult

    /** A new file for the camera to record into, and its address for the camera app. */
    suspend fun newCapture(): Pair<File, Uri>?

    /** A recording or a made clip no longer needed; deleted off the caller's thread. */
    fun discard(file: File)
}

/**
 * [VideoClipMaker] with the platform's metadata reader and media3's
 * Transformer, in [dir] (the cache): `capture-*.mp4` for the camera,
 * `clip-*.mp4` for what is uploaded.
 */
@OptIn(UnstableApi::class)
class TransformerClips(
    private val context: Context,
    private val dir: File,
    private val diag: Diag,
) : VideoClipMaker {

    /** Deletes files off the main thread; it outlives whoever let them go. */
    private val cleanup = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override suspend fun probe(source: Uri): SourceVideo? = withContext(Dispatchers.IO) {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(context, source)
            if (retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) != "yes") return@withContext null
            val duration = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: return@withContext null
            val width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
            val height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
            SourceVideo(duration, width, height)
        } catch (e: Exception) {
            diag.warn(AREA, "probe failed: ${e.javaClass.simpleName}")
            null
        } finally {
            runCatching { retriever.release() }
        }
    }

    override suspend fun make(source: Uri, video: SourceVideo, window: TrimWindow): ClipResult {
        val out = withContext(Dispatchers.IO) {
            dir.mkdirs()
            File(dir, "clip-${UUID.randomUUID()}.mp4")
        }
        val item = MediaItem.Builder().setUri(source).apply {
            if (window.startMs > 0 || window.endMs < video.durationMs) {
                setClippingConfiguration(
                    MediaItem.ClippingConfiguration.Builder()
                        .setStartPositionMs(window.startMs)
                        .setEndPositionMs(window.endMs)
                        .build(),
                )
            }
        }.build()
        val scale = ClipScale.shortSide(video.width, video.height)
        val effects = if (scale != null) Effects(emptyList(), listOf(Presentation.createForShortSide(scale))) else Effects.EMPTY
        val edited = EditedMediaItem.Builder(item).setEffects(effects).build()
        return try {
            checked(runCatchingUnlessCancelled { export(edited, out) }.getOrNull(), out, window)
        } catch (e: CancellationException) {
            // Transformer leaves a cancelled export's file in place.
            discard(out)
            throw e
        }
    }

    private suspend fun checked(result: ExportResult?, out: File, window: TrimWindow): ClipResult {
        val size = if (result == null) 0L else withContext(Dispatchers.IO) { out.length() }
        val length = result?.approximateDurationMs?.takeIf { it > 0 } ?: window.lengthMs
        val refused = when {
            result == null || size <= 0 -> ClipResult.Unreadable
            size > ProfileVideoUpload.MAX_BYTES -> ClipResult.TooLarge
            length < MIN_MS -> ClipResult.TooShort
            else -> null
        }
        if (refused != null) {
            withContext(Dispatchers.IO) { out.delete() }
            return refused
        }
        return ClipResult.Made(out, length)
    }

    /**
     * Runs one export on the main looper (Transformer's thread); cancelling
     * the caller cancels it, and its file is deleted once it has stopped.
     */
    private suspend fun export(edited: EditedMediaItem, out: File): ExportResult = withContext(Dispatchers.Main) {
        suspendCancellableCoroutine { continuation ->
            val transformer = Transformer.Builder(context)
                .setVideoMimeType(MimeTypes.VIDEO_H264)
                .setAudioMimeType(MimeTypes.AUDIO_AAC)
                .setEncoderFactory(
                    DefaultEncoderFactory.Builder(context)
                        .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(VIDEO_BITRATE).build())
                        .build(),
                )
                .addListener(object : Transformer.Listener {
                    override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                        if (continuation.isActive) continuation.resume(exportResult)
                    }

                    override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                        diag.warn(AREA, "export failed: ${exportException.errorCodeName}")
                        if (continuation.isActive) continuation.resumeWithException(exportException)
                    }
                })
                .build()
            continuation.invokeOnCancellation {
                Handler(Looper.getMainLooper()).post {
                    transformer.cancel()
                    discard(out)
                }
            }
            transformer.start(edited, out.path)
        }
    }

    override suspend fun newCapture(): Pair<File, Uri>? = withContext(Dispatchers.IO) {
        runCatching {
            val folder = File(context.cacheDir, CAPTURE_FOLDER).apply { mkdirs() }
            val file = File(folder, "capture-${UUID.randomUUID()}.mp4")
            file to FileProvider.getUriForFile(context, authority(context), file)
        }.onFailure { diag.warn(AREA, "no capture file: ${it.javaClass.simpleName}") }.getOrNull()
    }

    override fun discard(file: File) {
        cleanup.launch { runCatching { file.delete() } }
    }

    /** Clips and captures left behind (a process that died mid-way): older than a day, deleted. */
    fun sweep(nowMillis: Long) {
        listOf(dir, File(context.cacheDir, CAPTURE_FOLDER)).forEach { folder ->
            folder.listFiles()?.forEach { file -> if (file.isFile && nowMillis - file.lastModified() > SWEEP_AFTER_MS) file.delete() }
        }
    }

    companion object {
        private const val AREA = "VideoClips"
        private const val VIDEO_BITRATE = 2_500_000
        private const val MIN_MS = 1_000L
        private const val SWEEP_AFTER_MS = 24 * 60 * 60_000L

        /** The cache folder the camera records into; the only one [authority] shares (res/xml/video_capture_paths.xml). */
        const val CAPTURE_FOLDER = "video-capture"

        /** The FileProvider that lends the camera app a file to record into. */
        fun authority(context: Context): String = "${context.packageName}.videocapture"
    }
}

/**
 * The system camera recording a video into the given file, at most
 * [maxSeconds] long (the camera app stops there). A camera app that ignores
 * the file and keeps the video elsewhere names it in its answer
 * ([Outcome.data]).
 */
class CaptureProfileVideo(private val maxSeconds: () -> Int) : ActivityResultContract<Uri, CaptureProfileVideo.Outcome>() {
    /** Whether the camera says it recorded, and where, when it says so. */
    data class Outcome(val recorded: Boolean, val data: Uri?)

    override fun createIntent(context: Context, input: Uri): Intent =
        Intent(MediaStore.ACTION_VIDEO_CAPTURE)
            .putExtra(MediaStore.EXTRA_OUTPUT, input)
            .putExtra(MediaStore.EXTRA_DURATION_LIMIT, maxSeconds())
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)

    override fun parseResult(resultCode: Int, intent: Intent?): Outcome =
        Outcome(recorded = resultCode == Activity.RESULT_OK, data = intent?.data.takeIf { resultCode == Activity.RESULT_OK })
}
