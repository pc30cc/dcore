package app.core.feature.verify

import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.Verification
import app.core.model.VerificationRefusal
import app.core.model.VerificationStatus
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Instant

/** What the page says to each of the server's answers, and which photo a film is compared with. */
class FaceStandingTest {

    private val now = Instant.parse("2027-01-05T12:00:00Z")
    private val later = now.plusSeconds(3_600)

    private fun page(state: VerificationStatus, change: FaceCheckUi.() -> FaceCheckUi = { this }, answer: Verification.() -> Verification = { this }) =
        FaceCheckUi(said = Verification(state).answer(), mainPhoto = MainPhoto.Approved).change().page(now)

    @Test
    fun everyAnswerHasItsPage() {
        assertEquals(FacePage.Reading, FaceCheckUi().page(now))
        assertEquals(FacePage.Unread(FaceTrouble.Busy), FaceCheckUi(trouble = FaceTrouble.Busy).page(now))
        assertEquals(FacePage.Why(superLike = false), page(VerificationStatus.None))
        assertEquals(FacePage.Why(superLike = true), page(VerificationStatus.None) { copy(superLike = true) })
        assertEquals(FacePage.Unseen(until = null), page(VerificationStatus.None) { copy(expiredAt = now) })
        assertEquals(FacePage.TooMany(later), page(VerificationStatus.None) { copy(nextStartAt = later) })
        assertEquals(FacePage.Half, page(VerificationStatus.Started))
        assertEquals(FacePage.Waiting(just = false), page(VerificationStatus.Pending))
        assertEquals(FacePage.Waiting(just = true), page(VerificationStatus.Pending, { copy(justSent = true) }))
        assertEquals(FacePage.Yes(joy = null), page(VerificationStatus.Verified))
        assertEquals(FacePage.No(VerificationRefusal.Unclear, "blurred", later), page(VerificationStatus.Refused) { copy(reason = VerificationRefusal.Unclear, reasonText = "blurred", nextStartAt = later) })
        assertEquals("a reason this build does not know still has its words", FacePage.No(VerificationRefusal.Unknown, "words", null), page(VerificationStatus.Refused) { copy(reasonText = "words") })
        assertEquals(FacePage.Lapsed(until = null), page(VerificationStatus.Lapsed))
        assertEquals("a state from a newer server: its words, and nothing to press", FacePage.Other("words"), page(VerificationStatus.Unknown) { copy(reasonText = "words") })
    }

    @Test
    fun aPhotoThatCannotBeComparedWithComesBeforeTheOffer() {
        assertEquals(FacePage.NoPhoto(waiting = false), page(VerificationStatus.None, { copy(mainPhoto = MainPhoto.Missing) }))
        assertEquals(FacePage.NoPhoto(waiting = true), page(VerificationStatus.Started, { copy(mainPhoto = MainPhoto.InReview) }))
        assertEquals("not known yet: nothing is said about it", FacePage.Why(superLike = false), page(VerificationStatus.None, { copy(mainPhoto = MainPhoto.Unknown) }))
    }

    @Test
    fun aNewMainPhotoTheTeamHasNotSeenComesBeforeAStartThatWouldBeRefused() {
        // The usual way there: another photo came first, the badge went, and the team looks at the photo.
        assertEquals(FacePage.NoPhoto(waiting = true), page(VerificationStatus.Lapsed, { copy(mainPhoto = MainPhoto.InReview) }))
        assertEquals(FacePage.NoPhoto(waiting = false), page(VerificationStatus.Lapsed, { copy(mainPhoto = MainPhoto.Missing) }))
        // Or a no, and the photo they put there because of it.
        assertEquals(FacePage.NoPhoto(waiting = true), page(VerificationStatus.Refused, { copy(mainPhoto = MainPhoto.InReview) }) { copy(reason = VerificationRefusal.NotSamePerson, reasonText = "not alike") })
        assertEquals("from when on it can be done comes first", FacePage.Lapsed(until = later), page(VerificationStatus.Lapsed, { copy(mainPhoto = MainPhoto.InReview) }) { copy(nextStartAt = later) })
    }

    @Test
    fun movementsThatWereGivenCanBeFilmedThoughTheDayIsUsedUp() {
        assertEquals(FacePage.Half, page(VerificationStatus.Started, { copy(underWay = true) }) { copy(nextStartAt = later) })
        assertEquals(FacePage.TooMany(later), page(VerificationStatus.Started) { copy(nextStartAt = later) })
    }

    @Test
    fun aTimeThatIsOverHoldsNobodyUp() {
        val before = now.minusSeconds(1)
        assertEquals(FacePage.Why(superLike = false), page(VerificationStatus.None, { copy(until = before) }) { copy(nextStartAt = before) })
        assertEquals("the later of what was read and what a start was refused with", FacePage.TooMany(later), page(VerificationStatus.None, { copy(until = later) }) { copy(nextStartAt = before) })
    }

    @Test
    fun theFirstPhotoIsTheOneThatCounts() {
        fun stands(vararg photos: Pair<Int, PhotoStatus>) = OwnProfile(id = "me00000000000", photos = photos.map { (at, status) -> OwnPhoto("$at", at, status) }).faceCheckPhoto
        assertEquals(MainPhoto.Missing, stands())
        assertEquals(MainPhoto.Approved, stands(1 to PhotoStatus.Rejected, 0 to PhotoStatus.Approved))
        assertEquals("an approved second photo does not do", MainPhoto.Missing, stands(0 to PhotoStatus.Rejected, 1 to PhotoStatus.Approved))
        assertEquals(MainPhoto.InReview, stands(0 to PhotoStatus.Processing))
        assertEquals(MainPhoto.InReview, stands(0 to PhotoStatus.Review))
        assertEquals(MainPhoto.Unknown, stands(0 to PhotoStatus.Unknown))
    }
}
