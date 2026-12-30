package app.core.feature.card

import app.core.model.Catalog
import app.core.model.FieldDef
import app.core.model.Intention
import app.core.model.OwnProfile
import app.core.model.ProfileFieldValue
import app.core.model.ProfilePrompt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Someone's page after its first screen (the photos, the name and the line)
 * reads like meeting them: what they look for, about them, the short facts,
 * their voice, their answers with a photo between each two, the photos left
 * and what they are into.
 */
class ProfileSectionsTest {

    private val voice = ProfilePrompt(3, null, audioMs = 14_200, audioUrl = "https://media.test/a/1.m4a")
    private val spoken = ScreenTestData.negar.copy(prompts = listOf(voice, ProfilePrompt(1, "A trip north")))

    private fun shape(sections: List<ProfileSection>): List<String> = sections.map {
        when (it) {
            is ProfileSection.Goal -> "goal"
            is ProfileSection.About -> "about"
            is ProfileSection.Facts -> "facts"
            is ProfileSection.PromptBlock -> if (it.voice) "voice${it.prompt.promptId}" else "prompt${it.prompt.promptId}"
            is ProfileSection.Photos -> it.photos.joinToString("+", "photo") { photo -> "${photo.index + 1}" }
            is ProfileSection.Chips -> "chips${it.fieldId}"
        }
    }

    @Test
    fun whatTheyLookForLeadsAndAPhotoStandsBetweenTwoAnswers() {
        assertEquals(
            listOf("goal", "about", "facts", "prompt1", "photo2", "prompt2", "photo3+4"),
            shape(profileSections(ScreenTestData.negar, ScreenTestData.catalog)),
        )
    }

    @Test
    fun theFirstPhotoIsTheFirstScreensAndNeverRepeated() {
        val shown = profileSections(ScreenTestData.negar, ScreenTestData.catalog).filterIsInstance<ProfileSection.Photos>().flatMap { it.photos }
        assertEquals(listOf(1, 2, 3), shown.map { it.index })
        assertEquals(ScreenTestData.negar.photos.drop(1), shown.map { it.photo })
    }

    @Test
    fun withNoAnswersThePhotosFollowTheFactsAnOddOneFirst() {
        val card = ScreenTestData.negar.copy(prompts = emptyList(), about = null)
        assertEquals(listOf("goal", "facts", "photo2", "photo3+4"), shape(profileSections(card, ScreenTestData.catalog)))
        val even = card.copy(photos = card.photos.take(3))
        assertEquals(listOf("goal", "facts", "photo2+3"), shape(profileSections(even, ScreenTestData.catalog)))
    }

    @Test
    fun emptyPartsAreLeftOut() {
        val card = ScreenTestData.olivia.copy(about = "  ", prompts = listOf(ProfilePrompt(1, "")))
        assertEquals(emptyList<String>(), shape(profileSections(card, ScreenTestData.catalog)))
    }

    @Test
    fun whatTheyLookForAloneIsACardOfItsOwn() {
        val card = ScreenTestData.olivia.copy(intention = Intention.Friendship)
        assertEquals(listOf(ProfileSection.Goal(Intention.Friendship)), profileSections(card, ScreenTestData.catalog))
        // One this version of the app does not know is not shown as something else.
        assertEquals(emptyList<String>(), shape(profileSections(card.copy(intention = Intention.Unknown), ScreenTestData.catalog)))
    }

    @Test
    fun theJobAndTheCityAreFactsToo() {
        val facts = profileSections(ScreenTestData.negar, ScreenTestData.catalog).filterIsInstance<ProfileSection.Facts>().single()
        assertEquals("Architect", facts.job?.trim('\u2068', '\u2069'))
        assertEquals("Tehran", facts.city?.name)
        assertEquals(listOf(1, 2), facts.lines.map { it.fieldId })
    }

    @Test
    fun theirVoiceComesBeforeWhatTheyWrote() {
        assertEquals(listOf("goal", "about", "facts", "voice3", "prompt1", "photo2", "photo3+4"), shape(profileSections(spoken, ScreenTestData.catalog)))
    }

