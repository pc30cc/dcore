package app.core.feature.profile

import app.core.model.OwnPhoto
import app.core.model.PhotoStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhotoWaitTest {
    private fun photos(vararg states: PhotoStatus) = states.mapIndexed { i, status -> OwnPhoto("p$i", position = i, status = status) }

    @Test
    fun `two photos on their way are looked at, two approved are enough`() {
        assertEquals(PhotoWait.Looking, photos(PhotoStatus.Review, PhotoStatus.Processing).photoWait())
        assertEquals(PhotoWait.Looking, photos(PhotoStatus.Approved, PhotoStatus.Review).photoWait())
        assertNull(photos(PhotoStatus.Approved, PhotoStatus.Rejected, PhotoStatus.Approved, PhotoStatus.Review).photoWait())
    }

    @Test
    fun `a refusal that leaves too few asks for another one`() {
        assertEquals(PhotoWait.NeedsPhoto, photos(PhotoStatus.Approved, PhotoStatus.Rejected).photoWait())
        assertEquals(PhotoWait.NeedsPhoto, photos(PhotoStatus.Review).photoWait())
    }
}
