package app.core.feature.verify

import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.Verification
import app.core.model.VerificationStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Duration
import java.time.Instant

/** When Home has something to say about the face check, and what. */
class FaceOfferTest {

    private val now = Instant.parse("2027-01-05T12:00:00Z")
    private val later = now.plusSeconds(3_600)
    private val me = OwnProfile(id = "me00000000000", photos = listOf(OwnPhoto("1", 0, PhotoStatus.Approved)))

    private fun offer(profile: OwnProfile = me, said: Verification? = null, kept: OwnFaceCheck.Kept? = OwnFaceCheck.Kept()) = faceOffer(profile, said, kept, now, days = 7)

    @Test
    fun homeOffersOnlyWhatCanBeDoneAtOnce() {
        assertEquals(FaceOffer.Try, offer())
        assertNull("they have it", offer(me.copy(verified = true)))
        assertNull("the server says so before the profile does", offer(said = Verification(VerificationStatus.Verified)))
        assertNull("nothing to compare with", offer(me.copy(photos = listOf(OwnPhoto("1", 0, PhotoStatus.Review)))))
        assertNull("the day is used up", offer(said = Verification(VerificationStatus.Refused, nextStartAt = later)))
        assertEquals("and open again", FaceOffer.Try, offer(said = Verification(VerificationStatus.Refused, nextStartAt = now)))
        assertEquals("the badge that lapsed can come back", FaceOffer.Try, offer(said = Verification(VerificationStatus.Lapsed)))
        assertNull("a state this build does not know", offer(said = Verification(VerificationStatus.Unknown)))
    }

    @Test
    fun aFilmThatWaitsAndALaterKeepItAway() {
        val at = now.toEpochMilli()
        val day = Duration.ofDays(1).toMillis()
        assertNull(offer(kept = OwnFaceCheck.Kept(sentAt = at - day)))
        assertNull(offer(kept = OwnFaceCheck.Kept(laterAt = at - 6 * day)))
        assertEquals(FaceOffer.Try, offer(kept = OwnFaceCheck.Kept(laterAt = at - 7 * day)))
    }

    @Test
    fun itsPlaceIsKeptOnlyWhileItMayStillComeToStandThere() {
        assertEquals("the phone's own marks are being read", FaceOffer.Soon, offer(kept = null))
        assertNull("they have it", offer(me.copy(verified = true), kept = null))
        assertNull("nothing to compare with", offer(me.copy(photos = emptyList()), kept = null))
        assertNull("the day is used up", offer(said = Verification(VerificationStatus.Refused, nextStartAt = later), kept = null))
    }

    @Test
    fun aYesNobodySawComesBeforeEverything() {
        val news = OwnFaceCheck.Kept(sentAt = now.toEpochMilli(), laterAt = now.toEpochMilli(), news = true)
        assertEquals(FaceOffer.Yes, offer(me.copy(verified = true), Verification(VerificationStatus.Verified), news))
    }
}