    @Test
    fun anAnswerToAQuestionThisCatalogueDoesNotKnowIsShownWithoutItsQuestion() {
        // The viewer's copy of the catalogue is older than question 1 (added since): the answer still shows, without a question line.
        val catalog = ScreenTestData.catalog.copy(prompts = ScreenTestData.catalog.prompts.filter { it.id != 1 })
        val prompts = profileSections(ScreenTestData.negar, catalog).filterIsInstance<ProfileSection.PromptBlock>()
        assertEquals(2, prompts.size)
        assertEquals(listOf(1, 2), prompts.map { it.prompt.promptId })
        assertEquals(null, prompts.first().question)
    }

    @Test
    fun promptsCarryTheirQuestionFromTheCatalogue() {
        val prompt = profileSections(ScreenTestData.negar, ScreenTestData.catalog).filterIsInstance<ProfileSection.PromptBlock>().first()
        assertEquals("The best trip I took…", prompt.question)
    }

    @Test
    fun fieldsAreWordedFromTheCatalogueAndPrivateOnesNeverShow() {
        val lines = fieldLines(ScreenTestData.negar, ScreenTestData.catalog)
        assertEquals(listOf(FieldLine(1, "Height", "168 cm"), FieldLine(2, "Smoking", "No")), lines)
        assertTrue(lines.none { it.label == "Religion" })
    }

    @Test
    fun numbersAreWrittenInTheReadersDigits() {
        val persian = { n: Int -> n.toString().map { c -> '۰' + (c - '0') }.joinToString("") }
        assertEquals("۱۶۸ cm", fieldLines(ScreenTestData.negar, ScreenTestData.catalog, persian).first().value)
    }

    @Test
    fun aFieldTheCatalogueNoLongerHasIsSkipped() {
        assertTrue(fieldLines(ScreenTestData.negar, Catalog()).isEmpty())
    }

    @Test
    fun eachKindOfPartHasItsOwnContentType() {
        val card = spoken.copy(fields = spoken.fields + ProfileFieldValue(3, options = listOf(31)))
        val types = profileSections(card, ScreenTestData.catalog).associate { shape(listOf(it)).single() to it.contentType }
        assertEquals(
            mapOf(
                "goal" to "goal", "about" to "about", "facts" to "facts", "voice3" to "voice", "prompt1" to "quote",
                "photo2" to "photo", "photo3+4" to "photos", "chips3" to "chips",
            ),
            types,
        )
    }

    @Test
    fun keysAreUnique() {
        val keys = profileSections(ScreenTestData.negar, ScreenTestData.catalog).map { it.key }
        assertEquals(keys.size, keys.toSet().size)
    }

    @Test
    fun aMultipleChoiceFieldIsChipsAtTheEndInTheFieldsOrder() {
        val card = ScreenTestData.negar.copy(fields = ScreenTestData.negar.fields + ProfileFieldValue(3, options = listOf(33, 31)))
        val sections = profileSections(card, ScreenTestData.catalog)
        assertEquals(listOf("goal", "about", "facts", "prompt1", "photo2", "prompt2", "photo3+4", "chips3"), shape(sections))
        val chips = sections.filterIsInstance<ProfileSection.Chips>().single()
        assertEquals("Languages", chips.label)
        assertEquals(listOf(ChipOption(31, "Persian"), ChipOption(33, "English")), chips.options)
        // The facts no longer repeat it.
        assertTrue(sections.filterIsInstance<ProfileSection.Facts>().single().lines.none { it.fieldId == 3 })
    }

    @Test
    fun whatBothChoseIsShared() {
        val chips = ProfileSection.Chips(3, "Languages", listOf(ChipOption(31, "Persian"), ChipOption(33, "English")))
        assertEquals(setOf(33), sharedOptions(chips, mapOf(3 to setOf(33, 35), 1 to setOf(31))))
        assertEquals(emptySet<Int>(), sharedOptions(chips, mapOf(1 to setOf(31))))
        assertEquals(emptySet<Int>(), sharedOptions(chips, emptyMap()))
    }

