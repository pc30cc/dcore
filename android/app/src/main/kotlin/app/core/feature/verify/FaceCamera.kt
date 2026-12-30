package app.core.feature.verify

import android.content.Context
import android.util.Range
import androidx.camera.compose.CameraXViewfinder
import androidx.camera.core.AspectRatio
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.MirrorMode
import androidx.camera.core.Preview
import androidx.camera.core.SurfaceRequest
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.video.FallbackStrategy
import androidx.camera.video.FileOutputOptions
import androidx.camera.video.Quality
import androidx.camera.video.QualitySelector
import androidx.camera.video.Recorder
import androidx.camera.video.VideoCapture
import androidx.camera.video.VideoRecordEvent
import androidx.camera.viewfinder.core.ImplementationMode
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.Observer
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.core.LocalAppGraph
import app.core.common.Diag
import app.core.model.VerificationUpload
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

/** What the front camera is doing. */
enum class FaceSight {
    /** On its way: nothing to see yet. */
    Opening,

    /** It shows the person. */
    Ready,

    /** Another app, or a call, holds it; it comes back by itself once it is free. */
    Taken,

    /** This phone has none the check can film with. */
    Missing,
}

/** How a film ended. */
enum class FilmEnd {
    /** The file is whole. */
    Whole,

    /** It reached the largest size the server takes before its time was over. */
    TooHeavy,

    /** The camera or its writer gave up. */
    Broken,
}

/**
 * The front camera as the face check needs it: a picture on the screen, and
 * films without sound. An interface, so the page and what decides for it are
 * tested where there is no camera; [rememberFrontCamera] is the real one.
 */
@Stable
interface FaceCamera {
    val sight: FaceSight

    /** What it sees, like a mirror, filling [modifier]. */
    @Composable
    fun Picture(modifier: Modifier)

    /**
     * Films [millis] into [file], in one piece, and returns once the file is
     * closed. [rolling] is called when its first picture is in: what the
     * person is asked for starts with the film, not with the tap. Cancelled,
     * it stops and leaves no file.
     */
    suspend fun film(file: File, millis: Long, rolling: () -> Unit): FilmEnd
}

/**
 * The phone's front camera, open as long as this stays on a screen in
 * front, from when it is [allowed] on. [bitRate] is the film's; another one
 * opens it anew.
 */
@Composable
fun rememberFrontCamera(bitRate: Int, allowed: Boolean): FaceCamera {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val diag = LocalAppGraph.current.diag
    val camera = remember(context, bitRate) { FrontCamera(context.applicationContext, bitRate, diag) }
    LaunchedEffect(camera, owner, allowed) { if (allowed) camera.open(owner) }
    return camera
}

/**
 * [FaceCamera] with CameraX: a preview and a film of the same shape (9:16),
 * 720 x 1280 in H.264. The file is what the lens saw: not mirrored, however
 * the screen shows it, so left and right are the person's own.
 */
private class FrontCamera(private val context: Context, private val bitRate: Int, private val diag: Diag) : FaceCamera {
    override var sight by mutableStateOf(FaceSight.Opening)
        private set
    private var surface by mutableStateOf<SurfaceRequest?>(null)
    private var capture: VideoCapture<Recorder>? = null

    @Composable
    override fun Picture(modifier: Modifier) {
        // Inside the page (a texture), not behind it: the cover and the ring lie over it on every phone.
        surface?.let { CameraXViewfinder(it, modifier, implementationMode = ImplementationMode.EMBEDDED, contentScale = ContentScale.Crop) }
    }

