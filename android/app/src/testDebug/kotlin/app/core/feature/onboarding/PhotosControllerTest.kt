package app.core.feature.onboarding

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.net.SampleApi
import java.io.File
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** A picture's copy on this phone is written beside the main thread: the page never waits for the disk. */
@OptIn(ExperimentalCoroutinesApi::class)
class PhotosControllerTest {

    @get:Rule val folder = TemporaryFolder()

    private val picture = ByteArray(2_048) { (it % 251).toByte() }

    /** A disk that does nothing until it is told. */
    private class Disk : CoroutineDispatcher() {
        private val waiting = ArrayDeque<Runnable>()

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            waiting += block
        }

        fun work() {
            while (waiting.isNotEmpty()) waiting.removeFirst().run()
        }
    }

    private fun TestScope.controller(disk: Disk, dir: File): PhotosController {
        val clock = FakeClock()
        val api = SampleApi(clock = clock)
        return PhotosController(api, PhotoUploader(api, api, clock, Diag.Silent), LocalPhotoCache(dir), backgroundScope, Diag.Silent, onProfile = {}, onChanged = {}, io = disk)
    }

    @Test
    fun aPictureTakesItsPlaceAtOnceAndItsCopyFollows() = runTest {
        val disk = Disk()
        val dir = folder.newFolder()
        val photos = controller(disk, dir)
        assertTrue(photos.add(picture))
        runCurrent()
        val waiting = photos.state.value.tiles.single() as PhotoTile.Uploading
        assertNull(waiting.preview)
        assertEquals(0, dir.listFiles()!!.size)

        disk.work()
        runCurrent()
        val shown = photos.state.value.tiles.single() as PhotoTile.Uploading
        assertArrayEquals(picture, shown.preview!!.readBytes())

        advanceTimeBy(UPLOAD_MS)
        disk.work()
        runCurrent()
        val up = photos.state.value.tiles.single() as PhotoTile.Uploaded
        // The copy goes by the server's name now, and only by that.
        assertArrayEquals(picture, up.preview!!.readBytes())
        assertEquals(1, dir.listFiles()!!.size)
    }

    @Test
    fun aPictureTakenOffWhileItsCopyIsWrittenLeavesNothing() = runTest {
        val disk = Disk()
        val dir = folder.newFolder()
        val photos = controller(disk, dir)
        photos.add(picture)
        runCurrent()
        photos.remove(photos.state.value.tiles.single().key)
        disk.work()
        runCurrent()
        assertEquals(emptyList<PhotoTile>(), photos.state.value.tiles)
        assertEquals(0, dir.listFiles()!!.size)
    }

    private companion object {
        /** More than the sample's uplink takes. */
        const val UPLOAD_MS = 60_000L
    }
}