    @Test
    fun theSameSingleAnswerIsSharedAndAnotherIsNot() {
        val own = OwnProfile(id = "zzzzzzzzzzzzz", intention = Intention.Serious, fields = listOf(ProfileFieldValue(1, number = 168), ProfileFieldValue(2, option = 21)))
        val mine = ownAnswers(own, ScreenTestData.negar)
        assertEquals(Intention.Serious, mine.intention)
        // Smoking is the same; an equal height is a coincidence, not something in common.
        assertEquals(setOf(2), sharedFacts(ScreenTestData.negar, mine))
        val other = ownAnswers(own.copy(fields = listOf(ProfileFieldValue(2, option = 22))), ScreenTestData.negar)
        assertEquals(emptySet<Int>(), sharedFacts(ScreenTestData.negar, other))
    }

    @Test
    fun nobodySharesAnythingWithThemselves() {
        val own = OwnProfile(id = ScreenTestData.negar.id, intention = Intention.Serious, fields = ScreenTestData.negar.fields)
        assertEquals(OwnAnswers(), ownAnswers(own, ScreenTestData.negar))
        assertEquals(OwnAnswers(), ownAnswers(null, ScreenTestData.negar))
    }

    @Test
    fun anUnansweredOrUnknownChoiceMakesNoChips() {
        val none = ScreenTestData.negar.copy(fields = ScreenTestData.negar.fields + ProfileFieldValue(3, options = listOf(99)))
        assertTrue(profileSections(none, ScreenTestData.catalog).none { it is ProfileSection.Chips })
        val empty = ScreenTestData.negar.copy(fields = ScreenTestData.negar.fields + ProfileFieldValue(3, options = emptyList()))
        assertTrue(profileSections(empty, ScreenTestData.catalog).none { it is ProfileSection.Chips })
    }

    @Test
    fun noTwoCardsAfterEachOtherShareATint() {
        val answers = (1..7).map { ProfilePrompt(it, "Answer $it") }
        for (intention in listOf(null, Intention.Serious, Intention.Marriage, Intention.Friendship, Intention.NotSure)) {
            for (photos in listOf(ScreenTestData.negar.photos, ScreenTestData.negar.photos.take(1))) {
                val sections = profileSections(ScreenTestData.negar.copy(intention = intention, prompts = answers + voice.copy(promptId = 8), photos = photos), ScreenTestData.catalog)
                val tints = cardTints(sections)
                val worn = sections.mapNotNull { tints[it.key] }
                assertEquals("every answer has one", answers.size + 1 + if (intention != null) 1 else 0, worn.size)
                assertTrue("$intention: $worn", worn.zipWithNext().none { (a, b) -> a == b })
            }
        }
    }

    @Test
    fun theStoryBarsFollowTheFingerAndEmptyOnTheWayRound() {
        fun bars(at: Float) = List(3) { storyFill(it, at, 3) }
        assertEquals(listOf(1f, 0f, 0f), bars(0f))
        assertEquals(listOf(1f, 0.5f, 0f), bars(0.5f))
        assertEquals(listOf(1f, 1f, 1f), bars(2f))
        // From the last to the first: the first stays full, the others run out together.
        assertEquals(listOf(1f, 0.75f, 0.75f), bars(2.25f))
    }

    /** Somebody from a province or a city: its name on their page, never its code, and marked where the reader is from there too. */
    @Test
    fun whereTheyAreFromIsNamedAndSharedByItsCode() {
        val catalog = ScreenTestData.catalog.copy(fields = ScreenTestData.catalog.fields + FieldDef(40, "origin", "Originally from", "place"))
        val from = ProfileFieldValue(40, text = "p:17", place = "Fars")
        val card = ScreenTestData.negar.copy(fields = ScreenTestData.negar.fields + from)
        assertEquals("Fars", fieldLines(card, catalog).single { it.fieldId == 40 }.value)
        val unnamed = card.copy(fields = listOf(from.copy(place = null)))
        assertEquals("a name that did not come: nothing, not a code", emptyList<FieldLine>(), fieldLines(unnamed, catalog))
        fun shares(code: String) = 40 in sharedFacts(card, ownAnswers(OwnProfile("me", fields = listOf(ProfileFieldValue(40, text = code, place = "x"))), card))
        assertTrue(shares("p:17"))
        assertTrue("a city of it is another answer", !shares("c:115019"))
    }
}
