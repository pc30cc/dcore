package app.core.feature.settings

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.onboarding.StepError
import app.core.model.OwnProfile
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The person at the top of settings: one thing to press, read as one (who,
 * checked or not, the number, the plan), that opens the profile; while the
 * account is not read there is nothing to press, and when it could not be
 * the card says why and asks again.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class PersonCardTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()
    private val profile = OwnProfile(id = "aaaaaaaaaaaaa", name = "Arash", age = 29, completeness = 60)

    private fun show(profile: OwnProfile?, unread: StepError? = null) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                PersonCard(profile, "+98 912 345 6789", "Plus", paid = true, onOpen = { calls += "open" }, unread = unread, onRetry = { calls += "retry" })
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun itIsReadAsOneAndOpensTheProfile() {
        show(profile.copy(verified = true))
        val card = hasClickAction() and hasText("Arash", substring = true) and hasText("Verified", substring = true) and hasText("+98 912 345 6789") and hasText("Plus")
        compose.onNode(card).performClick()
        assertEquals(listOf("open"), calls)
    }

    @Test
    fun aPhotoNobodyCheckedIsNotCalledChecked() {
        show(profile)
        compose.onAllNodes(hasText("Verified", substring = true)).assertCountEquals(0)
    }

    @Test
    fun beforeTheAccountIsReadThereIsNothingToPress() {
        show(null)
        compose.onAllNodes(hasClickAction()).assertCountEquals(0)
    }

    @Test
    fun anAccountThatCouldNotBeReadSaysWhyAndAsksAgain() {
        show(null, StepError.Offline)
        compose.onNode(hasClickAction() and hasText("You’re offline")).performClick()
        assertEquals(listOf("retry"), calls)
    }
}
