package app.core.feature.card

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollToNode
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.model.OwnProfile
import app.core.model.ProfileFieldValue
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** A multiple-choice field on an open profile: chips under its label, what both chose marked and said. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ProfileChipsTest {

    @get:Rule val compose = createComposeRule()

    private val card = ScreenTestData.negar.copy(fields = ScreenTestData.negar.fields + ProfileFieldValue(3, options = listOf(33, 31)))

    private fun show(own: OwnProfile?) {
        val load: (suspend () -> OwnProfile?)? = own?.let { profile -> { profile } }
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalOwnProfile provides load) {
                    ProfileDetails(card, ScreenTestData.catalog, DetailsSource.Deck, {}, {}, {}, null, {})
                }
            }
        }
        compose.waitForIdle()
        compose.onNode(hasScrollAction()).performScrollToNode(hasText("Languages"))
    }

    @Test
    fun whatYouBothChoseIsMarkedAndSaid() {
        show(OwnProfile(id = "zzzzzzzzzzzzz", fields = listOf(ProfileFieldValue(3, options = listOf(33)))))
        compose.onNodeWithText("Languages").assertExists()
        compose.onNodeWithContentDescription("English, you both chose this").assertExists()
        // The shared chip is one node that says it all: its label is not a second stop for TalkBack. The
        // merged tree is what accessibility reads; the unmerged one keeps cleared children by design.
        compose.onAllNodesWithText("English").assertCountEquals(0)
        compose.onNodeWithText("Persian").assertExists()
        compose.onAllNodesWithContentDescription("Persian, you both chose this").assertCountEquals(0)
    }

    @Test
    fun yourOwnProfileMarksNothing() {
        show(OwnProfile(id = card.id, fields = listOf(ProfileFieldValue(3, options = listOf(33, 31)))))
        compose.onAllNodesWithContentDescription("you both chose this", substring = true).assertCountEquals(0)
    }

    @Test
    fun withoutYourProfileTheChipsStillShow() {
        show(null)
        compose.onNodeWithText("English").assertExists()
        compose.onAllNodesWithContentDescription("you both chose this", substring = true).assertCountEquals(0)
    }
}
