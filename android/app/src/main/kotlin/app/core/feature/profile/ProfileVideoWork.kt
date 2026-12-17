package app.core.feature.profile

import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.media.ClipResult
import app.core.media.ProfileVideoUploader
import app.core.media.VideoClipMaker
import app.core.model.OwnVideo
import app.core.model.ProblemCodes
import app.core.net.ApiError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.File

/** Why a video did not go up. */
enum class VideoProblem {
    /** Over 25 MiB once made. */
    TooLarge,

    /** Under a second. */
    TooShort,

    /** Not a video the phone could read or encode. */
    Unreadable,

    /** The server took it for something other than a video (415). */
    Unsupported,

    /** No connection, or storage did not answer. */
    Offline,

    /** The server will not take this clip as it is (400, 422): its length or details are out of bounds now. */
    Refused,

    /** Today's uploads are used up (429). */
    DailyLimit,

    /** Anything else the server answered. */
    Failed,
}

/** Where the video on its way stands. */
sealed interface VideoStep {
    data object Idle : VideoStep

    /** Reading and cutting the clip on the phone. */
    data object Preparing : VideoStep

    /** Sending it: [progress] of the file, 0..1. */
    data class Uploading(val progress: Float) : VideoStep

    /** It did not go: [canRetry] when the clip is kept for another try. */
    data class Failed(val problem: VideoProblem, val canRetry: Boolean) : VideoStep
}

/**
 * The profile video's work, kept by the app rather than by the editor: the
 * clip is made and sent where closing the editor cannot cancel it. One clip
 * at a time; a new one drops the one before (and its file). A failure the
 * server or the network may get over keeps the clip for [retry]; once
 * completed, the file is deleted and the server's answer goes to [done].
 * A refusal because videos are off ([offAt]: the configuration's version
 * then) asks for the configuration again. Refusals a retry cannot get past
 * (400, 422, 429, 413, 415) drop the clip. The account's video is deleted
 * here too ([delete]), so leaving the editor does not cancel it. Signing
 * out drops everything ([reset]).
 */
