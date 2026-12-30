package app.core.media

import app.core.model.Photo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Which of the server's three widths a photo is fetched in, by where it is drawn and on what phone. */
class PhotoVariantTest {

    private val photo = Photo(id = "1", w = 1080, h = 1350, url = "full", small = "small", thumb = "thumb")

    private fun pick(use: PhotoUse, screen: Int, photo: Photo = this.photo, lowMemory: Boolean = false) =
        ImageLoading.variant(photo, use, screen, lowMemory)

    @Test
    fun aCardFillsTheScreenSharply() {
        assertEquals("full", pick(PhotoUse.Screen, 1080))
        assertEquals("full", pick(PhotoUse.Screen, 1440))
        assertEquals("a phone 720 pixels wide shows no more than 640 of them", "small", pick(PhotoUse.Screen, 720))
    }

    @Test
    fun aTileAndAFaceCostLess() {
        assertEquals("small", pick(PhotoUse.Tile, 1080))
        assertEquals("thumb", pick(PhotoUse.Tile, 720))
        assertEquals("thumb", pick(PhotoUse.Face, 1080))
        assertEquals("thumb", pick(PhotoUse.Face, 1440))
    }

    @Test
    fun aPhoneShortOfMemoryNeverDecodesTheLargest() {
        assertEquals("small", pick(PhotoUse.Screen, 1080, lowMemory = true))
    }

    @Test
    fun whatIsInMemoryStandsInAtOnce() {
        val all = { _: String -> true }
        assertEquals("a face over an open card", "full", ImageLoading.standIn(photo, "thumb") { it == "full" })
        assertEquals("a card opened from a list", "thumb", ImageLoading.standIn(photo, "full") { it == "thumb" })
        assertEquals("the nearest in width wins", "small", ImageLoading.standIn(photo, "full", all))
        assertEquals("small", ImageLoading.standIn(photo, "thumb", all))
        assertEquals("full", ImageLoading.standIn(photo, "small", all))
        assertNull("never the one that is fetched anyway", ImageLoading.standIn(photo, "full") { it == "full" })
        assertNull(ImageLoading.standIn(Photo(id = "1", url = "full"), "full", all))
    }

    @Test
    fun aPhotoWithoutTheOthersIsShownAsItIs() {
        val only = Photo(id = "1", url = "full")
        for (use in PhotoUse.entries) assertEquals("full", pick(use, 720, only, lowMemory = true))
        // Every photo but a card's first has no 320.
        assertEquals("small", pick(PhotoUse.Face, 1080, photo.copy(thumb = null)))
    }
}
