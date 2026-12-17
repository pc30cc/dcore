package app.core.feature.profile

import android.net.Uri
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.media.BlobTransport
import app.core.media.ClipResult
import app.core.media.ProfileVideoUploader
import app.core.media.SourceVideo
import app.core.media.TrimWindow
import app.core.media.VideoClipMaker
import app.core.model.Id
import app.core.model.OwnVideo
import app.core.model.PhotoStatus
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.ProfileVideoTicket
import app.core.model.ProfileVideoUpload
import app.core.model.UploadTarget
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.net.SocketTimeoutException
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

/**
 * The video's way up against a fake API and storage: the ticket, the PUT
 * and the completion with progress; a refusal because videos are off; a
 * type the server does not take; a failure that keeps the clip and a retry
 * that finishes it; the file deleted once completed; a slow upload sent
 * again only once; a sent clip completed on its own id after its link
 * lapsed; refusals that cannot succeed offered no retry; and the delete.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ProfileVideoWorkTest {

    @get:Rule val folder = TemporaryFolder()

    private val clock = FakeClock()

    private inner class Api : ServerApi by unsupportedApi() {
        val log = mutableListOf<String>()
        var startRefusal: ApiError? = null
        val completeRefusals = ArrayDeque<ApiError>()
        private var tickets = 0

        override suspend fun startProfileVideo(request: ProfileVideoUpload): ProfileVideoTicket {
            log += "start ${request.mime} ${request.bytes} ${request.durationMs}"
            startRefusal?.let { throw it }
            tickets++
            return ProfileVideoTicket(
                "v$tickets",
                UploadTarget("https://uploads.test/v/v$tickets?X-Amz-Signature=s", headers = mapOf("Content-Type" to "video/mp4"), expiresAt = clock.now().plusSeconds(900)),
            )
        }

        override suspend fun completeProfileVideo(videoId: Id): OwnVideo {
            log += "complete $videoId"
            completeRefusals.removeFirstOrNull()?.let { throw it }
            return OwnVideo(videoId, PhotoStatus.Processing, durationMs = 9_000)
        }
    }

    private class Storage : BlobTransport {
        val puts = mutableListOf<String>()
        val failures = ArrayDeque<Exception>()

        override suspend fun put(target: UploadTarget, body: ByteArray, contentType: String, onProgress: (Float) -> Unit) = error("the video goes as a file")

        override suspend fun putFile(target: UploadTarget, file: File, contentType: String, onProgress: (Float) -> Unit) {
            puts += "${target.url.substringBefore('?')} ${file.length()} $contentType"
            failures.removeFirstOrNull()?.let { throw it }
            onProgress(0.5f)
            onProgress(1f)
        }

        override suspend fun get(url: String, maxBytes: Long): ByteArray = error("not read")
    }

    private class Clips : VideoClipMaker {
        val discarded = mutableListOf<File>()
        override suspend fun probe(source: Uri): SourceVideo? = null
        override suspend fun make(source: Uri, video: SourceVideo, window: TrimWindow): ClipResult = ClipResult.Unreadable
        override suspend fun newCapture(): Pair<File, Uri>? = null
        override fun discard(file: File) {
            discarded += file
            file.delete()
        }
    }

    private val api = Api()
    private val storage = Storage()
    private val clips = Clips()
    private var configV = 7L
    private var configReads = 0
    private var removes = 0
    private var removeRefusal: ApiError? = null

    private fun clip(): File = folder.newFile("clip.mp4").apply { writeBytes(ByteArray(4_096) { it.toByte() }) }

    private fun TestScope.work() = ProfileVideoWork(
        uploader = ProfileVideoUploader(api, storage, clock, Diag.Silent, io = EmptyCoroutineContext),
        clips = clips,
        parent = backgroundScope,
        diag = Diag.Silent,
        configVersion = { configV },
        refreshConfig = { configReads++ },
        remove = {
            removes++
            removeRefusal?.let { throw it }
        },
    )

    /** The work runs in the background scope, which advanceUntilIdle leaves alone: time is moved on past every retry's wait. */
    private fun TestScope.settle() {
        advanceTimeBy(SETTLE_MS)
        runCurrent()
    }

    private fun httpError(status: Int, code: String) = ApiError.Http(status, Problem.of(status, code))

    @Test
    fun theClipGoesUpByTicketPutAndCompleteAndIsThenDeleted() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        val done = mutableListOf<OwnVideo>()
        backgroundScope.launch { work.done.collect { done += it } }

        work.add { ClipResult.Made(file, 9_000) }
        settle()

        assertEquals(listOf("start video/mp4 4096 9000", "complete v1"), api.log)
        assertEquals(listOf("https://uploads.test/v/v1 4096 video/mp4"), storage.puts)
        assertEquals(listOf(OwnVideo("v1", PhotoStatus.Processing, durationMs = 9_000)), done)
        assertEquals(VideoStep.Idle, work.state.value.step)
        assertFalse("deleted once completed", file.exists())
        assertEquals(listOf(file), clips.discarded)
    }

    @Test
    fun theUploaderReportsTheShareSent() = runTest {
        val file = clip()
        val seen = mutableListOf<Float>()
        val progress = ProfileVideoUploader.Progress()
        val video = ProfileVideoUploader(api, storage, clock, Diag.Silent, io = EmptyCoroutineContext).upload(file, 9_000, progress) { seen += it }
        assertEquals("v1", video.id)
        assertEquals("v1", progress.videoId)
        assertEquals(listOf(0.5f, 1f), seen)
    }

    @Test
    fun whileItIsMadeAndSentTheSectionSaysSoAndOffersNoAdd() {
        val on = app.core.model.ProfileVideoConfig(enabled = true)
        val preparing = videoSectionUi(on, 1, null, ProfileVideoWork.State(VideoStep.Preparing))
        assertTrue(preparing.shown)
        assertFalse(preparing.canAdd)
        assertFalse(videoSectionUi(on, 1, null, ProfileVideoWork.State(VideoStep.Uploading(0.4f))).canAdd)
        assertTrue(videoSectionUi(on, 1, null, ProfileVideoWork.State()).canAdd)
    }

    @Test
    fun videosOffHidesTheWayToAddOneAndReadsTheConfigurationAgain() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        api.startRefusal = httpError(403, ProblemCodes.PROFILE_VIDEO_OFF)

        work.add { ClipResult.Made(file, 9_000) }
        settle()

        assertEquals(7L, work.state.value.offAt)
        assertEquals(VideoStep.Idle, work.state.value.step)
        assertEquals(1, configReads)
        assertTrue(storage.puts.isEmpty())
        assertFalse(file.exists())
        // While the configuration is the one refused, the section offers no add and says why.
        val off = videoSectionUi(app.core.model.ProfileVideoConfig(enabled = true), configV, null, work.state.value)
        assertTrue(off.shown)
        assertFalse(off.canAdd)
        assertTrue(off.offNotice)
        // A newer configuration that turns videos on brings the add back.
        val back = videoSectionUi(app.core.model.ProfileVideoConfig(enabled = true), configV + 1, null, work.state.value)
        assertTrue(back.canAdd)
        assertFalse(back.offNotice)
    }

    @Test
    fun aTypeTheServerDoesNotTakeIsSaidAndTheClipDropped() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        api.startRefusal = httpError(415, ProblemCodes.UNSUPPORTED_MEDIA_TYPE)

        work.add { ClipResult.Made(file, 9_000) }
        settle()

        assertEquals(VideoStep.Failed(VideoProblem.Unsupported, canRetry = false), work.state.value.step)
        assertFalse(file.exists())
        work.retry()
        settle()
        assertEquals("nothing is sent again", 1, api.log.size)
    }

    @Test
    fun aFailureKeepsTheClipAndATryAgainFinishesWithTheSameTicket() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        val done = mutableListOf<OwnVideo>()
        backgroundScope.launch { work.done.collect { done += it } }
        // The PUT fails on all three of its tries.
        repeat(3) { storage.failures += ApiError.Network(IOException("reset")) }

        work.add { ClipResult.Made(file, 9_000) }
        settle()

        assertEquals(VideoStep.Failed(VideoProblem.Offline, canRetry = true), work.state.value.step)
        assertTrue("kept for another try", file.exists())
        assertEquals(3, storage.puts.size)
        assertTrue(done.isEmpty())

        work.retry()
        settle()

        assertEquals(listOf("start video/mp4 4096 9000", "complete v1"), api.log)
        assertEquals(4, storage.puts.size)
        assertEquals(listOf("v1"), done.map { it.id })
        assertEquals(VideoStep.Idle, work.state.value.step)
        assertFalse(file.exists())
    }

    @Test
    fun aServerFailureAtCompletionIsRetriedWithoutSendingTheFileAgain() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        api.completeRefusals += httpError(500, ProblemCodes.INTERNAL)

        work.add { ClipResult.Made(file, 9_000) }
        settle()
        assertEquals(VideoStep.Failed(VideoProblem.Failed, canRetry = true), work.state.value.step)

        work.retry()
        settle()
        assertEquals(listOf("start video/mp4 4096 9000", "complete v1", "complete v1"), api.log)
        assertEquals(1, storage.puts.size)
        assertEquals(VideoStep.Idle, work.state.value.step)
    }

    @Test
    fun storageLosingTheFileIsSentOnceMore() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        api.completeRefusals += httpError(422, ProblemCodes.UPLOAD_MISSING)

        work.add { ClipResult.Made(file, 9_000) }
        settle()

        assertEquals(listOf("start video/mp4 4096 9000", "complete v1", "complete v1"), api.log)
        assertEquals(2, storage.puts.size)
        assertEquals(VideoStep.Idle, work.state.value.step)
    }

    @Test
    fun aClipTheServerWouldRefuseIsNeverSent() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        work.add { ClipResult.TooLarge }
        settle()
        assertEquals(VideoStep.Failed(VideoProblem.TooLarge, canRetry = false), work.state.value.step)
        work.add { ClipResult.Unreadable }
        settle()
        assertEquals(VideoStep.Failed(VideoProblem.Unreadable, canRetry = false), work.state.value.step)
        assertTrue(api.log.isEmpty())
    }

    @Test
    fun discardingAFailureDeletesItsClip() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        repeat(3) { storage.failures += ApiError.Network(IOException("reset")) }
        work.add { ClipResult.Made(file, 9_000) }
        settle()
        assertTrue(file.exists())

        work.dismiss()
        assertEquals(VideoStep.Idle, work.state.value.step)
        assertFalse(file.exists())
    }

    @Test
    fun signingOutDropsTheClipAndTheNotice() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        repeat(3) { storage.failures += ApiError.Network(IOException("reset")) }
        work.add { ClipResult.Made(file, 9_000) }
        settle()

        work.reset()
        assertEquals(ProfileVideoWork.State(), work.state.value)
        assertNull(work.state.value.offAt)
        assertFalse(file.exists())
    }

    @Test
    fun aTimeoutSendsTheWholeFileAgainOnlyOnce() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        repeat(3) { storage.failures += ApiError.Network(SocketTimeoutException("timeout")) }

        work.add { ClipResult.Made(file, 9_000) }
        settle()

        assertEquals("the first try and one more", 2, storage.puts.size)
        assertEquals(VideoStep.Failed(VideoProblem.Offline, canRetry = true), work.state.value.step)
        assertTrue(file.exists())
    }

    @Test
    fun aSentClipIsCompletedOnItsOwnIdAfterItsLinkLapsed() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        api.completeRefusals += httpError(503, ProblemCodes.INTERNAL)

        work.add { ClipResult.Made(file, 9_000) }
        settle()
        assertEquals(VideoStep.Failed(VideoProblem.Failed, canRetry = true), work.state.value.step)

        // The upload link (15 minutes) has lapsed; the server still holds the upload.
        clock.advance(40 * 60_000L)
        work.retry()
        settle()

        assertEquals(listOf("start video/mp4 4096 9000", "complete v1", "complete v1"), api.log)
        assertEquals(1, storage.puts.size)
        assertEquals(VideoStep.Idle, work.state.value.step)
    }

    @Test
    fun aSentClipWhoseUploadTheServerNoLongerHoldsStartsOver() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        api.completeRefusals += httpError(503, ProblemCodes.INTERNAL)

        work.add { ClipResult.Made(file, 9_000) }
        settle()
        clock.advance(3 * 60 * 60_000L)
        work.retry()
        settle()

        assertEquals(listOf("start video/mp4 4096 9000", "complete v1", "start video/mp4 4096 9000", "complete v2"), api.log)
        assertEquals(2, storage.puts.size)
        assertEquals(VideoStep.Idle, work.state.value.step)
    }

    @Test
    fun anUploadUnknownAtCompletionIsSentOnANewTicketAndATryAgainStartsAfresh() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val file = clip()
        api.completeRefusals += httpError(404, ProblemCodes.NOT_FOUND)
        api.completeRefusals += httpError(404, ProblemCodes.NOT_FOUND)

        work.add { ClipResult.Made(file, 9_000) }
        settle()

        assertEquals(listOf("start video/mp4 4096 9000", "complete v1", "start video/mp4 4096 9000", "complete v2"), api.log)
        assertEquals(VideoStep.Failed(VideoProblem.Failed, canRetry = true), work.state.value.step)

        work.retry()
        settle()

        assertEquals("a new ticket, never the unknown one", "complete v3", api.log.last())
        assertEquals(3, storage.puts.size)
        assertEquals(VideoStep.Idle, work.state.value.step)
    }

    @Test
    fun refusalsThatCannotSucceedOfferNoRetryAndDropTheClip() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val cases = listOf(
            httpError(400, ProblemCodes.VALIDATION_FAILED) to VideoProblem.Refused,
            httpError(429, ProblemCodes.RATE_LIMITED) to VideoProblem.DailyLimit,
        )
        cases.forEachIndexed { index, (refusal, problem) ->
            val file = folder.newFile("clip-$index.mp4").apply { writeBytes(ByteArray(4_096)) }
            api.startRefusal = refusal
            work.add { ClipResult.Made(file, 9_000) }
            settle()
            assertEquals(VideoStep.Failed(problem, canRetry = false), work.state.value.step)
            assertFalse(file.exists())
        }
        api.completeRefusals += httpError(422, ProblemCodes.VALIDATION_FAILED)
        api.startRefusal = null
        val file = clip()
        work.add { ClipResult.Made(file, 9_000) }
        settle()
        assertEquals(VideoStep.Failed(VideoProblem.Refused, canRetry = false), work.state.value.step)
        assertFalse(file.exists())
    }

    @Test
    fun aClipMadeForAJobAlreadyReplacedIsLetGo() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val first = folder.newFile("first.mp4").apply { writeBytes(ByteArray(4_096)) }
        val second = clip()

        // A make that finishes without looking at its job's cancellation (an export completing just then).
        var finish: Continuation<Unit>? = null
        work.add {
            suspendCoroutine { finish = it }
            ClipResult.Made(first, 9_000)
        }
        work.add { ClipResult.Made(second, 9_000) }
        finish!!.resume(Unit)
        settle()

        assertFalse(first.exists())
        assertTrue(first in clips.discarded)
        assertEquals(listOf("https://uploads.test/v/v1 4096 video/mp4"), storage.puts)
    }

    @Test
    fun aResetRightAfterAnAddStillLetsTheMakesFileGo() = runTest {
        val work = work()
        var made = 0
        val file = clip()
        work.add {
            try {
                made++
                delay(1_000)
                ClipResult.Made(file, 9_000)
            } finally {
                clips.discard(file)
            }
        }
        work.reset()
        runCurrent()

        assertEquals(1, made)
        assertFalse(file.exists())
        assertTrue(api.log.isEmpty())
    }

    @Test
    fun theDeleteSaysWhenItIsOnItsWayAndWhenItIsDone() = runTest(UnconfinedTestDispatcher()) {
        val work = work()
        val removed = mutableListOf<Unit>()
        backgroundScope.launch { work.removed.collect { removed += it } }

        assertTrue(work.delete().isSuccess)
        assertEquals(1, removes)
        assertEquals(1, removed.size)
        assertFalse(work.state.value.deleting)

        removeRefusal = ApiError.Network(IOException("reset"))
        assertTrue(work.delete().isFailure)
        assertEquals(1, removed.size)
        assertFalse(work.state.value.deleting)
        // While a delete is on its way, the section offers no Replace.
        assertFalse(videoSectionUi(app.core.model.ProfileVideoConfig(enabled = true), 1, null, ProfileVideoWork.State(deleting = true)).canAdd)
    }

    private companion object {
        const val SETTLE_MS = 60_000L
    }
}
