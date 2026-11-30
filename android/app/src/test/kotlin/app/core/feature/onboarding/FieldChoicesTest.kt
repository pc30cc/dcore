package app.core.feature.onboarding

import app.core.model.FieldDef
import app.core.model.FieldEdit
import app.core.model.FieldOption
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A choice answer against the options on offer: options the panel turned
 * off (no longer in the configuration) are never sent back and never count
 * against a limit, and an answer holding only those stays as it is.
 */
class FieldChoicesTest {

    private val languages = FieldDef(
        3, "languages", "Languages", "multi",
        options = listOf(FieldOption(31, "Persian"), FieldOption(32, "Turkish"), FieldOption(33, "English")),
        maxChoices = 2,
    )
    private val smoking = FieldDef(2, "smoking", "Smoking", "single", options = listOf(FieldOption(21, "No"), FieldOption(22, "Sometimes")))

    @Test
    fun aLimitCountsOnlyTheOptionsOnOffer() {
        assertFalse(languages.atChoiceLimit(setOf(31)))
        assertTrue(languages.atChoiceLimit(setOf(31, 33)))
        // 35 was turned off: it does not use up a choice.
        assertFalse(languages.atChoiceLimit(setOf(31, 35)))
        assertTrue(languages.withinLimit(FieldAnswer(options = setOf(31, 33, 35))))
        assertFalse("a lower limit set after the answer asks for fewer", languages.withinLimit(FieldAnswer(options = setOf(31, 32, 33))))
        assertFalse("no limit on a single choice", smoking.copy(maxChoices = 1).atChoiceLimit(setOf(21)))
        assertTrue(languages.copy(maxChoices = null).withinLimit(FieldAnswer(options = setOf(31, 32, 33))))
    }

    @Test
    fun theEditSendsOnlyOptionsOnOffer() {
        assertEquals(FieldEdit(3, options = listOf(31, 33)), languages.editFor(FieldAnswer(options = setOf(33, 35, 31))))
        assertNull("only turned-off options: the stored answer stays", languages.editFor(FieldAnswer(options = setOf(35))))
        assertEquals("nothing chosen clears it", FieldEdit(3), languages.editFor(FieldAnswer()))
        assertEquals(FieldEdit(2, option = 22), smoking.editFor(FieldAnswer(option = 22)))
        assertNull(smoking.editFor(FieldAnswer(option = 23)))
        assertEquals(FieldEdit(2), smoking.editFor(FieldAnswer()))
        val height = FieldDef(1, "height", "Height", "number", min = 120, max = 230, unit = "cm")
        assertEquals(FieldEdit(1, number = 178), height.editFor(FieldAnswer(number = 178)))
        val job = FieldDef(6, "workplace", "Workplace", "text", isPrivate = true)
        assertEquals(FieldEdit(6, text = "Studio"), job.editFor(FieldAnswer(text = "  Studio ")))
        assertEquals(FieldEdit(6), job.editFor(FieldAnswer(text = "  ")))
    }
}
