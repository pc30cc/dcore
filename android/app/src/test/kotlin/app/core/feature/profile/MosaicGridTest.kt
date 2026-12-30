package app.core.feature.profile

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The photos' places in the editor: the main one large, two beside it, the others in rows of three; and which tile is which while photos arrive. */
class MosaicGridTest {

    private val rtl = MosaicGrid(width = 316f, gap = 8f, rtl = true)
    private val ltr = MosaicGrid(width = 316f, gap = 8f, rtl = false)

    @Test
    fun theMainPhotoIsLargeAtTheStartOfTheLineWithTwoBesideIt() {
        val main = rtl.slot(0)
        assertEquals("it starts where a Persian line does", 316f, main.right, 0.01f)
        assertEquals("two cells and what is between them", 208f, main.width, 0.01f)
        for (index in 1..2) {
            val beside = rtl.slot(index)
            assertEquals(0f, beside.left, 0.01f)
            assertEquals(100f, beside.width, 0.01f)
        }
        assertEquals("the two stand as high as the main one", main.bottom, rtl.slot(2).bottom, 0.01f)
        assertEquals("every tile has one shape", main.width / main.height, rtl.slot(1).width / rtl.slot(1).height, 0.02f)
    }

    @Test
    fun theOthersFollowInRowsOfThreeInReadingOrder() {
        val row = (3..5).map(rtl::slot)
        assertTrue("one line under the main one", row.all { it.top > rtl.slot(0).bottom && it.top == row[0].top })
        assertEquals("the first of them at the start", 316f, row[0].right, 0.01f)
        assertTrue(row[0].left > row[1].left && row[1].left > row[2].left)
        assertTrue("and the next row under it", rtl.slot(6).top > row[0].bottom)
    }

    @Test
    fun aLatinPageIsItsMirror() {
        for (index in 0 until 9) {
            val here = ltr.slot(index)
            val there = rtl.slot(index)
            assertEquals(here.left, 316f - there.right, 0.01f)
            assertEquals(here.top, there.top, 0.01f)
        }
    }

    @Test
    fun noTwoPlacesOverlapAndAllStandInTheHeightTheyAreGiven() {
        for (slots in 1..9) {
            val places = List(slots, rtl::slot)
            for (a in places.indices) for (b in a + 1 until slots) assertFalse("$a and $b of $slots", places[a].overlaps(places[b]))
            val whole = Rect(-0.01f, -0.01f, 316.01f, rtl.height(slots) + 0.01f)
            for (place in places) assertTrue(place.left >= whole.left && place.right <= whole.right && place.bottom <= whole.bottom)
        }
        assertTrue("six fill three rows", rtl.height(6) > rtl.height(3) && rtl.height(4) == rtl.height(6))
    }

    @Test
    fun aFingerIsOverTheTileUnderItAndOverNoneBetweenThem() {
        for (index in 0 until 6) assertEquals(index, rtl.at(rtl.slot(index).center, 6))
        assertEquals("a place no photo fills is none", -1, rtl.at(rtl.slot(5).center, 5))
        assertEquals("nor is the gap", -1, rtl.at(Offset(rtl.slot(0).left - 4f, 20f), 6))
    }

    @Test
    fun thereAreSixPlacesUntilTheyAreFullThenARowMoreAtATimeUpToTheLimit() {
        assertEquals(6, MosaicGrid.slots(filled = 0, max = 9))
        assertEquals(6, MosaicGrid.slots(filled = 5, max = 9))
        assertEquals("one is always free to add", 9, MosaicGrid.slots(filled = 6, max = 9))
        assertEquals(9, MosaicGrid.slots(filled = 9, max = 9))
        assertEquals("never more than the account may have", 4, MosaicGrid.slots(filled = 2, max = 4))
        assertEquals("but all it has already", 7, MosaicGrid.slots(filled = 7, max = 6))
    }

    @Test
    fun aPageMayStartWithTheMainPhotoAndTwoBesideIt() {
        assertEquals(3, MosaicGrid.slots(filled = 0, max = 9, least = 3))
        assertEquals("one is still free to add", 3, MosaicGrid.slots(filled = 2, max = 9, least = 3))
        assertEquals("the next row comes once they are taken", 6, MosaicGrid.slots(filled = 3, max = 9, least = 3))
        assertEquals(9, MosaicGrid.slots(filled = 6, max = 9, least = 3))
    }

    @Test
    fun aPhotoKeepsItsTileWhenItsUploadIsDone() {
        val names = TileNames()
        assertEquals(listOf("p:1", "l:7"), names.of(listOf("p:1", "l:7")))
        assertEquals("the server has it now", listOf("p:1", "l:7"), names.of(listOf("p:1", "p:2")))
        assertEquals("and it keeps the tile from then on, wherever it is moved", listOf("l:7", "p:1"), names.of(listOf("p:2", "p:1")))
        assertEquals("one that came another way has its own", listOf("l:7", "p:1", "p:3"), names.of(listOf("p:2", "p:1", "p:3")))
    }

    @Test
    fun aPhotoTakenAwayTakesItsTileWithIt() {
        val names = TileNames()
        names.of(listOf("p:1", "p:2"))
        assertEquals(listOf("p:2"), names.of(listOf("p:2")))
        assertEquals(listOf("p:2", "p:4"), names.of(listOf("p:2", "p:4")))
    }

    @Test
    fun theFactsLieTwoByTwoAndALongOneHasALineOfItsOwn() {
        val facts = listOf("height", "job", "languages", "education", "smoking")
        val long = { fact: String -> fact == "languages" }
        assertEquals(listOf(listOf("height", "job"), listOf("education", "smoking"), listOf("languages")), factLines(facts, long, two = true))
        assertEquals("one under the other where there is no room", facts.map(::listOf), factLines(facts, long, two = false))
        assertEquals("one left over fills its line", listOf(listOf("height", "job"), listOf("education")), factLines(facts.take(2) + "education", long, two = true))
    }

    @Test
    fun twoCardsShareALineOnlyWhereTheTypeLeavesThemRoom() {
        assertTrue("the usual phone", roomForTwo(371f, 1f))
        assertTrue("a small one", roomForTwo(280f, 1f))
        assertFalse("large type", roomForTwo(371f, 1.5f))
    }
}
