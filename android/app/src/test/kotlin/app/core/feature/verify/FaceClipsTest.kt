package app.core.feature.verify

import app.core.common.Diag
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import kotlin.coroutines.EmptyCoroutineContext

/** The film's one place on the phone: one at a time, gone when it is let go of, and nothing left over a start of the app. */
@OptIn(ExperimentalCoroutinesApi::class)
class FaceClipsTest {

    @get:Rule val folder = TemporaryFolder()

    private val dir by lazy { File(folder.root, FaceClips.FOLDER) }

    private fun TestScope.clips() = FaceClips(dir, backgroundScope, Diag.Silent, io = EmptyCoroutineContext)

    private fun left(): List<String> = dir.list().orEmpty().toList()

    @Test
    fun aNewFilmTakesThePlaceOfTheOneBefore() = runTest(UnconfinedTestDispatcher()) {
        val clips = clips()
        val first = clips.fresh().apply { writeText("one") }
        val second = clips.fresh().apply { writeText("two") }
        assertFalse(first.exists())
        assertEquals(listOf(second.name), left())
        assertEquals("in the app's own folder for it", dir, second.parentFile)
    }

    @Test
    fun aFilmLetGoOfIsDeletedAtOnce() = runTest(UnconfinedTestDispatcher()) {
        val clips = clips()
        clips.fresh().writeText("film")
        clips.forget()
        assertEquals(emptyList<String>(), left())
    }

    @Test
    fun whatAnEndedProcessLeftGoesWithTheNextStart() = runTest(UnconfinedTestDispatcher()) {
        clips().fresh().writeText("film")
        clips().sweep(restored = false)
        assertEquals(emptyList<String>(), left())
    }

    @Test
    fun aPageThatIsBroughtBackHasTimeToNameItsFilm() = runTest(UnconfinedTestDispatcher()) {
        val film = clips().fresh().apply { writeText("film") }
        File(dir, "older.mp4").writeText("older")
        val next = clips()
        val sweep = backgroundScope.launch { next.sweep(restored = true) }
        assertEquals(film, next.kept(film.name))
        advanceTimeBy(FaceClips.RETURN_MS + 1)
        runCurrent()
        assertTrue(sweep.isCompleted)
        assertEquals("only the one the page still has", listOf(film.name), left())
    }

    @Test
    fun aFilmNobodyAsksForGoesAfterTheWait() = runTest(UnconfinedTestDispatcher()) {
        clips().fresh().writeText("film")
        backgroundScope.launch { clips().sweep(restored = true) }
        advanceTimeBy(FaceClips.RETURN_MS + 1)
        runCurrent()
        assertEquals(emptyList<String>(), left())
    }

    @Test
    fun aNameNeverLeadsOutOfTheFolder() = runTest(UnconfinedTestDispatcher()) {
        File(folder.root, "secret.mp4").writeText("not a film")
        val clips = clips()
        val film = clips.fresh().apply { writeText("film") }
        assertNull(clips.kept("../secret.mp4"))
        assertNotNull(clips.kept(film.name))
        assertNull("an empty file is no film", clips.kept(clips.fresh().apply { createNewFile() }.name))
    }
}
