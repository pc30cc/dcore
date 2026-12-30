package app.core.feature.profile

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.geometry.Offset
import androidx.lifecycle.viewModelScope
import androidx.compose.ui.test.assertCountEquals
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.auth.defaultCountry
import app.core.i18n.AppLanguage
import app.core.i18n.Countries
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.model.OwnProfile
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.ProfilePatch
import app.core.net.ApiError
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.net.ServerApi
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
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

    @Test
    fun aLinkIsTypedLeftToRightRefusedWhenItIsNotOneAndRemovedWithRemove() {
        val config = SampleData.config("bazaar", "en", 1)
        val model = editorWith(config)
        var sheet by mutableStateOf<EditSheet?>(EditSheet.Instagram)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile -> EditSheets(sheet, model, profile, config.catalog, state.saving) { sheet = it } }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        // Not a handle: said under the field, which keeps it.
        compose.onNode(hasSetTextAction()).performTextInput("not a handle")
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("That isn't an Instagram username.").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(EditSheet.Instagram, sheet)
        // An address is reduced to its handle; the sheet closes.
        compose.onNode(hasSetTextAction()).performTextClearance()
        compose.onNode(hasSetTextAction()).performTextInput("https://www.instagram.com/Sara.K_92/?hl=en")
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals("sara.k_92", model.state.value.profile?.links?.instagram)
        // Opened again: the handle with its @, and Remove takes it away.
        sheet = EditSheet.Instagram
        compose.waitForIdle()
        val fields = compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().map { it.config.getOrNull(SemanticsProperties.EditableText)?.text }
        assertEquals(listOf("@sara.k_92"), fields)
        compose.onNodeWithText("Remove").performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals(null, model.state.value.profile?.links)
    }

    @Test
    fun theEditorListsTheLinksTheConfigurationHasOn() {
        val base = SampleData.config("bazaar", "en", 1)
        val config = base.copy(profileLinks = base.profileLinks.copy(spotify = false))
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
        compose.onNodeWithTag(EditTags.SPOTIFY).assertDoesNotExist()
        compose.onNodeWithTag(EditTags.INSTAGRAM).performScrollTo().performClick()
        assertEquals(listOf<EditSheet>(EditSheet.Instagram), opened)
    }

    @Test
    fun whatTheTeamDeclinedSaysWhyAndARenamedPersonChoosesTheirOwnName() {
        val config = SampleData.config("bazaar", "en", 1)
        val sample = SampleApi(clock = Clock.System)
        runBlocking { sample.declineTexts("contact details or links", prompt = 0, renameTo = "Member") }
        val photos = OwnPhotos(sample, PhotoUploader(sample, sample, Clock.System, Diag.Silent), LocalPhotoCache(folder.newFolder()), scope, Diag.Silent)
        val model = EditProfileModel(sample, photos, Clock.System) { config }.also { made = it }
        var sheet by mutableStateOf<EditSheet?>(null)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile ->
                    EditorBody(model, profile, config.catalog) { sheet = it }
                    EditSheets(sheet, model, profile, config.catalog, state.saving) { sheet = it }
                }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        compose.onNodeWithText("Our team changed your name: contact details or links").assertExists()
        compose.onNodeWithText("Not approved: contact details or links").performScrollTo().assertIsDisplayed()
        // The answer still in review says nothing more.
        assertEquals(1, compose.onAllNodesWithText("Not approved", substring = true).fetchSemanticsNodes().size)
        compose.onNodeWithText("Your text or job wasn’t approved: contact details or links. Edit it and we’ll check it again.").performScrollTo().assertIsDisplayed()

        compose.onNodeWithText("Choose a name").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(EditSheet.Name, sheet)
        compose.onNode(hasSetTextAction()).performTextClearance()
        compose.onNode(hasSetTextAction()).performTextInput("Sam")
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals("Sam", model.state.value.profile?.name)
        assertEquals(null, model.state.value.profile?.nameRejectReason)
        compose.waitForIdle()
        compose.onNodeWithText("Choose a name").assertDoesNotExist()
        // A changed text goes back to review without the old reason.
        compose.onNodeWithText("Your text or job wasn’t approved", substring = true).assertDoesNotExist()
    }

    /** The sample backend, refusing every job title as the server refuses an incomplete one. */
    private fun editorRefusingJobs(): EditProfileModel {
        val sample = SampleApi(clock = Clock.System)
        val api = object : ServerApi by sample {
            override suspend fun updateProfile(patch: ProfilePatch): OwnProfile {
                if (patch.jobTitle == null) return sample.updateProfile(patch)
                throw ApiError.Http(422, Problem.of(422, ProblemCodes.FIELD_INVALID, "reason" to EditProfileModel.JOB_INCOMPLETE))
            }
        }
        val photos = OwnPhotos(api, PhotoUploader(api, sample, Clock.System, Diag.Silent), LocalPhotoCache(folder.newFolder()), scope, Diag.Silent)
        val config = SampleData.config("bazaar", "en", 1)
        return EditProfileModel(api, photos, Clock.System) { config }.also { made = it }
    }

    private fun refusedJob(typed: String, save: String) {
        val model = editorRefusingJobs()
        var sheet by mutableStateOf<EditSheet?>(EditSheet.Job)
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
        compose.onNode(hasSetTextAction()).performTextClearance()
        compose.onNode(hasSetTextAction()).performTextInput(typed)
        compose.onNode(hasClickAction() and hasText(save)).performClick()
        compose.waitUntil(5_000) { !model.state.value.saving }
        compose.waitForIdle()
        // The sheet stays, with what was written in it.
        assertEquals(EditSheet.Job, sheet)
        assertTrue(compose.onAllNodes(hasSetTextAction() and hasText(typed)).fetchSemanticsNodes().isNotEmpty())
    }

    @Test
    fun anIncompleteJobTitleIsSaidUnderTheField() {
        refusedJob("Mr", save = "Save")
        compose.onNodeWithText("Write your whole job title").assertIsDisplayed()
        compose.onNodeWithText("Couldn’t save", substring = true).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "+fa")
    fun inPersianTheRefusalIsTheAppsOwnLine() {
        refusedJob("آقای", save = "ذخیره")
        compose.onNodeWithText("عنوان شغلت رو کامل بنویس").assertIsDisplayed()
    }

    @Test
    fun theWorkSheetSuggestsTitlesAndATapPutsOneInTheField() {
        val config = SampleData.config("bazaar", "en", 1)
        val model = editorWith(config)
        var sheet by mutableStateOf<EditSheet?>(EditSheet.Job)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile ->
                    EditSheets(sheet, model, profile, config.catalog, state.saving) { sheet = it }
                }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        compose.onNode(hasSetTextAction()).performTextClearance()
        // One letter suggests nothing yet.
        compose.onNode(hasSetTextAction()).performTextInput("s")
        compose.onNodeWithText("Suggestions").assertDoesNotExist()
        compose.onNode(hasSetTextAction()).performTextInput("oftw")
        compose.onNodeWithText("Suggestions").assertIsDisplayed()
        compose.onNode(hasClickAction() and hasText("Software Developer")).assertExists()
        compose.onNode(hasClickAction() and hasText("Software Engineer")).performClick()
        compose.waitForIdle()
        // In the field, and nothing longer to offer: the list goes; the person still saves.
        compose.onNode(hasSetTextAction() and hasText("Software Engineer")).assertExists()
        compose.onNodeWithText("Suggestions").assertDoesNotExist()
        assertEquals(EditSheet.Job, sheet)
        // The caret is at the end of what was put in: typing goes on after it.
        compose.onNode(hasSetTextAction()).performTextInput(" II")
        compose.onNode(hasSetTextAction() and hasText("Software Engineer II")).assertExists()
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals("Software Engineer II", model.state.value.profile?.job)
    }

    @Test
    fun aCountryFieldIsChosenFromTheListAndShownByItsName() {
        val base = SampleData.config("bazaar", "en", 1)
        val home = app.core.model.FieldDef(id = 99, key = "home_country", label = "Home country", kind = "country")
        val config = base.copy(catalog = base.catalog.copy(fields = base.catalog.fields + home))
        val model = editorWith(config)
        var sheet by mutableStateOf<EditSheet?>(null)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile ->
                    EditorBody(model, profile, config.catalog) { sheet = it }
                    EditSheets(sheet, model, profile, config.catalog, state.saving) { sheet = it }
                }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        compose.onNodeWithText("Home country").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(EditSheet.Field(99), sheet)
        // The country the phone is at home in leads the list: most people are done with one tap.
        val here = defaultCountry(ApplicationProvider.getApplicationContext(), AppLanguage.EN).iso
        compose.onAllNodes(isSelectable() and hasAnyAncestor(isDialog()))[0].assert(hasText(Countries.name(here, AppLanguage.EN)))
        // Searched by name; a code finds it too.
        compose.onNode(hasSetTextAction()).performTextInput("iran")
        compose.onNode(isSelectable() and hasText("Iran")).performClick()
        compose.onNode(isSelectable() and hasText("Iran")).assertIsSelected()
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals("IR", model.state.value.profile?.fields?.firstOrNull { it.fieldId == 99 }?.text)
        // The editor names it.
        compose.waitForIdle()
        compose.onNode(hasText("Home country") and hasText("Iran")).assertExists()
    }

    /** Where somebody is from: a province or a city, kept with the tap that chooses it, shown by its name and taken away again. */
    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun aPlaceIsKeptWithTheTapThatChoosesIt() {
        val config = SampleData.config("bazaar", "fa", 1)
        val origin = config.catalog.fields.single { it.key == "origin" }
        val model = editorWith(config)
        var sheet by mutableStateOf<EditSheet?>(null)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalIoDispatcher provides Dispatchers.Main) {
                    val state by model.state.collectAsState()
                    state.profile?.let { profile ->
                        EditorBody(model, profile, config.catalog) { sheet = it }
                        EditSheets(sheet, model, profile, config.catalog, state.saving) { sheet = it }
                    }
                }
            }
        }
        fun kept() = model.state.value.profile?.fields?.firstOrNull { it.fieldId == origin.id }
        fun open() {
            compose.waitForIdle()
            compose.onNode(hasText("اصالتاً اهل") and hasClickAction()).performScrollTo().performClick()
            compose.waitForIdle()
            assertEquals(EditSheet.Field(origin.id), sheet)
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        open()
        compose.onNode(hasSetTextAction()).performTextInput("شیراز")
        compose.waitForIdle()
        compose.onNode(isSelectable() and hasText("استان فارس")).performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals("c:115019", kept()?.text)
        compose.waitForIdle()
        compose.onNode(hasText("اصالتاً اهل") and hasText("شیراز")).assertExists()

        // A whole province, said as one.
        open()
        compose.onNode(hasSetTextAction()).performTextInput("گیلان")
        compose.waitForIdle()
        compose.onNode(hasText("استان گیلان") and hasClickAction()).performClick()
        compose.waitForIdle()
        compose.onNode(isSelectable() and hasText("شهرش رو نمی‌گم")).performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals("p:25", kept()?.text)
        compose.waitForIdle()
        compose.onNode(hasText("اصالتاً اهل") and hasText("استان گیلان")).assertExists()

        open()
        compose.onNode(hasContentDescription("برش دار")).performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals(null, kept())
    }

    @Test
    fun oneChoiceOfManyIsLookedForInAListAndAFewStayChips() {
        val base = SampleData.config("bazaar", "en", 1)
        val provinces = app.core.model.FieldDef(
            id = 98, key = "origin_province", label = "Originally from", kind = "single",
            options = listOf("آذربایجان شرقی", "آذربایجان غربی", "اردبیل", "اصفهان", "البرز", "ایلام", "بوشهر", "تهران", "فارس", "قم", "کردستان", "کرمان", "کرمانشاه")
                .mapIndexed { i, name -> app.core.model.FieldOption(980 + i, name) },
        )
        assertTrue(provinces.isSearched())
        assertTrue("one fewer are chips", !provinces.copy(options = provinces.options.drop(1)).isSearched())
        assertTrue("so are several to choose", !provinces.copy(kind = "multi").isSearched())

        val config = base.copy(catalog = base.catalog.copy(fields = base.catalog.fields + provinces))
        val model = editorWith(config)
        var sheet by mutableStateOf<EditSheet?>(EditSheet.Field(provinces.id))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile -> EditSheets(sheet, model, profile, config.catalog, state.saving) { sheet = it } }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        // However the keyboard writes it.
        compose.onNode(hasSetTextAction()).performTextInput("اذربایجان غ")
        compose.onNode(isSelectable() and hasText("تهران")).assertDoesNotExist()
        compose.onNode(isSelectable() and hasText("آذربایجان غربی")).performClick()
        compose.onNode(isSelectable() and hasText("آذربایجان غربی")).assertIsSelected()
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals(981, model.state.value.profile?.fields?.firstOrNull { it.fieldId == provinces.id }?.option)

        // Opened again the answer leads the list, and a second tap on it takes it away.
        sheet = EditSheet.Field(provinces.id)
        compose.waitForIdle()
        compose.onAllNodes(isSelectable() and hasAnyAncestor(isDialog()))[0].assert(hasText("آذربایجان غربی")).assertIsSelected().performClick()
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertTrue(model.state.value.profile?.fields.orEmpty().none { it.fieldId == provinces.id })
    }

    @Test
    fun aHeightCanBeTakenAwayAgain() {
        val config = SampleData.config("bazaar", "en", 1)
        val height = config.catalog.fields.single { it.key == "height" }
        val model = editorWith(config)
        var sheet by mutableStateOf<EditSheet?>(EditSheet.Field(height.id))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile -> EditSheets(sheet, model, profile, config.catalog, state.saving) { sheet = it } }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        assertTrue(model.state.value.profile?.fields.orEmpty().any { it.fieldId == height.id && it.number != null })
        compose.onNodeWithText("Remove").performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertTrue(model.state.value.profile?.fields.orEmpty().none { it.fieldId == height.id })
        // Not answered: there is nothing to take away.
        sheet = EditSheet.Field(height.id)
        compose.waitForIdle()
        compose.onNodeWithText("Save").assertIsDisplayed()
        compose.onNodeWithText("Remove").assertDoesNotExist()
    }

    @Test
    fun theCountriesStandByNameAfterTheAnswerThereWasAndTheHomeCountry() {
        val all = listOf(CountryRow("DE", "آلمان"), CountryRow("IT", "ایتالیا"), CountryRow("IR", "ایران"), CountryRow("TR", "ترکیه"))
        fun found(query: String, vararg first: String) = countriesFor(query, all, first.toList()).map { it.code }
        assertEquals(listOf("TR", "IR", "DE", "IT"), found("", "TR", "IR"))
        // Nothing chosen yet.
        assertEquals(listOf("IR", "DE", "IT", "TR"), found("", "", "IR"))
        // By its name here, however the keyboard writes it, by its English name or its code.
        assertEquals(listOf("IR"), found(" ايران", "", "IR"))
        assertEquals(listOf("DE"), found("المان", "", "IR"))
        assertEquals(listOf("DE"), found("germ", "", "IR"))
        assertEquals(listOf("IT"), found("IT", "", "IR"))
        // The two that nobody calls by their names on the list.
        val abroad = listOf(CountryRow("US", "ایالات متحده"), CountryRow("GB", "بریتانیا"))
        assertEquals(listOf("US"), countriesFor("امریکا", abroad, emptyList()).map { it.code })
        assertEquals(listOf("GB"), countriesFor("انگلیس", abroad, emptyList()).map { it.code })
    }

    @Test
    fun aSensitiveFieldAsksForTheConsentFirstAndWithdrawingItDeletesTheAnswer() {
        val config = SampleData.config("bazaar", "en", 1)
        val religion = config.catalog.fields.single { it.sensitive }
        val model = editorWith(config)
        var sheet by mutableStateOf<EditSheet?>(null)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val state by model.state.collectAsState()
                state.profile?.let { profile ->
                    EditorBody(model, profile, config.catalog) { sheet = it }
                    EditSheets(sheet, model, profile, config.catalog, state.saving) { sheet = it }
                }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null && model.state.value.sensitiveConsent != null }
        compose.waitForIdle()
        // Not in "About me": a group of its own, with no way to withdraw what was never given.
        compose.onAllNodes(hasText("Withdraw permission")).assertCountEquals(0)
        compose.onNodeWithText(religion.label).performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(EditSheet.SensitiveAsk(religion.id), sheet)
        compose.onNodeWithText("Share sensitive details?").assertExists()
        compose.onNodeWithText("Allow").performClick()
        compose.waitUntil(5_000) { sheet == EditSheet.Field(religion.id) }
        assertEquals(true, model.state.value.sensitiveConsent)
        compose.waitForIdle()
        compose.onNode(hasSetTextAction()).performTextInput("Buddhist")
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals("Buddhist", model.state.value.profile?.fields?.firstOrNull { it.fieldId == religion.id }?.text)

        compose.waitForIdle()
        compose.onNodeWithText("Withdraw permission").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(EditSheet.SensitiveWithdraw, sheet)
        compose.onNodeWithText("Withdraw").performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals(false, model.state.value.sensitiveConsent)
        assertEquals(null, model.state.value.profile?.fields?.firstOrNull { it.fieldId == religion.id })
    }
}