class ProfileVideoWork(
    private val uploader: ProfileVideoUploader,
    private val clips: VideoClipMaker,
    private val parent: CoroutineScope,
    private val diag: Diag,
    private val configVersion: () -> Long,
    private val refreshConfig: suspend () -> Unit,
    private val remove: suspend () -> Unit,
) {
    data class State(
        val step: VideoStep = VideoStep.Idle,
        /** The configuration's version when the server said videos are off; null while they are not known to be. */
        val offAt: Long? = null,
        /** `DELETE /v1/me/video` on its way. */
        val deleting: Boolean = false,
    ) {
        val busy: Boolean get() = step == VideoStep.Preparing || step is VideoStep.Uploading
    }

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    private val _done = MutableSharedFlow<OwnVideo>(extraBufferCapacity = BUFFER)

    /** A video completed: the account's video as the server now has it (processing). */
    val done: SharedFlow<OwnVideo> = _done.asSharedFlow()

    private val _removed = MutableSharedFlow<Unit>(extraBufferCapacity = BUFFER)

    /** The account's video was deleted ([delete]). */
    val removed: SharedFlow<Unit> = _removed.asSharedFlow()

    private class Pending(val file: File, val durationMs: Long, val progress: ProfileVideoUploader.Progress)

    @Volatile private var pending: Pending? = null
    private var job: Job? = null
    private var scope = child()

    /**
     * Makes the clip ([make]) and sends it, in place of anything on its way.
     * [make] starts before this returns, so it always runs (a replace or a
     * reset cannot come first) and the files it owns are let go by its own
     * `finally`; a clip made for a job cancelled meanwhile is dropped.
     */
    fun add(make: suspend () -> ClipResult) {
        job?.cancel()
        drop()
        _state.update { it.copy(step = VideoStep.Preparing) }
        job = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val result = runCatchingUnlessCancelled { make() }.getOrElse { ClipResult.Unreadable }
            if (!isActive) {
                (result as? ClipResult.Made)?.let { clips.discard(it.file) }
                return@launch
            }
            when (result) {
                is ClipResult.Made -> {
                    pending = Pending(result.file, result.durationMs, ProfileVideoUploader.Progress())
                    send()
                }
                ClipResult.TooLarge -> fail(VideoProblem.TooLarge, canRetry = false)
                ClipResult.TooShort -> fail(VideoProblem.TooShort, canRetry = false)
                ClipResult.Unreadable -> fail(VideoProblem.Unreadable, canRetry = false)
            }
        }
    }

    /** Sends the kept clip again, from where it got to. */
    fun retry() {
        if (pending == null || _state.value.busy) return
        job = scope.launch { send() }
    }

    /** The failure read: its clip, if kept, is deleted. */
    fun dismiss() {
        if (_state.value.busy) return
        drop()
        _state.update { it.copy(step = VideoStep.Idle) }
    }

    /** Another account (or none) from now on: what was on its way is dropped, with its file. */
    fun reset() {
        scope.cancel()
        scope = child()
        job = null
        drop()
        _state.value = State()
    }

    /**
     * Deletes the account's video, in the app's scope: the caller may stop
     * waiting (the editor closed) and it still finishes. Success goes to
     * [removed] as well.
     */
    suspend fun delete(): Result<Unit> {
        if (_state.value.deleting) return Result.failure(IllegalStateException("a delete is on its way"))
        _state.update { it.copy(deleting = true) }
        val call = scope.async {
            try {
                runCatchingUnlessCancelled { remove() }.onSuccess { _removed.tryEmit(Unit) }
            } finally {
                _state.update { it.copy(deleting = false) }
            }
        }
        return call.await()
    }

    private suspend fun send() {
        val clip = pending ?: return
        _state.update { it.copy(step = VideoStep.Uploading(0f)) }
        try {
            val video = uploader.upload(clip.file, clip.durationMs, clip.progress) { sent ->
                _state.update { if (it.step is VideoStep.Uploading) it.copy(step = VideoStep.Uploading(sent.coerceIn(0f, 1f))) else it }
            }
            drop()
            _state.update { it.copy(step = VideoStep.Idle, offAt = null) }
            _done.tryEmit(video)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError.Http) {
            diag.info(AREA, "refused: ${e.status} ${e.code}")
            when {
                e.code == ProblemCodes.PROFILE_VIDEO_OFF -> {
                    drop()
                    _state.update { it.copy(step = VideoStep.Idle, offAt = configVersion()) }
                    scope.launch { runCatchingUnlessCancelled { refreshConfig() } }
                }
                e.status == HTTP_UNSUPPORTED || e.code == ProblemCodes.UNSUPPORTED_MEDIA_TYPE -> fail(VideoProblem.Unsupported, canRetry = false)
                e.status == HTTP_TOO_LARGE || e.code == ProblemCodes.PAYLOAD_TOO_LARGE -> fail(VideoProblem.TooLarge, canRetry = false)
                e.status == HTTP_TOO_MANY || e.code == ProblemCodes.RATE_LIMITED -> fail(VideoProblem.DailyLimit, canRetry = false)
                // The uploader already sent the file again for these; another try starts over on a new ticket.
                e.code == ProblemCodes.UPLOAD_MISSING -> fail(VideoProblem.Failed, canRetry = true)
                e.status == HTTP_BAD_REQUEST || e.status == HTTP_UNPROCESSABLE || e.isAccountState -> fail(VideoProblem.Refused, canRetry = false)
                else -> fail(VideoProblem.Failed, canRetry = true)
            }
        } catch (e: ApiError.Network) {
            fail(VideoProblem.Offline, canRetry = true)
        } catch (e: Exception) {
            diag.warn(AREA, "upload failed: ${e.javaClass.simpleName}")
            fail(VideoProblem.Failed, canRetry = true)
        }
    }

    private fun fail(problem: VideoProblem, canRetry: Boolean) {
        if (!canRetry) drop()
        _state.update { it.copy(step = VideoStep.Failed(problem, canRetry && pending != null)) }
    }

    private fun drop() {
        pending?.let { clips.discard(it.file) }
        pending = null
    }

    private fun child(): CoroutineScope = CoroutineScope(parent.coroutineContext + SupervisorJob(parent.coroutineContext[Job]))

    private companion object {
        const val AREA = "ProfileVideoWork"
        const val BUFFER = 4
        const val HTTP_UNSUPPORTED = 415
        const val HTTP_TOO_LARGE = 413
        const val HTTP_TOO_MANY = 429
        const val HTTP_BAD_REQUEST = 400
        const val HTTP_UNPROCESSABLE = 422
    }
}
