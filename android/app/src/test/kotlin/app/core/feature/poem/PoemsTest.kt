package app.core.feature.poem

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class PoemsTest {
    private val assets = File("src/main/assets/poems")
    private val book = PoemBook({ File(assets, it).inputStream() }, Dispatchers.Unconfined)
    private val lines = File(assets, "hafez.txt").readLines()

    @Test
    fun `the whole divan is here, every half-line with its other half`() {
        assertEquals(PoemOfDay.COUNT, lines.size)
        lines.forEachIndexed { i, line ->
            val halves = line.split('\t')
            assertTrue("ghazal ${i + 1}", halves.size >= 6 && halves.size % 2 == 0 && halves.all { it.isNotBlank() && it == it.trim() })
        }
    }

    @Test
    fun `a ghazal is read by its number, and a number outside the book is none`() = runTest {
        assertEquals("الا یا ایها الساقی ادر کأسا و ناولها", book.ghazal(1)!!.couplets.first().first.bare())
        assertEquals(1, book.ghazal(1)!!.number)
        assertTrue(book.ghazal(255)!!.couplets.first().second.bare().endsWith("غم مخور"))
        assertEquals(lines[494].split('\t').size / 2, book.ghazal(495)!!.couplets.size)
        assertEquals(null, book.ghazal(496))
    }

    @Test
    fun `nobody meets a ghazal twice before all of them have come`() {
        listOf("a", "b", "6f1c0f5e-2a37-4d0a-9d8e-1f4d5f7b8a90").forEach { reader ->
            val round = (20_000L until 20_000L + PoemOfDay.COUNT).map { PoemOfDay.number(reader, it) }
            assertEquals((1..PoemOfDay.COUNT).toSet(), round.toSet())
            assertEquals(round.first(), PoemOfDay.number(reader, 20_000L + PoemOfDay.COUNT))
        }
    }

    @Test
    fun `the day's ghazal is the same all day and differs from reader to reader`() {
        assertEquals(PoemOfDay.number("a", 20_817), PoemOfDay.number("a", 20_817))
        val today = (1..200).map { PoemOfDay.number("reader $it", 20_817) }
        assertTrue("${today.toSet().size} of 200", today.toSet().size > 140)
    }

    @Test
    fun `both phones of a match show the same couplet`() = runTest {
        val other = PoemBook({ File(assets, it).inputStream() }, Dispatchers.Unconfined)
        repeat(50) { assertEquals(book.shared("conversation $it"), other.shared("conversation $it")) }
        assertNotNull(book.shared("x"))
        assertNotEquals(1, (1..50).map { book.shared("conversation $it") }.toSet().size)
    }

    @Test
    fun `a couplet added to the file later leaves nearly every match its own`() = runTest {
        val file = File(assets, "couplets.txt").readText()
        val longer = PoemBook({ (file + "حافظ\tیک\tدو\n").byteInputStream() }, Dispatchers.Unconfined)
        val moved = (1..620).count { book.shared("conversation $it") != longer.shared("conversation $it") }
        assertTrue("$moved of 620 moved", moved < 30)
    }

    @Test
    fun `every couplet to share names its poet and has both halves`() {
        val poets = setOf("حافظ", "سعدی", "مولانا", "باباطاهر", "خیام")
        val couplets = File(assets, "couplets.txt").readLines().map { it.split('\t') }
        assertTrue(couplets.size >= 60 && couplets.toSet().size == couplets.size)
        couplets.forEach { assertTrue("$it", it.size == 3 && it[0] in poets && it.all { part -> part.isNotBlank() }) }
    }

    /** Without its vowel marks. */
    private fun String.bare() = replace(Regex("[\u064b-\u065f\u0670]"), "")
}
