package app.core.feature.profile

import app.core.model.Catalog
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.OwnPrompt
import app.core.model.PhotoStatus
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

    @Test
    fun aPhotoStillWaitingShowsThisPhonesCopyAndARefusedOneIsLeftOut() {
        val withPhotos = profile.copy(
            photos = listOf(
                OwnPhoto("p3", position = 2, status = PhotoStatus.Rejected, url = "https://cdn/p3"),
                OwnPhoto("p1", position = 0, status = PhotoStatus.Unknown),
                OwnPhoto("p2", position = 1, status = PhotoStatus.Approved, url = "https://cdn/p2"),
                OwnPhoto("p4", position = 3, status = PhotoStatus.Unknown),
            ),
        )
        val shown = withPhotos.asSeenByOthers(Catalog(), waiting = { id -> "file:///$id".takeIf { id == "p1" } }).photos
        assertEquals(listOf("file:///p1", "https://cdn/p2"), shown.map { it.url })
    }
}
