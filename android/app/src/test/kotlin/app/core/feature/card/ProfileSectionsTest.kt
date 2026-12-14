package app.core.feature.card

import app.core.model.Catalog
import app.core.model.ProfilePrompt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The full profile after its first screen (the photos, the name and the
 * line) is one continuous page: about, the voice answers, the fact grid,
 * then each answer with one more photo after it.
 */
class ProfileSectionsTest {

    private fun shape(sections: List<ProfileSection>): List<String> = sections.map {
        when (it) {
            is ProfileSection.PhotoBlock -> "photo${it.index + 1}"
            is ProfileSection.About -> "about"
            is ProfileSection.PromptBlock -> if (it.voice) "voice${it.prompt.promptId}" else "prompt${it.prompt.promptId}"
            is ProfileSection.Fields -> "fields"
            is ProfileSection.Chips -> "chips${it.fieldId}"
        }
    }

    @Test
    fun aboutAndTheFactsLeadThenEachAnswerBringsOneMorePhoto() {
        val sections = profileSections(ScreenTestData.negar, ScreenTestData.catalog)
        assertEquals(
            listOf("about", "fields", "prompt1", "photo2", "prompt2", "photo3", "photo4"),
            shape(sections),
        )
    }

    @Test
    fun theFirstPhotoIsTheFirstScreensAndNeverRepeated() {
        val sections = profileSections(ScreenTestData.negar, ScreenTestData.catalog)
        assertTrue(sections.filterIsInstance<ProfileSection.PhotoBlock>().none { it.index == 0 })
    }

    @Test
    fun withNoPromptsThePhotosFollowTheFacts() {
        val card = ScreenTestData.negar.copy(prompts = emptyList(), about = null)
        assertEquals(listOf("fields", "photo2", "photo3", "photo4"), shape(profileSections(card, ScreenTestData.catalog)))
    }

    @Test
    fun emptyPartsAreLeftOut() {
        val card = ScreenTestData.olivia.copy(about = "  ", prompts = listOf(ProfilePrompt(1, "")))
        assertEquals(emptyList<String>(), shape(profileSections(card, ScreenTestData.catalog)))
    }

    @Test
    fun whatTheyLookForAloneStillMakesTheFactGrid() {
        val card = ScreenTestData.olivia.copy(intention = app.core.model.Intention.Friendship)
        val fields = profileSections(card, ScreenTestData.catalog).single() as ProfileSection.Fields
        assertEquals(app.core.model.Intention.Friendship, fields.intention)
        assertTrue(fields.lines.isEmpty())
    }

    @Test
    fun aVoiceAnswerCountsAsAnAnswerAndComesBeforeTheFacts() {
        val card = ScreenTestData.negar.copy(prompts = listOf(ProfilePrompt(3, null, audioMs = 14_200, audioUrl = "https://media.test/a/1.m4a"), ProfilePrompt(1, "A trip north")))
        assertEquals(listOf("about", "voice3", "fields", "prompt1", "photo2", "photo3", "photo4"), shape(profileSections(card, ScreenTestData.catalog)))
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
    fun eachKindOfBlockHasItsOwnContentType() {
        val card = ScreenTestData.negar.copy(prompts = listOf(ProfilePrompt(3, null, audioMs = 14_200, audioUrl = "https://media.test/a/1.m4a"), ProfilePrompt(1, "A trip north")))
        val types = profileSections(card, ScreenTestData.catalog).associate { shape(listOf(it)).single() to it.contentType }
        assertEquals("about", types["about"])
        assertEquals("voice", types["voice3"])
        assertEquals("facts", types["fields"])
        assertEquals("quote", types["prompt1"])
        assertEquals("photo", types["photo2"])
        assertEquals(5, types.values.toSet().size)
    }

    @Test
    fun aVoiceAndAWrittenAnswerAreDifferentKindsAndPhotosShareOne() {
        val voice = ProfileSection.PromptBlock(ProfilePrompt(3, null, audioMs = 14_200, audioUrl = "https://media.test/a/1.m4a"), "Q")
        val written = ProfileSection.PromptBlock(ProfilePrompt(1, "A trip north"), "Q")
        assertTrue(voice.contentType != written.contentType)
        val photos = profileSections(ScreenTestData.negar, ScreenTestData.catalog).filterIsInstance<ProfileSection.PhotoBlock>()
        assertTrue(photos.size >= 2)
        assertEquals(setOf("photo"), photos.map { it.contentType }.toSet())
    }

    @Test
    fun keysAreUnique() {
        val keys = profileSections(ScreenTestData.negar, ScreenTestData.catalog).map { it.key }
        assertEquals(keys.size, keys.toSet().size)
    }

    @Test
    fun aMultipleChoiceFieldIsChipsAfterTheFactsInTheFieldsOrder() {
        val card = ScreenTestData.negar.copy(fields = ScreenTestData.negar.fields + app.core.model.ProfileFieldValue(3, options = listOf(33, 31)))
        val sections = profileSections(card, ScreenTestData.catalog)
        assertEquals(listOf("about", "fields", "chips3", "prompt1", "photo2", "prompt2", "photo3", "photo4"), shape(sections))
        val chips = sections.filterIsInstance<ProfileSection.Chips>().single()
        assertEquals("Languages", chips.label)
        assertEquals(listOf(ChipOption(31, "Persian"), ChipOption(33, "English")), chips.options)
        // The fact grid no longer repeats it.
        assertTrue(sections.filterIsInstance<ProfileSection.Fields>().single().lines.none { it.fieldId == 3 })
        assertEquals("chips", chips.contentType)
    }

    @Test
    fun whatBothChoseIsShared() {
        val chips = ProfileSection.Chips(3, "Languages", listOf(ChipOption(31, "Persian"), ChipOption(33, "English")))
        assertEquals(setOf(33), sharedOptions(chips, mapOf(3 to setOf(33, 35), 1 to setOf(31))))
        assertEquals(emptySet<Int>(), sharedOptions(chips, mapOf(1 to setOf(31))))
        assertEquals(emptySet<Int>(), sharedOptions(chips, emptyMap()))
    }

    @Test
    fun anUnansweredOrUnknownChoiceMakesNoChips() {
        val none = ScreenTestData.negar.copy(fields = ScreenTestData.negar.fields + app.core.model.ProfileFieldValue(3, options = listOf(99)))
        assertTrue(profileSections(none, ScreenTestData.catalog).none { it is ProfileSection.Chips })
        val empty = ScreenTestData.negar.copy(fields = ScreenTestData.negar.fields + app.core.model.ProfileFieldValue(3, options = emptyList()))
        assertTrue(profileSections(empty, ScreenTestData.catalog).none { it is ProfileSection.Chips })
    }
}
