package app.core.feature.deck

import app.core.feature.card.PhotoWords
import app.core.model.Catalog
import app.core.model.FieldDef
import app.core.model.FieldOption
import app.core.model.OwnProfile
import app.core.model.ProfileCard
import app.core.model.ProfileFieldValue
import app.core.model.ProfilePrompt
import app.core.model.PromptDef
import app.core.ui.icons.AppIcons
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a card's photos tell about the person, in what order, and which chips a row has room for. */
class DeckFactsTest {

    private val catalog = Catalog(
        fields = listOf(
            FieldDef(3, "languages", "Languages", "multi", options = listOf(FieldOption(31, "Persian"), FieldOption(33, "English"))),
            FieldDef(4, "pets", "Pets", "multi", options = listOf(FieldOption(41, "Cat"), FieldOption(42, "Dog"))),
            FieldDef(8, "interests", "Interests", "multi", options = listOf(FieldOption(81, "Travel"), FieldOption(82, "Books"), FieldOption(83, "Coffee"))),
        ),
        prompts = listOf(PromptDef(1, "The best trip I took…"), PromptDef(2, "A perfect day is…")),
    )

    private val card = ProfileCard(
        id = "someone",
        v = 1,
        name = "Someone",
        about = "  Mountains\n\nand bitter coffee. ",
        prompts = listOf(ProfilePrompt(1, "North, with no plan"), ProfilePrompt(2, "A long breakfast")),
        fields = listOf(ProfileFieldValue(3, options = listOf(31, 33)), ProfileFieldValue(8, options = listOf(81, 83))),
    )

    private fun reader(vararg fields: ProfileFieldValue) = OwnProfile(id = "reader", fields = fields.toList())
    private fun chip(text: String, rank: Int) = FactChip(AppIcons.Star, text, rank)

    @Test
    fun aPhotoTellsOneThingAndTheNextOneSomethingElse() {
        val facts = cardFacts(card, FactSource(catalog, reader(ProfileFieldValue(8, options = listOf(83)))), listOf(chip("Something serious", 1)))
        assertEquals(
            listOf(
                CardFact.Short(listOf(chip("Something serious", 1))),
                // Their own words as one paragraph, whatever lines they were typed in.
                CardFact.About("Mountains and bitter coffee."),
                CardFact.Answer("The best trip I took…", "North, with no plan"),
                // What both chose stands first.
                CardFact.Interests("Interests", listOf(Interest("Coffee", shared = true), Interest("Travel", shared = false))),
                CardFact.Answer("A perfect day is…", "A long breakfast"),
            ),
            facts,
        )
    }

    @Test
    fun whatACardLacksLeavesNoGap() {
        val bare = card.copy(about = " \n ", prompts = listOf(ProfilePrompt(1, null, audioUrl = "https://media.test/v.m4a"), ProfilePrompt(9, "An answer to a question taken away since")), fields = emptyList())
        assertEquals(listOf(CardFact.Answer(null, "An answer to a question taken away since")), cardFacts(bare, FactSource(catalog), emptyList()))
        assertEquals(emptyList<CardFact>(), cardFacts(bare.copy(prompts = emptyList()), FactSource(catalog), emptyList()))
    }

    @Test
    fun theRowOfShortFactsHoldsThreeAndLetsTheLeastOfThemGo() {
        val chips = listOf(chip("Super liked you", 0), chip("Something serious", 1), chip("168 cm", 3), chip("Coffee, you both", 2))
        val row = cardFacts(card.copy(about = null, prompts = emptyList(), fields = emptyList()), FactSource(catalog), chips).single() as CardFact.Short
        assertEquals(listOf("Super liked you", "Something serious", "Coffee, you both"), row.chips.map { it.text })
    }

    @Test
    fun thePanelSaysWhichPhotoTellsWhatAndHowManyShortFactsStandTogether() {
        val source = FactSource(catalog)
        val chips = listOf(chip("Something serious", 1), chip("168 cm", 3), chip("Coffee, you both", 2))
        fun told(vararg order: PhotoWords, most: Int = 3) = cardFacts(card, source, chips, order.toList(), most)
        val facts = CardFact.Short(chips)
        val about = CardFact.About("Mountains and bitter coffee.")
        val north = CardFact.Answer("The best trip I took…", "North, with no plan")
        val breakfast = CardFact.Answer("A perfect day is…", "A long breakfast")
        assertEquals(listOf(about, facts), told(PhotoWords.About, PhotoWords.Facts))
        // The first answer in its turn, the others after everything else; without a turn there is none.
        assertEquals(listOf(north, facts, about, breakfast), told(PhotoWords.Answers, PhotoWords.Facts, PhotoWords.About))
        assertEquals("Interests", (told(PhotoWords.Interests).single() as CardFact.Interests).label)
        // Fewer together: those that say most, where they stood.
        assertEquals(listOf("Something serious", "Coffee, you both"), (told(PhotoWords.Facts, most = 2).single() as CardFact.Short).chips.map { it.text })
        assertEquals(listOf("Something serious"), (told(PhotoWords.Facts, most = 1).single() as CardFact.Short).chips.map { it.text })
    }

