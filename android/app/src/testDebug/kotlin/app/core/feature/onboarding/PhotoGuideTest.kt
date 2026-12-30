package app.core.feature.onboarding

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.auth.AuthGate
import app.core.feature.legal.LegalAcceptance
import app.core.feature.profile.EditProfileModel
import app.core.feature.profile.EditorBody
import app.core.feature.profile.OwnPhotos
import app.core.i18n.LocalTextOverrides
import app.core.i18n.TextOverrides
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.model.DeviceInfo
import app.core.model.LegalVersions
import app.core.model.OtpStartRequest
import app.core.model.OwnPhoto
import app.core.model.PhotoStatus
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.storage.MemorySecretStore
import app.core.store.ExternalSignIn
import app.core.store.SmsCodeReceiver
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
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
 * The photo guide: on the sign-up photo step four small drawings under the
 * grid and «راهنمای عکس» in the title's line, in the profile editor one line
 * under the grid with «بیشتر»; both open a sheet of the tips. Its words come
 * through the panel's overrides like every other string.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class PhotoGuideTest {

    @get:Rule val compose = createComposeRule()
    @get:Rule val folder = TemporaryFolder()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var editor: EditProfileModel? = null

    @After fun tearDown() {
        editor?.viewModelScope?.cancel()
        scope.cancel()
    }

    private fun signUp(): OnboardingViewModel {
        val api = SampleApi(clock = Clock.System, signedIn = false)
        val legal = LegalAcceptance(MemorySecretStore(), Clock.System)
        runBlocking {
            legal.accept(LegalVersions())
            val challenge = api.startOtp(OtpStartRequest("+989127654321", "en"))
            api.verifyOtp(challenge.challengeId, SampleData.CODE, DeviceInfo("Test", "16", "1.0", "en"))
        }
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, scope, Diag.Silent)
        return OnboardingViewModel(
            api = api, gate = gate, legal = legal, clock = Clock.System, diag = Diag.Silent,
            drafts = SignUpDrafts(MemorySecretStore()),
            config = { SampleData.config("bazaar", "en", 1) },
            uploader = PhotoUploader(api, api, Clock.System, Diag.Silent),
            photoCache = LocalPhotoCache(folder.newFolder()),
            notificationsAskable = { false },
        )
    }

    private fun editProfile(): EditProfileModel {
        val sample = SampleApi(clock = Clock.System)
        val photos = OwnPhotos(sample, PhotoUploader(sample, sample, Clock.System, Diag.Silent), LocalPhotoCache(folder.newFolder()), scope, Diag.Silent)
        val config = SampleData.config("bazaar", "en", 1)
        return EditProfileModel(sample, photos, Clock.System) { config }.also { editor = it }
    }

    @Composable
    private fun PhotosStepOf(model: OnboardingViewModel) {
        val state by model.state.collectAsStateWithLifecycle()
        PhotosStep(state, model, StepChrome(position = 1, count = 10, onBack = {}))
    }

    /** The editor on the sample's own profile, under the panel's [texts]. */
    private fun showEditor(template: String = Templates.WHITE, texts: () -> TextOverrides = { TextOverrides.Empty }): EditProfileModel {
        val model = editProfile()
        val catalog = SampleData.config("bazaar", "en", 1).catalog
        compose.setContent {
            CompositionLocalProvider(LocalTextOverrides provides texts()) {
                AppTheme(template = Templates.of(template)) {
                    val state by model.state.collectAsState()
                    state.profile?.let { profile -> EditorBody(model, profile, catalog) {} }
                }
            }
        }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
        return model
    }

    private fun showSignUp(texts: () -> TextOverrides = { TextOverrides.Empty }): OnboardingViewModel {
        val model = signUp()
        compose.setContent {
            CompositionLocalProvider(LocalTextOverrides provides texts()) {
                AppTheme(template = Templates.of(Templates.WHITE)) { PhotosStepOf(model) }
            }
        }
        compose.waitForIdle()
        return model
    }

    /** The sheet with its five tips, and «OK» to close it. */
    private fun theTipsAreOpenAndClose() {
        compose.waitForIdle()
        compose.onNode(hasText("Photo tips") and hasAnyAncestor(isDialog())).assertIsDisplayed()
        for (tip in TIPS_EN) compose.onNode(hasText(tip) and hasAnyAncestor(isDialog())).performScrollTo().assertIsDisplayed()
        compose.onNode(hasText("OK") and hasAnyAncestor(isDialog())).performClick()
        compose.waitForIdle()
        compose.onNode(hasText(TIPS_EN.first())).assertDoesNotExist()
    }

    @Test
    fun theSignUpPhotoStepShowsFourDrawingsAndTheTipsBehindItsLine() {
        showSignUp()
        for (drawing in listOf("Good: A clear face", "Good: Your hobbies", "Not so good: A hidden face", "Not so good: A group shot")) {
            compose.onNodeWithContentDescription(drawing).performScrollTo().assertIsDisplayed()
        }
        // The drawings say it: the editor's line is not there as well.
        compose.onNodeWithTag(PhotoGuideTags.LINE).assertDoesNotExist()
        compose.onNodeWithText("Photo tips").assertHasClickAction().performClick()
        theTipsAreOpenAndClose()
    }

    @Test
    fun thePhotoEditorShowsTheGuideAndItsTips() {
        showEditor(Templates.NEON)
        // Under the grid, before the questions.
        val guide = compose.onNodeWithTag(PhotoGuideTags.LINE).performScrollTo().assertIsDisplayed().fetchSemanticsNode()
        val questions = compose.onNodeWithText("Questions").fetchSemanticsNode()
        val (end, start) = guide.positionInRoot.y + guide.size.height to questions.positionInRoot.y
        assertTrue("the guide is above the questions ($end vs $start)", end <= start)
        compose.onNodeWithText(GUIDE_EN).assertIsDisplayed()
        compose.onNodeWithTag(PhotoGuideTags.MORE).performClick()
        theTipsAreOpenAndClose()
    }

    @Test
    fun thePanelRewordsTheGuideAndItsTips() {
        val texts = TextOverrides(
            "en",
            mapOf("photo_guide" to "Show your face, alone", "photo_guide_more" to "Tips", "photo_guide_tip_face" to "Smile in the first one."),
        )
        showEditor { texts }
        compose.onNodeWithText("Show your face, alone").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText(GUIDE_EN).assertDoesNotExist()
        compose.onNodeWithText("Tips").performClick()
        compose.waitForIdle()
        compose.onNode(hasText("Smile in the first one.") and hasAnyAncestor(isDialog())).assertIsDisplayed()
        // A tip the panel left alone keeps the app's words.
        compose.onNode(hasText(TIPS_EN[1]) and hasAnyAncestor(isDialog())).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun thePanelRewordsSignUpsLinkAndADrawing() {
        showSignUp { TextOverrides("en", mapOf("photo_guide_title" to "Picture advice", "photo_guide_example_group" to "Friends too")) }
        compose.onNodeWithText("Picture advice").assertHasClickAction().assertIsDisplayed()
        compose.onNodeWithText("Photo tips").assertDoesNotExist()
        compose.onNodeWithContentDescription("Not so good: Friends too").performScrollTo().assertIsDisplayed()
    }

    /** What TalkBack says a tap on «More» does. */
    private fun moreSays(): String? =
        compose.onNodeWithTag(PhotoGuideTags.MORE).fetchSemanticsNode().config[SemanticsActions.OnClick].label

    @Test
    fun theMoreSaysItOpensThePhotoTips() {
        var texts by mutableStateOf(TextOverrides.Empty)
        showEditor { texts }
        compose.onNodeWithTag(PhotoGuideTags.MORE).performScrollTo()
        assertEquals("Photo tips", moreSays())
        // The sheet's title, as the panel words it.
        texts = TextOverrides("en", mapOf("photo_guide_title" to "Picture advice"))
        compose.waitForIdle()
        assertEquals("Picture advice", moreSays())
    }

    @Test
    fun onTheSignUpStepAPhotoErrorSitsBetweenTheGridAndTheDrawings() {
        val model = showSignUp()
        compose.runOnIdle { model.photos.sync(listOf(rejectedPhoto())) }
        compose.waitForIdle()
        errorThen { compose.onNodeWithContentDescription("Good: A clear face") }
    }

    @Test
    fun inTheEditorAPhotoErrorSitsBetweenTheGridAndTheGuide() {
        val model = showEditor()
        compose.runOnIdle {
            val held = model.state.value.profile!!
            model.adopt(held.copy(v = held.v + 1, photos = held.photos.mapIndexed { i, photo -> if (i == 1) photo.copy(status = PhotoStatus.Rejected, rejectReason = null) else photo }))
        }
        compose.waitForIdle()
        errorThen { compose.onNodeWithTag(PhotoGuideTags.LINE) }
    }

    /** The refused photo's line, right under the grid, then the [guide]; both measured with the page where the guide is in sight. */
    private fun errorThen(guide: () -> SemanticsNodeInteraction) {
        compose.onNodeWithText(REJECTED_EN).performScrollTo().assertIsDisplayed()
        val top = guide().performScrollTo().fetchSemanticsNode().positionInRoot.y
        val error = compose.onNodeWithText(REJECTED_EN).fetchSemanticsNode().let { it.positionInRoot.y + it.size.height }
        assertTrue("the error is above the guide ($error vs $top)", error <= top)
        compose.onAllNodesWithText(REJECTED_EN).assertCountEquals(1)
    }

    private fun rejectedPhoto() = OwnPhoto(
        "9301", 0, PhotoStatus.Rejected, w = 1080, h = 1350, blurhash = "", url = "https://media.example.com/p/9301/1/640.webp",
    )

    @Test
    @Config(qualifiers = "+fa")
    fun inPersianSignUpHasTheTipsNextToTheFewest() {
        showSignUp()
        val fewest = compose.onNodeWithText("حداقل ۲ تا.").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val tips = compose.onNodeWithText("راهنمای عکس").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        assertTrue("one line: $fewest, $tips", tips.top < fewest.bottom && tips.bottom > fewest.top)
        compose.onNodeWithContentDescription("خوبه: چهره\u200cی واضح").performScrollTo().assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "+fa")
    fun inPersianTheEditorsGuideIsTheAppsOwnLine() {
        showEditor()
        compose.onNode(hasTestTag(PhotoGuideTags.LINE)).performScrollTo()
        compose.onNodeWithText(GUIDE_FA).assertIsDisplayed()
        compose.onNodeWithText("بیشتر").assertIsDisplayed()
    }

    private companion object {
        const val REJECTED_EN = "Photo not approved. Add a clear photo of yourself."
        const val GUIDE_EN = "A clear face in your first photo, no sunglasses or filters; photos of you, not group shots"
        const val GUIDE_FA = "چهره\u200cی واضح توی عکس اول، بدون عینک آفتابی و فیلتر؛ عکس\u200cهای خودت، نه گروهی"
        val TIPS_EN = listOf(
            "In your first photo, just you: your face clear and in good light.",
            "No sunglasses, masks or filters: just as you are.",
            "Photos of you, not group shots: no one should have to guess which one is you.",
            "Recent photos that look like you today.",
            "A few of you doing what you love: they get conversations going.",
        )
    }
}
