package app.core.feature.poem

import app.core.storage.MemorySecretStore
import app.core.storage.Preferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.LocalDate

class DailyPoemTest {
    private var day = LocalDate.of(2027, 1, 1)
    private val preferences = Preferences(MemorySecretStore())
    private val book = PoemBook({ File("src/main/assets/poems", it).inputStream() }, Dispatchers.Unconfined)

    private fun poem() = DailyPoem(book, preferences) { day }

    @Test
    fun `today's waits until the wish is made, and stays open after the app is started again`() = runTest {
        val poem = poem()
        assertNull(poem.state.value)
        poem.refresh()
        assertFalse(poem.state.value!!.opened)
        poem.open()
        assertTrue(poem.state.value!!.opened)

        val later = poem().apply { refresh() }
        assertTrue(later.state.value!!.opened)
        assertEquals(poem.state.value!!.ghazal, later.state.value!!.ghazal)
    }

    @Test
    fun `the next day brings another one, not opened`() = runTest {
        val poem = poem().apply {
            refresh()
            open()
        }
        val first = poem.state.value!!.ghazal
        day = day.plusDays(1)
        poem.refresh()
        assertNotEquals(first.number, poem.state.value!!.ghazal.number)
        assertFalse(poem.state.value!!.opened)
    }

    @Test
    fun `a clock turned back shows that day's again, and nothing breaks`() = runTest {
        val poem = poem().apply {
            refresh()
            open()
        }
        val first = poem.state.value!!.ghazal
        day = day.minusDays(3)
        poem.refresh()
        assertFalse(poem.state.value!!.opened)
        day = day.plusDays(3)
        poem.refresh()
        assertEquals(first, poem.state.value!!.ghazal)
        assertTrue(poem.state.value!!.opened)
    }

    @Test
    fun `opening before anything was read does nothing`() = runTest {
        val poem = poem()
        poem.open()
        assertNull(poem.state.value)
        assertNull(preferences.poemOpened())
    }
}