    /** Somebody spent a super like to be seen: no order and no number of the panel hides it. */
    @Test
    fun aSuperLikeIsOnTheFirstPhotoWhateverThePanelSays() {
        val gold = FactChip(AppIcons.Star, "Super liked you", rank = 0, tone = FactTone.Gold)
        val chips = listOf(gold, chip("Something serious", 1), chip("168 cm", 3))
        fun told(vararg order: PhotoWords, most: Int = 3) = cardFacts(card, FactSource(catalog), chips, order.toList(), most)
        // In the row of short facts where that comes first, and it counts there.
        assertEquals(listOf(gold, chip("Something serious", 1)), (told(PhotoWords.Facts, PhotoWords.About, most = 2).first() as CardFact.Short).chips)
        // Else on its own, and not a second time where they come later.
        assertEquals(
            listOf(CardFact.Short(listOf(gold)), CardFact.About("Mountains and bitter coffee."), CardFact.Short(chips - gold)),
            told(PhotoWords.About, PhotoWords.Facts),
        )
        assertEquals(CardFact.Short(listOf(gold)), told(PhotoWords.Interests).first())
    }

    @Test
    fun whatTwoPeopleShareIsSaidOnlyWhenItIsTrueAndNeverALanguage() {
        assertEquals("Coffee", sharedChoice(card, FactSource(catalog, reader(ProfileFieldValue(8, options = listOf(82, 83))))))
        // A language almost everyone here speaks is nothing to talk about.
        assertNull(sharedChoice(card, FactSource(catalog, reader(ProfileFieldValue(3, options = listOf(31))))))
        assertNull(sharedChoice(card, FactSource(catalog, reader(ProfileFieldValue(8, options = listOf(82))))))
        // The reader's own answers are not known, or the card is their own.
        assertNull(sharedChoice(card, FactSource(catalog, own = null)))
        assertNull(sharedChoice(card, FactSource(catalog, reader(ProfileFieldValue(8, options = listOf(83))).copy(id = card.id))))
        // Interests before pets, whatever order the panel keeps the fields in.
        val both = card.copy(fields = card.fields + ProfileFieldValue(4, options = listOf(41)))
        assertEquals("Coffee", sharedChoice(both, FactSource(catalog, reader(ProfileFieldValue(4, options = listOf(41)), ProfileFieldValue(8, options = listOf(83))))))
        assertEquals("Cat", sharedChoice(both, FactSource(catalog, reader(ProfileFieldValue(4, options = listOf(41))))))
    }

    @Test
    fun aRowOfCardsDoesNotSayTheSameThingInCommon() {
        val source = FactSource(catalog, reader(ProfileFieldValue(8, options = listOf(81, 83))))
        val said = (1..12).map { sharedChoice(card.copy(id = "person$it"), source) }
        assertEquals(setOf("Travel", "Coffee"), said.toSet())
        // The same card says the same thing each time it is drawn.
        assertEquals(said, (1..12).map { sharedChoice(card.copy(id = "person$it"), source) })
    }

    @Test
    fun aFactIsHeardInOneBreath() {
        assertEquals("Something serious, 168 cm", CardFact.Short(listOf(chip("Something serious", 1), chip("168 cm", 3))).spoken(", "))
        assertEquals("The best trip I took…, North", CardFact.Answer("The best trip I took…", "North").spoken(", "))
        assertEquals("Interests: Coffee, Travel", CardFact.Interests("Interests", listOf(Interest("Coffee", true), Interest("Travel", false))).spoken(", "))
    }

    @Test
    fun chipsThatDoNotFitGoByTheirRankAndOneAlwaysStays() {
        val widths = listOf(100, 60, 90)
        val ranks = listOf(1, 3, 2)
        assertEquals(listOf(listOf(0, 1, 2)), chipRows(widths, ranks, room = 266, gap = 8, rows = 1))
        // One pixel less: the middle one, of the highest rank, gives way, not the last in the row.
        assertEquals(listOf(listOf(0, 2)), chipRows(widths, ranks, room = 265, gap = 8, rows = 1))
        assertEquals(listOf(listOf(0)), chipRows(widths, ranks, room = 197, gap = 8, rows = 1))
        // Wider than the room, it is cut short rather than left out.
        assertEquals(listOf(listOf(0)), chipRows(widths, ranks, room = 40, gap = 8, rows = 1))
        // Two rows take them all.
        assertEquals(listOf(listOf(0, 1), listOf(2)), chipRows(widths, ranks, room = 170, gap = 8, rows = 2))
        assertTrue(chipRows(emptyList(), emptyList(), room = 100, gap = 8, rows = 1).isEmpty())
    }
}