    /** Opens it for [owner] and follows it until cancelled; then it is given back. */
    suspend fun open(owner: LifecycleOwner) {
        val provider = try {
            ProcessCameraProvider.awaitInstance(context)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return missing("start", e)
        }
        val preview = Preview.Builder().setResolutionSelector(SHAPE).build()
        val film = VideoCapture.Builder(recorder())
            .setMirrorMode(MirrorMode.MIRROR_MODE_OFF)
            .setTargetFrameRate(FRAMES)
            .build()
        try {
            if (!provider.hasCamera(FRONT)) return missing("none", null)
            preview.setSurfaceProvider { surface = it }
            val states = provider.bindToLifecycle(owner, FRONT, preview, film).cameraInfo.cameraState
            capture = film
            val follow = Observer<CameraState> { sight = sightOf(it) }
            states.observeForever(follow)
            try {
                awaitCancellation()
            } finally {
                states.removeObserver(follow)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // A camera that cannot film this shape and show itself at once, or one the phone's owner has locked.
            missing("bind", e)
        } finally {
            capture = null
            surface = null
            provider.unbind(preview, film)
        }
    }

    private fun recorder(): Recorder = Recorder.Builder()
        .setExecutor(ContextCompat.getMainExecutor(context))
        // Never a larger picture than the server opens.
        .setQualitySelector(QualitySelector.from(Quality.HD, FallbackStrategy.lowerQualityThan(Quality.HD)))
        .setAspectRatio(AspectRatio.RATIO_16_9)
        .setTargetVideoEncodingBitRate(bitRate)
        .build()

    private fun missing(what: String, e: Exception?) {
        diag.warn(AREA, "no camera ($what${e?.let { ", ${it.javaClass.simpleName}" }.orEmpty()})")
        sight = FaceSight.Missing
    }

    private fun sightOf(state: CameraState): FaceSight {
        val error = state.error?.code
        if (error != null) diag.info(AREA, "camera ${state.type}, error $error")
        return when (error) {
            CameraState.ERROR_CAMERA_IN_USE, CameraState.ERROR_MAX_CAMERAS_IN_USE, CameraState.ERROR_DO_NOT_DISTURB_MODE_ENABLED -> FaceSight.Taken
            CameraState.ERROR_CAMERA_DISABLED, CameraState.ERROR_CAMERA_FATAL_ERROR, CameraState.ERROR_CAMERA_REMOVED,
            CameraState.ERROR_STREAM_CONFIG,
            -> FaceSight.Missing
            // No error, or one it gets over by itself.
            else -> if (state.type == CameraState.Type.OPEN) FaceSight.Ready else FaceSight.Opening
        }
    }

    override suspend fun film(file: File, millis: Long, rolling: () -> Unit): FilmEnd {
        val film = capture ?: return FilmEnd.Broken
        val into = FileOutputOptions.Builder(file).setDurationLimitMillis(millis).setFileSizeLimit(VerificationUpload.MAX_BYTES).build()
        return suspendCancellableCoroutine { waiting ->
            val rolled = AtomicBoolean()
            val recording = try {
                // Without a word about sound: the film has none, and the microphone is never asked for.
                film.output.prepareRecording(context, into).start(ContextCompat.getMainExecutor(context)) { event ->
                    when (event) {
                        is VideoRecordEvent.Status -> if (event.recordingStats.recordedDurationNanos > 0 && waiting.isActive && rolled.compareAndSet(false, true)) rolling()
                        is VideoRecordEvent.Finalize -> {
                            diag.info(AREA, "film over: error ${event.error}, ${event.recordingStats.recordedDurationNanos / NANOS} ms, ${event.recordingStats.numBytesRecorded} bytes")
                            // Written to the end only now; nobody waits for it any more.
                            if (waiting.isActive) waiting.resume(endOf(event)) else file.delete()
                        }
                    }
                }
            } catch (e: Exception) {
                diag.warn(AREA, "film did not start (${e.javaClass.simpleName})")
                waiting.resume(FilmEnd.Broken)
                return@suspendCancellableCoroutine
            }
            waiting.invokeOnCancellation { recording.stop() }
        }
    }

    private fun endOf(event: VideoRecordEvent.Finalize): FilmEnd = when (event.error) {
        VideoRecordEvent.Finalize.ERROR_NONE, VideoRecordEvent.Finalize.ERROR_DURATION_LIMIT_REACHED -> FilmEnd.Whole
        VideoRecordEvent.Finalize.ERROR_FILE_SIZE_LIMIT_REACHED -> FilmEnd.TooHeavy
        else -> FilmEnd.Broken
    }

    private companion object {
        const val AREA = "FaceCamera"
        const val NANOS = 1_000_000L
        val FRONT: CameraSelector = CameraSelector.DEFAULT_FRONT_CAMERA

        /** Pictures a second: fewer where it is dark, so each of them gets more light. */
        val FRAMES = Range(15, 30)

        /** The preview in the film's own shape, so the person sees what is filmed. */
        val SHAPE: ResolutionSelector = ResolutionSelector.Builder().setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY).build()
    }
}
