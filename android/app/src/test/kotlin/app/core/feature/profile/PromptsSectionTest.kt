package app.core.feature.profile

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The editor's questions: shown while there is an answer or a question to add, hidden over an empty catalogue. */
class PromptsSectionTest {

    @Test
    fun anEmptyCatalogueWithNothingAnsweredShowsNoSection() {
        assertFalse(promptsSectionShown(shown = false, answered = 0, max = 3, left = false, voiceLeft = false))
    }

    @Test
    fun aQuestionToAddShowsTheSection() {
        assertTrue(promptsSectionShown(shown = false, answered = 0, max = 3, left = true, voiceLeft = false))
        assertTrue(promptsSectionShown(shown = false, answered = 0, max = 3, left = false, voiceLeft = true))
    }

    @Test
    fun anAnswerAlwaysShowsTheSection() {
        // A retired question's answer stays, to replace or remove, even when the catalogue offers nothing.
        assertTrue(promptsSectionShown(shown = true, answered = 1, max = 3, left = false, voiceLeft = false))
        assertTrue(promptsSectionShown(shown = true, answered = 3, max = 3, left = true, voiceLeft = true))
    }

    @Test
    fun aFullSetWithNothingShownHidesIt() {
        // Answered counts what is stored; with every slot used there is nothing to add.
        assertFalse(promptsSectionShown(shown = false, answered = 3, max = 3, left = true, voiceLeft = true))
    }
}
