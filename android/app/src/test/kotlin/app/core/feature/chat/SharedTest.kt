package app.core.feature.chat

import app.core.feature.card.ScreenTestData
import app.core.model.Catalog
import app.core.model.City
import app.core.model.FieldDef
import app.core.model.FieldOption
import app.core.model.Intention
import app.core.model.OwnProfile
import app.core.model.ProfileCard
import app.core.model.ProfileFieldValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

/** The one true thing the start of a thread says two people share, and the profiles it knows for that. */
class SharedTest {

    private val catalog = Catalog(
        fields = listOf(
            FieldDef(1, "interests", "Interests", "multi", options = listOf(FieldOption(11, "Hiking"), FieldOption(12, "Films"), FieldOption(13, "Cooking"))),
            FieldDef(2, "pets", "Pets", "single", options = listOf(FieldOption(21, "Cat"), FieldOption(22, "None"))),
            FieldDef(3, "languages", "Languages", "multi", options = listOf(FieldOption(31, "English"), FieldOption(32, "Turkish"))),
            FieldDef(4, "food", "Food", "single", options = listOf(FieldOption(41, "Kebab")), isPrivate = true),
        ),
    )

    private val tehran = City(1, "Tehran")
    private val own = OwnProfile(id = "me", intention = Intention.Serious)
    private val card = ProfileCard(id = "them", v = 1, name = "Negar", intention = Intention.NotSure)

    private fun OwnProfile.has(vararg fields: ProfileFieldValue) = copy(fields = fields.toList())
    private fun ProfileCard.has(vararg fields: ProfileFieldValue) = copy(fields = fields.toList())
    private fun of(id: Int, vararg options: Int) = ProfileFieldValue(id, options = options.toList())
    private fun one(id: Int, option: Int) = ProfileFieldValue(id, option = option)

    @Test
    fun whatTheyDoComesBeforeWhatTheyAre() {
        val shared = sharedOf(own.copy(city = tehran).has(of(1, 11, 12, 13), one(2, 21)), card.copy(city = tehran).has(of(1, 13, 12, 11), one(2, 21)), catalog)
        assertEquals("two of them are enough", Shared(SharedKind.Interests, listOf("Hiking", "Films")), shared)
    }

    @Test
    fun answersThatSayNothingAreNotShared() {
        assertNull("no pet, the app's own language, a private answer", sharedOf(own.has(one(2, 22), of(3, 31), one(4, 41)), card.has(one(2, 22), of(3, 31), one(4, 41)), catalog))
        assertEquals(Shared(SharedKind.Languages, listOf("Turkish")), sharedOf(own.has(of(3, 31, 32)), card.has(of(3, 31, 32)), catalog))
    }

    @Test
    fun theCityIsSharedOnlyWhileBothLiveThere() {
        assertEquals(Shared(SharedKind.City, listOf("Tehran")), sharedOf(own.copy(city = tehran), card.copy(city = tehran), catalog))
        assertNull(sharedOf(own.copy(city = tehran), card.copy(city = tehran, traveling = true), catalog))
        assertNull(sharedOf(own.copy(city = tehran), card.copy(city = City(2, "Shiraz")), catalog))
    }

    @Test
    fun theSameAimIsTheLastThingSaid() {
        assertEquals(Shared(SharedKind.Aim, listOf("serious")), sharedOf(own, card.copy(intention = Intention.Serious), catalog))
        assertNull("not being sure is nothing to share", sharedOf(own.copy(intention = Intention.NotSure), card, catalog))
    }

    @Test
    fun aProfileIsKnownOnlyToTheAccountThatOpenedIt() {
        val known = KnownCards(most = 2)
        val negar = ScreenTestData.negar
        known.keep("me", negar)
        assertSame(negar, known.of("me", negar.id))
        assertNull(known.of("someone else", negar.id))
        // The oldest goes when there are too many.
        known.keep("me", card)
        known.keep("me", card.copy(id = "third"))
        assertNull(known.of("me", negar.id))
        assertEquals("them", known.of("me", "them")?.id)
    }
}
