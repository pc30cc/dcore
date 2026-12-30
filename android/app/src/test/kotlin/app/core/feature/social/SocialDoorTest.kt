package app.core.feature.social

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.model.Catalog
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.SocialProfile
import app.core.model.SocialProfileBody
import app.core.net.ApiError
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.io.IOException

/**
 * The way into the mode and its settings, as somebody goes through them: up
 * to three things to be up for, a line that may be refused or have been
 * taken down, no connection, and the way out again.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "en-w411dp-h891dp")
class SocialDoorTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private var left = 0

    private fun open(api: FakeSocialApi) {
        val model = SocialModel(api).also { it.load() }
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    val state by model.state.collectAsState()
                    SocialScreen(state, openMode, Catalog(), model, onBack = { left++ }, onReport = { _, _ -> }, onBlock = {})
                }
            }
        }
        compose.waitForIdle()
    }

    private fun purpose(label: String) = compose.onNode(hasText(label) and isToggleable())

    private fun choose(label: String) = purpose(label).performScrollTo().performClick()

    private fun line() = compose.onNode(hasSetTextAction() and hasAnyAncestor(hasTestTag(LINE_TAG)))

    private fun button(text: String) = compose.onNode(hasText(text) and hasClickAction())

    private val error = "Contact details can’t go here: no numbers, e-mails, links or usernames."

    private fun says(text: String) = SemanticsMatcher.expectValue(SemanticsProperties.Error, text)

    private val saysNothing = SemanticsMatcher.keyNotDefined(SemanticsProperties.Error)

    @Test
    fun upToThreeThingsAndTheFourthIsRefused() {
        val api = FakeSocialApi(SocialProfile())
        open(api)
        // Nothing chosen, nowhere to go yet.
        button("Let’s go").assertIsNotEnabled()

        listOf("Sport", "Coffee", "Walks").forEach(::choose)
        purpose("Walks").assertIsOn()
        purpose("Board games").assertIsNotEnabled()
        choose("Board games")
        purpose("Board games").assertIsOff()

        // One of them given back, there is room again.
        choose("Coffee")
        purpose("Board games").assertIsEnabled()
        choose("Board games")
        button("Let’s go").assertIsEnabled().performClick()
        compose.waitForIdle()
        assertEquals(SocialProfileBody(on = true, purposes = listOf(1, 3, 9), line = null, onMap = true), api.saved.single())
        // In: the people nearby, with their hands to wave at.
        compose.onNodeWithTag(WAVE_TAG_PREFIX + "a").assertExists()
    }

    @Test
    fun aRefusedLineSaysWhyUnderItUntilItIsWrittenAnew() {
        val api = FakeSocialApi(SocialProfile())
        api.saves = { throw ApiError.Http(422, Problem.of(422, ProblemCodes.LINE_REJECTED, "reason" to "contact", "pointer" to "/line")) }
        open(api)
        choose("Sport")
        line().performScrollTo().performTextInput("write to me at 0912")
        button("Let’s go").performClick()
        compose.waitForIdle()
        line().assert(says(error))
        // Still what was chosen and written.
        purpose("Sport").assertIsOn()

        line().performTextReplacement("Friday hikes")
        line().assert(saysNothing)
        api.saves = { SocialProfile(it.on, it.purposes, it.line, it.onMap) }
        button("Let’s go").performClick()
        compose.waitForIdle()
        assertEquals("Friday hikes", api.profile.line)
        assertEquals(true, api.profile.on)
    }

    @Test
    @Config(qualifiers = "en-w320dp-h640dp")
    fun onASmallPhoneWhatIsWrongComesOutOverTheButton() {
        val api = FakeSocialApi(SocialProfile())
        api.saves = { throw ApiError.Http(422, Problem.of(422, ProblemCodes.LINE_REJECTED, "reason" to "contact", "pointer" to "/line")) }
        open(api)
        choose("Sport")
        line().performScrollTo().performTextInput("write to me at 0912")
        // Looking at the top again as the answer comes.
        purpose("Sport").performScrollTo()
        button("Let’s go").performClick()
        compose.waitForIdle()
        val said = compose.onNodeWithText(error).assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue("$said", said.bottom <= button("Let’s go").getUnclippedBoundsInRoot().top)
    }

    @Test
    fun aLineTheTeamTookDownIsSaidWhereAnotherIsWritten() {
        open(FakeSocialApi(SocialProfile(on = true, purposes = listOf(1), lineRejectReason = "It had a phone number in it.")))
        // On the page itself first, with the way there.
        compose.onNodeWithTag(LINE_REMOVED_TAG).performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("It had a phone number in it.", substring = true).performScrollTo().assertExists()
        line().performScrollTo().performTextInput("Friday hikes")
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        compose.onNodeWithTag(LINE_REMOVED_TAG).assertDoesNotExist()
    }

    @Test
    fun withNoConnectionItSaysSoAndKeepsWhatWasWritten() {
        val api = FakeSocialApi(SocialProfile())
        api.saves = { throw ApiError.Network(IOException("offline")) }
        open(api)
        choose("Sport")
        line().performScrollTo().performTextInput("Friday hikes")
        button("Let’s go").performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("You’re offline.")).fetchSemanticsNodes().isNotEmpty() }
        purpose("Sport").assertIsOn()
        compose.onNode(hasText("Friday hikes") and hasSetTextAction()).assertExists()
        button("Let’s go").assertIsEnabled()
    }

    @Test
    fun theSettingsSaveOnlyWhatChangedAndBackLeavesThemAsTheyWere() {
        val api = FakeSocialApi()
        open(api)
        compose.onNodeWithContentDescription("Your Social settings").performClick()
        compose.waitForIdle()
        button("Save").assertDoesNotExist()
        choose("Coffee")
        button("Save").assertExists()
        // Back to how it was: nothing to save again.
        choose("Coffee")
        compose.waitForIdle()
        button("Save").assertDoesNotExist()

        choose("Coffee")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        assertEquals(emptyList<SocialProfileBody>(), api.saved)
        assertEquals(0, left)
        compose.onNodeWithTag(WAVE_TAG_PREFIX + "a").assertExists()

        compose.onNodeWithContentDescription("Your Social settings").performClick()
        compose.waitForIdle()
        choose("Coffee")
        button("Save").performClick()
        compose.waitForIdle()
        assertEquals(listOf(1, 4), api.saved.single().purposes)
        compose.onNodeWithTag(WAVE_TAG_PREFIX + "a").assertExists()
    }

    @Test
    fun turnedOffItIsTheDoorAgainWithWhatWasWrittenKept() {
        val api = FakeSocialApi(SocialProfile(on = true, purposes = listOf(1), line = "Friday hikes"))
        open(api)
        compose.onNodeWithContentDescription("Your Social settings").performClick()
        compose.waitForIdle()
        button("Turn off Social").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(SocialProfileBody(on = false, purposes = listOf(1), line = "Friday hikes", onMap = true), api.saved.single())
        compose.onNodeWithText("Good company is close by").assertExists()
        button("Turn off Social").assertDoesNotExist()
        // One tap brings it back as it was.
        button("Let’s go").assertIsEnabled().performClick()
        compose.waitForIdle()
        assertEquals(SocialProfileBody(on = true, purposes = listOf(1), line = "Friday hikes", onMap = true), api.saved.last())
        compose.onNodeWithTag(WAVE_TAG_PREFIX + "a").assertExists()
    }
}
