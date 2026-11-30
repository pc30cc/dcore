package app.core.feature.profile

import app.core.model.Catalog
import app.core.model.OwnProfile
import app.core.model.OwnPrompt
import app.core.model.PromptDef
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The own profile as other people see it («پیش‌نمایش»): an answer to a
 * question the catalogue no longer offers is left out, as the server leaves
 * it off other people's cards; before any catalogue is read nothing is.
 */
class OwnPreviewTest {

    private val profile = OwnProfile(
        id = "aaaaaaaaaaaaa",
        name = "Negar",
        prompts = listOf(
            OwnPrompt(promptId = 1, position = 0, answer = "Morning walks"),
            OwnPrompt(promptId = 2, position = 1, answer = "Tea"),
        ),
    )

    @Test
    fun anAnswerToAQuestionNoLongerOfferedLeavesThePreview() {
        val catalog = Catalog(prompts = listOf(PromptDef(2, "My drink")))
        assertEquals(listOf(2), profile.asSeenByOthers(catalog).prompts.map { it.promptId })
    }

    @Test
    fun nothingIsDroppedBeforeACatalogueIsRead() {
        assertEquals(listOf(1, 2), profile.asSeenByOthers(Catalog()).prompts.map { it.promptId })
    }
}
