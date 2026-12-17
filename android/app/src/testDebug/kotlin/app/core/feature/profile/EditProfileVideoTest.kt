package app.core.feature.profile

import android.net.Uri
import androidx.lifecycle.viewModelScope
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.media.ClipResult
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.media.ProfileVideoUploader
import app.core.media.SourceVideo
import app.core.media.TrimWindow
import app.core.media.VideoClipMaker
import app.core.model.PhotoStatus
import app.core.model.ProblemCodes
import app.core.model.ProfileVideoUpload
import app.core.net.ApiError
import app.core.net.SampleApi
import app.core.net.SampleData
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import kotlin.coroutines.EmptyCoroutineContext

/**
 * The editor's video against the sample backend: the three routes, the
 * server's states as the editor reads them again (processing, then in
 * review, and again when the editor comes back to the front), and a delete.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EditProfileVideoTest {

    @get:Rule val folder = TemporaryFolder()

    private val clock = FakeClock()
    private val dispatcher = StandardTestDispatcher()
    private val config = SampleData.config("bazaar", "en", 1)

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private class Clips : VideoClipMaker {
        override suspend fun probe(source: Uri): SourceVideo? = null
        override suspend fun make(source: Uri, video: SourceVideo, window: TrimWindow): ClipResult = ClipResult.Unreadable
        override suspend fun newCapture(): Pair<File, Uri>? = null
        override fun discard(file: File) {
            file.delete()
        }
    }

    private fun TestScope.editor(api: SampleApi): Pair<EditProfileModel, ProfileVideoWork> {
        val photos = OwnPhotos(api, PhotoUploader(api, api, clock, Diag.Silent), LocalPhotoCache(folder.newFolder()), backgroundScope, Diag.Silent)
        val work = ProfileVideoWork(
            ProfileVideoUploader(api, api, clock, Diag.Silent, io = EmptyCoroutineContext),
            Clips(),
            backgroundScope,
            Diag.Silent,
            configVersion = { 1L },
            refreshConfig = {},
            remove = { api.deleteProfileVideo() },
        )
        val model = EditProfileModel(api, photos, clock, video = work) { config }
        runCurrent()
        return model to work
    }

    /** Moves on in small steps until [done]: the clip is read on the IO dispatcher, so real time has to pass too. */
    private fun TestScope.until(what: String, done: () -> Boolean) {
        val deadline = System.currentTimeMillis() + WAIT_MS
        while (!done()) {
            check(System.currentTimeMillis() < deadline) { "no $what in time" }
            advanceTimeBy(STEP_MS)
            runCurrent()
            Thread.sleep(2)
        }
    }

    @Test
    fun theSampleConfigurationHasVideosOn() {
        assertEquals(true, config.profileVideo.enabled)
        assertEquals(15, config.profileVideo.maxSeconds)
    }

    @Test
    fun aVideoGoesUpIsReadAgainUntilDecidedAndIsDeleted() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val (model, work) = editor(api)
        assertNull(model.state.value.profile?.video)
        val file = folder.newFile("clip.mp4").apply { writeBytes(ByteArray(2_048) { it.toByte() }) }

        work.add { ClipResult.Made(file, 9_000) }
        until("the completed video") { model.state.value.profile?.video != null }

        // Drawn at once as the server answered it.
        val sent = model.state.value.profile?.video
        assertNotNull(sent)
        assertEquals(PhotoStatus.Processing, sent!!.status)
        assertEquals(9_000L, sent.durationMs)
        assertFalse("the clip is deleted once completed", file.exists())
        assertEquals(listOf("me.video.start", "sample.upload", "me.video.complete"), api.requestLog.filter { it.startsWith("me.video") || it == "sample.upload" })

        // The sample processes it a few seconds on; the editor reads the account again meanwhile.
        clock.advance(6_000)
        advanceTimeBy(3_000)
        runCurrent()
        val review = model.state.value.profile?.video
        assertEquals(PhotoStatus.Review, review?.status)
        assertNotNull(review?.url)
        assertNotNull(review?.posterUrl)

        assertEquals(SaveOutcome.Saved, model.deleteVideo())
        runCurrent()
        assertNull(model.state.value.profile?.video)
        assertNull(api.me().value.profile?.video)
        model.viewModelScope.cancel()
    }

    @Test
    fun aVideoStillProcessedIsTakenBackAndOneInReviewIsReplaced() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val (model, work) = editor(api)
        fun clip(name: String) = folder.newFile(name).apply { writeBytes(ByteArray(2_048) { it.toByte() }) }

        // The wrong clip, taken back before anyone looked at it.
        work.add { ClipResult.Made(clip("wrong.mp4"), 9_000) }
        until("the first video") { model.state.value.profile?.video != null }
        assertEquals(PhotoStatus.Processing, model.state.value.profile?.video?.status)
        assertEquals(SaveOutcome.Saved, model.deleteVideo())
        runCurrent()
        assertNull(model.state.value.profile?.video)
        assertNull(api.me().value.profile?.video)
        // Nothing comes back once its processing time has passed.
        clock.advance(6_000)
        advanceTimeBy(3_000)
        runCurrent()
        assertNull(model.state.value.profile?.video)
        assertNull(api.me().value.profile?.video)

        // Another one, in review, replaced by a third: the new upload takes its place.
        work.add { ClipResult.Made(clip("second.mp4"), 9_000) }
        until("the second video") { model.state.value.profile?.video != null }
        clock.advance(6_000)
        until("the second video in review") { model.state.value.profile?.video?.status == PhotoStatus.Review }
        val inReview = model.state.value.profile?.video!!.id
        work.add { ClipResult.Made(clip("third.mp4"), 12_000) }
        until("the replacement") { model.state.value.profile?.video?.id.let { it != null && it != inReview } }
        val replaced = model.state.value.profile?.video!!
        assertEquals(PhotoStatus.Processing, replaced.status)
        assertEquals(12_000L, replaced.durationMs)
        assertEquals(replaced.id, api.me().value.profile?.video?.id)
        model.viewModelScope.cancel()
    }

    @Test
    fun backInFrontAVideoStillProcessedIsReadAgain() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val (model, work) = editor(api)
        fun reads() = api.requestLog.count { it == "me" }
        runCurrent()
        val idle = reads()
        model.resumed()
        runCurrent()
        assertEquals("nothing being made ready: nothing read", idle, reads())

        work.add { ClipResult.Made(folder.newFile("clip.mp4").apply { writeBytes(ByteArray(2_048)) }, 9_000) }
        until("the completed video") { model.state.value.profile?.video != null }
        assertEquals(PhotoStatus.Processing, model.state.value.profile?.video?.status)
        val processing = reads()
        model.resumed()
        runCurrent()
        assertEquals("read again at once", processing + 1, reads())
        model.viewModelScope.cancel()
    }

    @Test
    fun theSampleRefusesWhatTheServerRefuses() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        suspend fun refused(code: String, block: suspend () -> Unit) {
            try {
                block()
                fail("expected $code")
            } catch (e: ApiError.Http) {
                assertEquals(code, e.code)
            }
        }
        refused(ProblemCodes.UNSUPPORTED_MEDIA_TYPE) { api.startProfileVideo(ProfileVideoUpload("video/quicktime", 2_048, 9_000)) }
        refused(ProblemCodes.PAYLOAD_TOO_LARGE) { api.startProfileVideo(ProfileVideoUpload(ProfileVideoUpload.MIME, ProfileVideoUpload.MAX_BYTES + 1, 9_000)) }
        refused(ProblemCodes.FIELD_INVALID) { api.startProfileVideo(ProfileVideoUpload(ProfileVideoUpload.MIME, 2_048, 40_000)) }
        val ticket = api.startProfileVideo(ProfileVideoUpload(ProfileVideoUpload.MIME, 2_048, 9_000))
        refused(ProblemCodes.UPLOAD_MISSING) { api.completeProfileVideo(ticket.videoId) }
        // A delete with no video is still done.
        api.deleteProfileVideo()
    }

    private companion object {
        const val WAIT_MS = 10_000L
        const val STEP_MS = 50L
    }
}
