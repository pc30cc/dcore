package app.core.feature.onboarding

import app.core.model.AccountLocation
import app.core.model.AccountStatus
import app.core.model.Catalog
import app.core.model.City
import app.core.model.Config
import app.core.model.ConsentKind
import app.core.model.DiscoveryPreferences
import app.core.model.FieldDef
import app.core.model.Gender
import app.core.model.Intention
import app.core.model.Limits
import app.core.model.Me
import app.core.model.OnboardingCodes
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.PromptDef
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class OnboardingPlanTest {

    private val config = Config(
        catalog = Catalog(
            fields = listOf(FieldDef(1, "height", "Height", "number", min = 120, max = 230), FieldDef(4, "religion", "Religion", "text", sensitive = true)),
            prompts = listOf(PromptDef(1, "A perfect day…"), PromptDef(3, "Hear my voice…", category = "voice")),
        ),
        limits = Limits(photosMin = 2),
    )

    private fun me(
        step: Int = 0,
        name: String = "",
        birth: LocalDate? = null,
        gender: Gender = Gender.Unknown,
        interested: List<Gender> = emptyList(),
        intention: Intention? = null,
        photos: List<PhotoStatus> = emptyList(),
        city: Boolean = false,
        due: List<ConsentKind> = listOf(ConsentKind.Guidelines),
    ) = Me(
        id = "nnewacct2zzzz",
        status = AccountStatus.Onboarding,
        onboardingStep = step,
        profile = OwnProfile(
            id = "nnewacct2zzzz", name = name, birthDate = birth, gender = gender, intention = intention,
            photos = photos.mapIndexed { i, s -> OwnPhoto("10$i", i, s) },
        ),
        preferences = DiscoveryPreferences(interestedIn = interested),
        location = if (city) AccountLocation(City(1, "Tehran", "IR"), "IR") else AccountLocation(),
        consentsDue = due,
    )

    private fun facts(me: Me, privacy: Boolean = true, askable: Boolean = true) = OnboardingFacts.from(me, config, privacy, askable)

    @Test
    fun `a new account starts at the name, or at the privacy notice on a phone that has not shown it`() {
        assertEquals(OnboardingStep.Name, OnboardingPlan.resume(facts(me())))
        assertEquals(OnboardingStep.Privacy, OnboardingPlan.resume(facts(me(), privacy = false)))
        // Once the basics are on the server, the notice was accepted: it is not shown again anywhere.
        val basics = me(step = OnboardingCodes.INTERESTED_IN, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman)
        assertFalse(OnboardingStep.Privacy in OnboardingPlan.visible(facts(basics, privacy = false)))
    }

    @Test
    fun `terms raised during sign-up show the notice again, after the basics too`() {
        val basics = me(step = OnboardingCodes.INTERESTED_IN, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman, due = listOf(ConsentKind.Terms, ConsentKind.Guidelines))
        assertEquals(OnboardingStep.Privacy, OnboardingPlan.resume(facts(basics, privacy = true)))
    }

    @Test
    fun `sign-up carries on from what the server holds`() {
        val afterBasics = me(step = OnboardingCodes.INTERESTED_IN, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman)
        assertEquals(OnboardingStep.InterestedIn, OnboardingPlan.resume(facts(afterBasics)))
        val photosStarted = afterBasics.copy(
            onboardingStep = OnboardingCodes.PHOTOS,
            profile = afterBasics.profile!!.copy(intention = Intention.Serious, photos = listOf(OwnPhoto("1", 0, PhotoStatus.Approved))),
            preferences = DiscoveryPreferences(interestedIn = listOf(Gender.Man)),
        )
        assertEquals(OnboardingStep.Photos, OnboardingPlan.resume(facts(photosStarted)))
    }

    @Test
    fun `a required answer missing on the server wins over a stored step past it`() {
        // Stored far ahead, yet no birth date: back to it.
        val f = facts(me(step = OnboardingCodes.LOCATION, name = "Sara"))
        assertEquals(OnboardingStep.BirthDate, OnboardingPlan.resume(f))
        // Photos refused by moderation no longer count.
        val refused = me(
            step = OnboardingCodes.LOCATION, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman,
            interested = listOf(Gender.Man), intention = Intention.Friendship, photos = listOf(PhotoStatus.Approved, PhotoStatus.Rejected),
        )
        assertEquals(OnboardingStep.Photos, OnboardingPlan.resume(facts(refused)))
    }

    @Test
    fun `a default the server filled in does not skip the choice`() {
        val defaulted = me(step = OnboardingCodes.INTERESTED_IN, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman, interested = listOf(Gender.Man))
        assertEquals(OnboardingStep.InterestedIn, OnboardingPlan.resume(facts(defaulted)))
    }

    @Test
    fun `optional steps count once passed, and steps with nothing to ask are not shown`() {
        val f = facts(
            me(
                step = OnboardingCodes.FIELDS, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman,
                interested = listOf(Gender.Man), intention = Intention.Marriage, photos = listOf(PhotoStatus.Processing, PhotoStatus.Review),
            ),
            askable = false,
        )
        assertTrue(OnboardingPlan.isDone(OnboardingStep.Prompts, f))
        assertEquals(OnboardingStep.Fields, OnboardingPlan.resume(f))
        assertFalse("no permission to ask for", OnboardingStep.Notifications in OnboardingPlan.visible(f))
        val noCatalog = OnboardingFacts.from(me(), Config(), privacyAccepted = true, notificationsAskable = true)
        assertFalse(OnboardingStep.Prompts in OnboardingPlan.visible(noCatalog))
        assertFalse(OnboardingStep.Fields in OnboardingPlan.visible(noCatalog))
    }

    @Test
    fun `a field the panel made required after the step was passed takes sign-up back to it`() {
        val past = me(
            step = OnboardingCodes.LOCATION, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman,
            interested = listOf(Gender.Man), intention = Intention.Marriage, photos = listOf(PhotoStatus.Approved, PhotoStatus.Approved),
        )
        assertTrue(OnboardingPlan.isDone(OnboardingStep.Fields, facts(past)))
        val required = config.copy(
            catalog = config.catalog.copy(fields = config.catalog.fields + FieldDef(7, "smoking", "Smoking", "single", options = listOf(app.core.model.FieldOption(1, "No")), required = true)),
        )
        val missing = OnboardingFacts.from(past, required, privacyAccepted = true, notificationsAskable = true)
        assertTrue(missing.fieldsMissing)
        assertFalse(OnboardingPlan.isDone(OnboardingStep.Fields, missing))
        assertEquals(OnboardingStep.Fields, OnboardingPlan.resume(missing))
        // Answered on the server: done again.
        val answered = past.copy(profile = past.profile!!.copy(fields = listOf(app.core.model.ProfileFieldValue(7, option = 1))))
        assertFalse(OnboardingFacts.from(answered, required, privacyAccepted = true, notificationsAskable = true).fieldsMissing)
    }

    @Test
    fun `sensitive fields and voice prompts are not part of sign-up`() {
        val onlySensitive = Config(catalog = Catalog(fields = listOf(FieldDef(4, "religion", "Religion", "text", sensitive = true)), prompts = listOf(PromptDef(3, "Voice", "voice"))))
        val f = OnboardingFacts.from(me(), onlySensitive, privacyAccepted = true, notificationsAskable = true)
        assertFalse(f.hasFields)
        assertFalse(f.hasPrompts)
    }

    @Test
    fun `everything done leaves only the finish`() {
        val done = me(
            step = OnboardingCodes.DONE, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman,
            interested = listOf(Gender.Man), intention = Intention.Marriage, photos = listOf(PhotoStatus.Approved, PhotoStatus.Approved),
            city = true, due = emptyList(),
        )
        assertNull(OnboardingPlan.resume(facts(done)))
        // The guidelines raised to a new version are asked again.
        assertEquals(OnboardingStep.Guidelines, OnboardingPlan.resume(facts(done.copy(consentsDue = listOf(ConsentKind.Guidelines)))))
    }

    @Test
    fun `going on skips what is done, going back skips what is fixed`() {
        val f = facts(
            me(step = OnboardingCodes.PHOTOS, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman, interested = listOf(Gender.Man), intention = Intention.Serious),
        )
        // From the name (edited again), straight on to the first step not done.
        assertEquals(OnboardingStep.Photos, OnboardingPlan.next(OnboardingStep.Name, f))
        // Back from interests passes over the birth date and gender, set once.
        assertEquals(OnboardingStep.Name, OnboardingPlan.previous(OnboardingStep.InterestedIn, f))
        assertNull(OnboardingPlan.previous(OnboardingStep.Name, f))
        assertFalse(OnboardingPlan.canRevisit(OnboardingStep.BirthDate, f))
    }

    @Test
    fun `the progress counts the steps shown`() {
        val f = facts(me(), askable = false)
        val (position, count) = OnboardingPlan.progress(OnboardingStep.Name, f)
        assertEquals(1, position)
        assertEquals(OnboardingPlan.visible(f).size, count)
        assertEquals(count, OnboardingPlan.progress(OnboardingStep.Guidelines, f).first)
    }

    // MARK: - Steps from other parts of the app

    private val aheadOfPhotos = GuestStop("ahead", before = OnboardingStep.Photos)
    private val atTheEnd = GuestStop("end")

    /** An account that has answered everything before the photos. */
    private fun atPhotos() = facts(
        me(step = OnboardingCodes.PHOTOS, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman, interested = listOf(Gender.Man), intention = Intention.Serious),
    )

    private fun OnboardingFacts.asking(vararg guests: GuestStop, passed: Set<String> = emptySet()) = copy(guests = guests.toList(), guestsPassed = passed)

    @Test
    fun `a step from outside stands where it was put, and the way is one longer`() {
        val own = facts(me())
        // In whatever order they were handed in.
        val asking = own.asking(atTheEnd, aheadOfPhotos)
        val way = OnboardingPlan.visible(asking)
        assertEquals(OnboardingPlan.visible(own).size + 2, way.size)
        assertEquals(aheadOfPhotos, way[way.indexOf(OnboardingStep.Photos) - 1])
        assertEquals(atTheEnd, way.last())
        // Every step after it is one further on; the ones before stay.
        assertEquals(OnboardingPlan.progress(OnboardingStep.Name, own).first, OnboardingPlan.progress(OnboardingStep.Name, asking).first)
        assertEquals(OnboardingPlan.progress(OnboardingStep.Photos, own).first + 1, OnboardingPlan.progress(OnboardingStep.Photos, asking).first)
        assertEquals(way.size to way.size, OnboardingPlan.progress(atTheEnd, asking))
        // With nothing handed in, the way is sign-up's own.
        assertEquals(OnboardingPlan.visible(own), OnboardingPlan.visible(own.asking()))
    }

    @Test
    fun `sign-up stops at it once, and never leads back to one that was answered`() {
        val waiting = atPhotos().asking(aheadOfPhotos)
        assertEquals(aheadOfPhotos, OnboardingPlan.next(OnboardingStep.Intention, waiting))
        assertEquals(aheadOfPhotos, OnboardingPlan.resume(waiting))
        assertEquals(OnboardingStep.Intention, OnboardingPlan.previous(aheadOfPhotos, waiting))
        assertEquals(OnboardingStep.Photos, OnboardingPlan.next(aheadOfPhotos, waiting.copy(guestsPassed = setOf("ahead"))))

        val answered = atPhotos().asking(aheadOfPhotos, passed = setOf("ahead"))
        assertEquals(OnboardingStep.Photos, OnboardingPlan.next(OnboardingStep.Intention, answered))
        assertEquals("back from the photos goes to the step before it", OnboardingStep.Intention, OnboardingPlan.previous(OnboardingStep.Photos, answered))
        // The line does not shrink under somebody who has answered.
        assertEquals(OnboardingPlan.visible(waiting).size, OnboardingPlan.visible(answered).size)
    }

    @Test
    fun `somebody already past its place is not led back to it`() {
        val past = facts(
            me(
                step = OnboardingCodes.PROMPTS, name = "Sara", birth = LocalDate.of(1995, 4, 2), gender = Gender.Woman,
                interested = listOf(Gender.Man), intention = Intention.Serious, photos = listOf(PhotoStatus.Approved, PhotoStatus.Approved),
            ),
        ).asking(aheadOfPhotos)
        assertEquals(OnboardingStep.Prompts, OnboardingPlan.resume(past))
        assertEquals(OnboardingStep.Photos, OnboardingPlan.previous(OnboardingStep.Prompts, past))
    }

    @Test
    fun `one that is not on the way any more lets the way go on from its place`() {
        val gone = atPhotos()
        assertEquals(OnboardingStep.Photos, OnboardingPlan.next(aheadOfPhotos, gone))
        assertEquals(OnboardingStep.Intention, OnboardingPlan.previous(aheadOfPhotos, gone))
        assertEquals(OnboardingPlan.progress(OnboardingStep.Photos, gone), OnboardingPlan.progress(aheadOfPhotos, gone))
    }

    @Test
    fun `a person who left stands where they were, unless something before it is missing or it is answered for good`() {
        val f = atPhotos().asking(aheadOfPhotos)
        assertTrue("an answer being changed", OnboardingPlan.canStandAt(OnboardingStep.Name, f))
        assertTrue(OnboardingPlan.canStandAt(aheadOfPhotos, f))
        assertFalse("the question before it is still open", OnboardingPlan.canStandAt(OnboardingStep.Photos, f))
        assertFalse("set once", OnboardingPlan.canStandAt(OnboardingStep.Gender, f))
        assertFalse("not on the way", OnboardingPlan.canStandAt(atTheEnd, f))
        // The birth date goes to the server with the gender: until then this phone's word for it is enough.
        val named = facts(me(step = OnboardingCodes.BIRTH_DATE, name = "Sara"))
        assertFalse(OnboardingPlan.canStandAt(OnboardingStep.Gender, named))
        assertTrue(OnboardingPlan.canStandAt(OnboardingStep.Gender, named, kept = setOf(OnboardingStep.BirthDate)))
    }

    @Test
    fun `each step stores the next one's number when passed, the last one DONE`() {
        assertEquals(OnboardingCodes.BIRTH_DATE, OnboardingStep.Name.passedCode)
        assertEquals(OnboardingCodes.DONE, OnboardingStep.Guidelines.passedCode)
        val codes = OnboardingStep.entries.map { it.code }
        assertEquals(codes.sorted(), codes)
        assertTrue(codes.all { it in 0..50 } && OnboardingCodes.DONE <= 50)
    }
}
