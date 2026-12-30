package app.core.feature.profile

import app.core.model.FieldDef
import app.core.model.Intention
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.OwnPrompt
import app.core.model.PhotoStatus
import app.core.model.ProfileFieldValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** «یه قدم تا …»: the step with the most points by the server's weights, the first of equals; none when all is done. */
class NextStepTest {

    private val fields = (1..3).map { FieldDef(id = it, key = "f$it", kind = "single") }

    private fun photos(n: Int, rejected: Int = 0) =
        (1..n).map { OwnPhoto("$it", it, PhotoStatus.Approved) } + (1..rejected).map { OwnPhoto("r$it", 10 + it, PhotoStatus.Rejected) }

    private fun prompts(n: Int) = (1..n).map { OwnPrompt(promptId = it, position = it, answer = "a") }

    private fun profile(
        about: String? = "Hi",
        job: String? = "Designer",
        intention: Intention? = Intention.entries.first(),
        photos: Int = 6,
        rejected: Int = 0,
        answered: Int = 3,
    ) = OwnProfile(
        id = "aaaaaaaaaaaaa",
        name = "Arash",
        about = about,
        job = job,
        intention = intention,
        photos = photos(photos, rejected),
        prompts = emptyList(),
        fields = (1..answered).map { ProfileFieldValue(fieldId = it, option = 1) },
    )

    @Test
    fun aboutComesFirstAtFifteen() {
        assertEquals(NextStep(NextStep.Kind.About, 15), nextStep(profile(about = null, answered = 0), fields))
    }

    @Test
    fun theFieldsLeftCountTheirShare() {
        // Two of three unanswered: round(15 × 2/3) = 10, ahead of what they look for (10) on a tie.
        assertEquals(NextStep(NextStep.Kind.Fields, 10), nextStep(profile(answered = 1, intention = null), fields))
    }

    @Test
    fun rejectedPhotosDoNotCount() {
        val step = nextStep(profile(photos = 5, rejected = 1).copy(prompts = prompts(3)), fields)
        assertEquals(NextStep(NextStep.Kind.Photo, 5), step)
    }

    @Test
    fun aPromptThenTheJob() {
        assertEquals(NextStep(NextStep.Kind.Prompt, 5), nextStep(profile(job = null), fields))
    }

    @Test
    fun theFaceCheckComesAfterWhatFillsThePageAndBeforeOnePhotoMore() {
        val face = NextStep(NextStep.Kind.Face, 0)
        assertEquals(NextStep(NextStep.Kind.About, 15), nextStep(profile(about = null), fields, face = true))
        assertEquals(NextStep(NextStep.Kind.Intention, 10), nextStep(profile(intention = null), fields, face = true))
        assertEquals("before a photo, an answer and the job", face, nextStep(profile(photos = 2, job = null), fields, face = true))
        assertEquals("and on a page with nothing left to fill", face, nextStep(profile().copy(prompts = prompts(3)), fields, face = true))
    }

    @Test
    fun nothingLeftIsNoStep() {
        assertNull(nextStep(profile().copy(prompts = prompts(3)), fields))
        assertNull("no catalogue fields count as answered", nextStep(profile(answered = 0).copy(prompts = prompts(3)), emptyList()))
    }
}
