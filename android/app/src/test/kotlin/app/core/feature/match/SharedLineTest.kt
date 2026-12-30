package app.core.feature.match

import app.core.feature.card.ScreenTestData
import app.core.model.Catalog
import app.core.model.City
import app.core.model.FieldDef
import app.core.model.FieldOption
import app.core.model.Intention
import app.core.model.OwnProfile
import app.core.model.ProfileFieldValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The one true line about two people: what they both like, else where they are from, else the city, else what they look for; nothing made up. */
class SharedLineTest {

    private val catalog = Catalog(
        fields = listOf(
            FieldDef(7, "interests", "Interests", "multi", options = listOf(FieldOption(71, "Mountains"), FieldOption(72, "Cinema"), FieldOption(73, "Books"))),
            FieldDef(8, "food", "Food", "multi", options = listOf(FieldOption(81, "Coffee"))),
            FieldDef(9, "religion", "Religion", "single", options = listOf(FieldOption(91, "Rather not say"))),
            FieldDef(10, "origin", "Originally from", "place"),
        ),
    )
    private val tehran = City(112931, "Tehran", "IR")

    private fun mine(vararg fields: ProfileFieldValue, city: City? = null, intention: Intention? = null, traveling: Boolean = false) =
        OwnProfile(id = "me", fields = fields.toList(), city = city, intention = intention, traveling = traveling)

    private fun theirs(vararg fields: ProfileFieldValue, city: City? = null, intention: Intention? = null, traveling: Boolean = false) =
        ScreenTestData.negar.copy(fields = fields.toList(), city = city, intention = intention, traveling = traveling)

    @Test
    fun whatTheyBothLikeComesFirstInTheCataloguesOrderAndAtMostTwo() {
        val shared = shared(
            mine(ProfileFieldValue(7, options = listOf(71, 72, 73)), city = tehran),
            theirs(ProfileFieldValue(7, options = listOf(73, 72, 71)), city = tehran),
            catalog,
        )
        assertEquals(Shared.Likes(listOf("Mountains", "Cinema")), shared)
    }

    @Test
    fun theirFoodCountsWhereTheInterestsDiffer() {
        val shared = shared(
            mine(ProfileFieldValue(7, options = listOf(71)), ProfileFieldValue(8, options = listOf(81))),
            theirs(ProfileFieldValue(7, options = listOf(72)), ProfileFieldValue(8, options = listOf(81))),
            catalog,
        )
        assertEquals(Shared.Likes(listOf("Coffee")), shared)
    }

    /** Religion, children and the like are theirs to speak about: the same answer to them is never the line. */
    @Test
    fun anAnswerThatIsNotALikingIsNeverTheLine() {
        assertNull(shared(mine(ProfileFieldValue(9, options = listOf(91))), theirs(ProfileFieldValue(9, options = listOf(91))), catalog))
    }

    @Test
    fun fromTheSamePlaceComesBeforeTheCityTheyLiveIn() {
        fun from(code: String, name: String) = ProfileFieldValue(10, text = code, place = name)
        assertEquals(Shared.SameOrigin("Shiraz"), shared(mine(from("c:115019", "Shiraz"), city = tehran), theirs(from("c:115019", "Shiraz"), city = tehran), catalog))
        // A city and its province are two answers.
        assertEquals(Shared.SameCity("Tehran"), shared(mine(from("p:17", "Fars"), city = tehran), theirs(from("c:115019", "Shiraz"), city = tehran), catalog))
        assertNull(shared(mine(), theirs(from("c:115019", "Shiraz")), catalog))
    }

    @Test
    fun theSameCityUnlessOneOfThemIsTravelling() {
        assertEquals(Shared.SameCity("Tehran"), shared(mine(city = tehran), theirs(city = tehran), catalog))
        assertNull(shared(mine(city = tehran), theirs(city = tehran, traveling = true), catalog))
        assertNull(shared(mine(city = tehran), theirs(city = City(1, "Shiraz", "IR")), catalog))
    }

    @Test
    fun theSameGoalOnlyWhenBothAreSureOfIt() {
        assertEquals(Shared.SameGoal(Intention.Serious), shared(mine(intention = Intention.Serious), theirs(intention = Intention.Serious), catalog))
        assertNull(shared(mine(intention = Intention.NotSure), theirs(intention = Intention.NotSure), catalog))
        assertNull(shared(mine(), theirs(), catalog))
    }
}
