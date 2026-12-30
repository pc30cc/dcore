package app.core.feature.verify

import androidx.lifecycle.SavedStateHandle
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.media.BlobTransport
import app.core.model.UploadTarget
import app.core.model.VerificationRefusal
import app.core.model.VerificationStatus
import app.core.net.SampleApi
import app.core.storage.MemorySecretStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import kotlin.coroutines.EmptyCoroutineContext

/**
 * The whole way against the sample server, which holds every file to the
 * size its link was asked for: filmed, sent and looked at, a yes with its
 * gift, a no and the film after it, and what another main photo does.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class FaceCheckSampleTest {

    @get:Rule val folder = TemporaryFolder()

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val clock = FakeClock()
    private val api = SampleApi(clock = clock)
    private val own = OwnFaceCheck(api, FaceMarks(MemorySecretStore()), clock)
    private val dir by lazy { File(folder.root, FaceClips.FOLDER) }

    /** The sample's storage, with the file read in the test's own time. */
    private val storage = object : BlobTransport by api {
        override suspend fun putFile(target: UploadTarget, file: File, contentType: String, onProgress: (Float) -> Unit) = api.put(target, file.readBytes(), contentType, onProgress)
    }

    private fun TestScope.page() = FaceCheckModel(
        api,
        own,
        FaceSender(api, storage, clock, Diag.Silent, io = EmptyCoroutineContext),
        FaceClips(dir, backgroundScope, Diag.Silent, io = EmptyCoroutineContext),
        clock,
        SavedStateHandle(),
    ) {}.also { advanceUntilIdle() }

    private fun TestScope.filmAndSend(model: FaceCheckModel) {
        model.toCamera()
        model.ready()
        advanceUntilIdle()
        model.film(FakeCamera(bytes = 1_234_567), seconds = 4)
        advanceUntilIdle()
        model.send()
        advanceUntilIdle()
    }

    private fun FaceCheckModel.page() = ui.value.page(clock.now())

    @Test
    fun aYesBringsTheBadgeAndItsGiftOnce() = runTest(dispatcher) {
        val before = api.entitlements().value.wallet.superlike
        val model = page()
        assertEquals("the gift is told before", FacePage.Why(superLike = true), model.page())
        filmAndSend(model)
        assertEquals(FacePage.Waiting(just = true), model.page())
        assertEquals(emptyList<String>(), dir.list().orEmpty().toList())

        clock.advance(11_000)
        model.look()
        advanceUntilIdle()
        assertEquals(FacePage.Yes(OwnFaceCheck.Joy(superLike = true)), model.page())
        assertEquals(before + 1, api.entitlements().value.wallet.superlike)
        assertTrue("the profile wears it too", api.me().value.profile!!.verified)
    }

    @Test
    fun aNoSaysWhyAndTheNextFilmMayFollow() = runTest(dispatcher) {
        api.faceCheck.refusal = VerificationRefusal.Unclear
        val model = page()
        filmAndSend(model)
        clock.advance(11_000)
        model.look()
        advanceUntilIdle()
        val no = model.page() as FacePage.No
        assertEquals(VerificationRefusal.Unclear, no.reason)
        assertNotNull(no.text)
        assertNull("two of the day's three are left", no.until)

        api.faceCheck.refusal = null
        filmAndSend(model)
        assertEquals(FacePage.Waiting(just = true), model.page())
    }

    @Test
    fun theDaysThreeAreCountedTheSameOnBothSides() = runTest(dispatcher) {
        api.faceCheck.refusal = VerificationRefusal.PromptsNotFollowed
        val model = page()
        repeat(3) {
            filmAndSend(model)
            clock.advance(11_000)
            model.look()
            advanceUntilIdle()
        }
        val no = model.page() as FacePage.No
        assertNotNull("and the page knows without another try", no.until)
        clock.millis = no.until!!.toEpochMilli() + 1
        assertNull((model.page() as FacePage.No).until)
    }

    @Test
    fun anotherMainPhotoTakesTheBadgeAlong() = runTest(dispatcher) {
        val model = page()
        filmAndSend(model)
        clock.advance(11_000)
        model.look()
        advanceUntilIdle()
        assertEquals(VerificationStatus.Verified, own.said.value?.state)
        val (first, second) = api.me().value.profile!!.photos.sortedBy { it.position }.map { it.id }
        api.reorderPhotos(listOf(second, first) + api.me().value.profile!!.photos.map { it.id }.filter { it != first && it != second })
        own.read()
        advanceUntilIdle()
        assertEquals(VerificationStatus.Lapsed, own.said.value?.state)
        assertTrue(model.page() is FacePage.Lapsed)
    }
}
