package app.core.feature.profile

import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.geometry.Offset
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.Clock
import app.core.common.Diag
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.model.OwnProfile
import app.core.model.ProfilePatch
import app.core.net.ApiError
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.net.ServerApi
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * A sheet of the profile editor whose save is on its way cannot be closed
 * (not from the scrim, not from the grabber), so a failure is said under
 * what was written, which stays; the answer never closes a sheet it did not
 * come from.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class EditSheetsTest {

    @get:Rule val compose = createComposeRule()
    @get:Rule val folder = TemporaryFolder()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var made: EditProfileModel

    @After fun tearDown() {
        if (::made.isInitialized) made.viewModelScope.cancel()
        scope.cancel()
    }

    /** The sample backend, with each profile save held until [answer] completes and failing offline when it does. */
    private fun editor(answer: CompletableDeferred<Unit>): EditProfileModel {
        val sample = SampleApi(clock = Clock.System)
        val api = object : ServerApi by sample {
            override suspend fun updateProfile(patch: ProfilePatch): OwnProfile {
                answer.await()
                throw ApiError.Network(java.io.IOException("offline"))
            }
        }
        val photos = OwnPhotos(api, PhotoUploader(api, sample, Clock.System, Diag.Silent), LocalPhotoCache(folder.newFolder()), scope, Diag.Silent)
        val config = SampleData.config("bazaar", "en", 1)
        return EditProfileModel(api, photos, Clock.System) { config }.also { made = it }
    }

    @Test
    fun aSheetSavingCannotBeClosedAndAFailureKeepsWhatWasWritten() {
        val answer = CompletableDeferred<Unit>()
        val model = editor(answer)
        var sheet by mutableStateOf<EditSheet?>(EditSheet.About)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile ->
                    EditSheets(sheet, model, profile, SampleData.config("bazaar", "en", 1).catalog, state.saving) { sheet = it }
                }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        val bio = "Weekends in the mountains, weekdays in a kitchen that smells of cardamom."
        compose.onNode(hasSetTextAction()).performTextClearance()
        compose.onNode(hasSetTextAction()).performTextInput(bio)
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { model.state.value.saving }
        compose.waitForIdle()

        // While it saves, the grabber offers no "close" and a tap on the scrim leaves the sheet.
        compose.onNode(hasContentDescription("Close") and SemanticsMatcher.keyIsDefined(SemanticsActions.Dismiss)).assertDoesNotExist()
        compose.onNode(isRoot() and hasAnyDescendant(hasSetTextAction())).performTouchInput { click(Offset(width / 2f, 8f)) }
        compose.waitForIdle()
        assertEquals(EditSheet.About, sheet)

        // The save fails: said under the text, which is still there.
        answer.complete(Unit)
        compose.waitUntil(5_000) { !model.state.value.saving }
        compose.waitForIdle()
        assertEquals(EditSheet.About, sheet)
        compose.onNodeWithText("You’re offline.").assertIsDisplayed()
        assertTrue(compose.onAllNodes(hasSetTextAction() and hasText(bio)).fetchSemanticsNodes().isNotEmpty())
        // Not saving any more: the sheet closes again.
        compose.onNode(hasContentDescription("Close") and SemanticsMatcher.keyIsDefined(SemanticsActions.Dismiss)).assertExists()
    }

    /** The sample backend as it is (saves go through), with [config] as the catalogue. */
    private fun editorWith(config: app.core.model.Config): EditProfileModel {
        val sample = SampleApi(clock = Clock.System)
        val photos = OwnPhotos(sample, PhotoUploader(sample, sample, Clock.System, Diag.Silent), LocalPhotoCache(folder.newFolder()), scope, Diag.Silent)
        return EditProfileModel(sample, photos, Clock.System) { config }.also { made = it }
    }

    @Test
    fun aMultipleChoiceStopsAtItsLimitAndSaysSo() {
        val base = SampleData.config("bazaar", "en", 1)
        val config = base.copy(catalog = base.catalog.copy(fields = base.catalog.fields.map { if (it.key == "languages") it.copy(maxChoices = 2) else it }))
        val model = editorWith(config)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile -> EditSheets(EditSheet.Field(3), model, profile, config.catalog, state.saving) {} }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        compose.onNodeWithText("Choose up to 2").assertIsDisplayed()
        // The sample's answer holds two languages: at the limit, the others wait, the chosen ones can be taken away.
        compose.onNodeWithText("Persian").assertIsOn().assertIsEnabled()
        compose.onNodeWithText("English").assertIsOn()
        compose.onNodeWithText("Turkish").assertIsNotEnabled()
        compose.onNodeWithText("Persian").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Turkish").assertIsEnabled().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Turkish").assertIsOn()
        compose.onNodeWithText("Arabic").assertIsNotEnabled()
    }

    /** The sample's catalogue with the first question turned off by the panel (no longer listed). */
    private fun withoutFirstQuestion(): app.core.model.Config {
        val base = SampleData.config("bazaar", "en", 1)
        return base.copy(catalog = base.catalog.copy(prompts = base.catalog.prompts.filter { it.id != 1 }))
    }

    @Test
    fun anAnswerToAQuestionNoLongerOfferedStaysInTheEditorUnderALineThatSaysSo() {
        val config = withoutFirstQuestion()
        val model = editorWith(config)
        val opened = mutableListOf<EditSheet>()
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile -> EditorBody(model, profile, config.catalog) { opened += it } }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        // The row: the answer under the line (its question's place).
        compose.onNodeWithText("This question is no longer offered").performScrollTo().performClick()
        assertEquals(listOf<EditSheet>(EditSheet.Answer(1, 0)), opened)
    }

    @Test
    fun itsSheetSaysSoKeepsTheAnswerReadOnlyAndOffersChangeAndRemove() {
        val config = withoutFirstQuestion()
        val model = editorWith(config)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile -> EditSheets(EditSheet.Answer(1, 0), model, profile, config.catalog, state.saving) {} }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        compose.onNodeWithText("This question is no longer offered").assertIsDisplayed()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithText("Change").assertIsEnabled()
        compose.onNodeWithText("Remove").assertIsEnabled()
    }
}

