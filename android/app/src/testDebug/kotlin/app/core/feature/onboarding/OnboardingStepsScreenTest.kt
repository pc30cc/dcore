package app.core.feature.onboarding

import android.Manifest
import android.content.res.Configuration
import android.location.Location
import android.location.LocationManager
import android.os.SystemClock
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.LayoutDirection
import androidx.core.app.ActivityOptionsCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.common.Clock
import app.core.common.Diag
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.feature.auth.AuthGate
import app.core.feature.card.CardLayout
import app.core.feature.legal.LegalAcceptance
import app.core.feature.profile.EditorLayout
import app.core.i18n.AppLanguage
import app.core.i18n.Digits
import app.core.i18n.JalaliDates
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.model.Controls
import app.core.model.DeviceInfo
import app.core.model.LegalVersions
import app.core.model.OtpStartRequest
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.storage.MemorySecretStore
import app.core.store.ExternalSignIn
import app.core.store.SmsCodeReceiver
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Sign-up screens drawn and driven like a person would, on the sample
 * backend: the name step's rules and the move on; the birth date on the
 * Solar Hijri wheels, right to left, chosen only once a wheel moves, kept as
 * the wheel shows it after a drag and after the screen is made again in
 * another language; the location step with an area kept, and its button
 * given back when the step leaves while the phone looks; a no to a permission,
 * asked for once and only by the page's own button; the questions that
 * stand ready, the list of all of them and the answer that grows; the height
 * in centimetres, and nothing while it is not set.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class OnboardingStepsScreenTest {

    @get:Rule val compose = createComposeRule()
    @get:Rule val folder = TemporaryFolder()

    /** The sample backend of the last [model]. */
    private lateinit var api: SampleApi

    private fun model(locale: String = "en"): OnboardingViewModel {
        val api = SampleApi(clock = Clock.System, signedIn = false).also { this.api = it }
        val legal = LegalAcceptance(MemorySecretStore(), Clock.System)
        runBlocking {
            legal.accept(LegalVersions())
            val challenge = api.startOtp(OtpStartRequest("+989127654321", "en"))
            api.verifyOtp(challenge.challengeId, SampleData.CODE, DeviceInfo("Test", "16", "1.0", "en"))
        }
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, CoroutineScope(SupervisorJob() + Dispatchers.Main), Diag.Silent)
        return OnboardingViewModel(
            api = api, gate = gate, legal = legal, clock = Clock.System, diag = Diag.Silent,
            drafts = SignUpDrafts(MemorySecretStore()),
            config = { SampleData.config("bazaar", locale, 1) },
            uploader = PhotoUploader(api, api, Clock.System, Diag.Silent),
            photoCache = LocalPhotoCache(folder.newFolder()),
            notificationsAskable = { false },
        )
    }

    private val chrome = StepChrome(position = 1, count = 10, onBack = {})

    /** [content] in Persian, right to left, in the white template. */
    private fun persian(content: @Composable () -> Unit) {
        compose.setContent { InLanguage("fa") { content() } }
    }

    /** [content] in the language [tag] (Persian right to left), in the white template. */
    @Composable
    private fun InLanguage(tag: String, content: @Composable () -> Unit) {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val configuration = Configuration(context.resources.configuration).apply { setLocale(Locale.forLanguageTag(tag)) }
        CompositionLocalProvider(
            LocalContext provides context.createConfigurationContext(configuration),
            LocalConfiguration provides configuration,
            LocalLayoutDirection provides if (tag == "fa") LayoutDirection.Rtl else LayoutDirection.Ltr,
        ) {
            AppTheme(template = Templates.of(Templates.WHITE)) { content() }
        }
    }

    @Test
    fun theNameStepWaitsForAValidNameThenMovesOn() {
        val model = model()
        compose.setContent {
            AppTheme(template = Templates.of(Templates.NEON)) {
                val state by model.state.collectAsStateWithLifecycle()
                NameStep(state, model, chrome)
            }
        }
        compose.waitUntil(5_000) { model.state.value.step == OnboardingStep.Name }
        compose.onNodeWithText("Continue").assertIsNotEnabled()
        compose.onNode(hasSetTextAction() and hasContentDescription("What’s your name?")).performTextInput("Sara 2")
        compose.onNodeWithText("Letters only, no numbers or links.").assertExists()
        compose.onNodeWithText("Continue").assertIsNotEnabled()
        // How much room there is, against the 20 a first name may have, is said once little of it is left.
        compose.onNodeWithText("6/20").assertDoesNotExist()
        model.nameChanged("Sara Maria Elena")
        compose.onNodeWithText("16/20").assertExists()
        model.nameChanged("Sara")
        compose.onNodeWithText("Continue").assertIsEnabled().performClick()
        compose.waitUntil(5_000) { model.state.value.step == OnboardingStep.BirthDate }
        assertEquals("Sara", model.state.value.name)
    }

    @Test
    fun persianBirthDatesAreSolarHijriWheelsRightToLeft() {
        val model = model()
        persian {
            val state by model.state.collectAsStateWithLifecycle()
            BirthDateStep(state, model, chrome)
        }
        val month = wheel("ماه")
        assertEquals("فروردین", month.config[SemanticsProperties.StateDescription])
        compose.onNode(hasContentDescription("ماه") and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress))
            .performSemanticsAction(SemanticsActions.SetProgress) { it(11f) }
        compose.waitForIdle()
        assertEquals("اسفند", wheel("ماه").config[SemanticsProperties.StateDescription])
        // Day, month, year from the start: the day on the right, the year on the left.
        val day = wheel("روز").boundsInRoot
        val year = wheel("سال").boundsInRoot
        assertTrue("the day wheel is right of the year wheel: $day / $year", day.left > year.left)
    }

    @Test
    fun aBirthDateIsKeptOnlyOnceAWheelMovesThenTheAgeAndThatItStaysShow() {
        val model = model()
        persian {
            val state by model.state.collectAsStateWithLifecycle()
            BirthDateStep(state, model, chrome)
        }
        // The wheels rest on a date nobody chose: none is kept, no age, «ادامه» off.
        compose.waitForIdle()
        assertNull(model.state.value.birthDate)
        compose.onNodeWithText("ادامه").assertIsNotEnabled()
        assertTrue(compose.onAllNodes(hasText("سالته", substring = true)).fetchSemanticsNodes().isEmpty())
        // The day moved to 14: the date is the wheels' (25 years back) and the line says the age, once.
        compose.onNode(hasContentDescription("روز") and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress))
            .performSemanticsAction(SemanticsActions.SetProgress) { it(13f) }
        compose.waitForIdle()
        val born = checkNotNull(model.state.value.birthDate)
        val age = java.time.Period.between(born, model.today()).years
        assertTrue("about 25: $age", age in 24..25)
        val digits = age.toString().map { '۰' + (it - '0') }.joinToString("")
        compose.onNodeWithText("$digits سالته. بعداً عوض نمی‌شه.").assertExists()
        compose.onNodeWithText("ادامه").assertIsEnabled()
    }

    @Test
    fun theBirthDateIsAskedAboutOnceMoreBeforeItIsKept() {
        val model = model()
        persian {
            val state by model.state.collectAsStateWithLifecycle()
            BirthDateStep(state, model, chrome)
        }
        compose.waitUntil(5_000) { model.state.value.step != null }
        val before = model.state.value.step
        compose.onNode(hasContentDescription("روز") and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress))
            .performSemanticsAction(SemanticsActions.SetProgress) { it(13f) }
        compose.waitForIdle()
        val born = checkNotNull(model.state.value.birthDate)
        val age = java.time.Period.between(born, model.today()).years
        val digits = age.toString().map { '۰' + (it - '0') }.joinToString("")
        // «ادامه» asks first: the age and the date, and nothing moves on while it is open.
        compose.onNodeWithText("ادامه").performClick()
        compose.onNodeWithText("$digits سالته؟").assertExists()
        compose.onNodeWithText("متولد ${formatDate(born, AppLanguage.FA)}. بعداً عوض نمی‌شه.").assertExists()
        assertEquals(before, model.state.value.step)
        // «ویرایش» goes back to the wheels with nothing kept on the server.
        compose.onNodeWithText("ویرایش").performClick()
        compose.waitForIdle()
        assertTrue(compose.onAllNodes(hasText("سالته؟", substring = true)).fetchSemanticsNodes().isEmpty())
        assertEquals(before, model.state.value.step)
        // Asked again and confirmed: the step moves on to the gender.
        compose.onNodeWithText("ادامه").performClick()
        compose.onNodeWithText("درسته").performClick()
        compose.waitUntil(5_000) { model.state.value.step == OnboardingStep.Gender }
        assertEquals(born, model.state.value.birthDate)
    }

    @Test
    fun aWheelDraggedToAnotherYearKeepsTheYearShownInTheBand() {
        val model = model()
        persian {
            val state by model.state.collectAsStateWithLifecycle()
            BirthDateStep(state, model, chrome)
        }
        compose.waitForIdle()
        val before = wheel("سال").config[SemanticsProperties.StateDescription]
        // A finger drag and fling, not TalkBack's set-progress: the year kept is the one the wheel comes to rest on.
        compose.onNode(hasContentDescription("سال") and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress)).performTouchInput { swipeUp() }
        compose.waitForIdle()
        val shown = wheel("سال").config[SemanticsProperties.StateDescription]
        assertNotEquals("the drag moved the wheel", before, shown)
        val born = checkNotNull(model.state.value.birthDate) { "a drag chooses a date" }
        assertEquals(shown, Digits.localize(JalaliDates.toJalali(born).year.toString(), AppLanguage.FA))
    }

    @Test
    fun wheelsBroughtBackInAnotherLanguageShowTheSameDate() {
        val model = model()
        var tag by mutableStateOf("fa")
        val restore = StateRestorationTester(compose)
        restore.setContent {
            InLanguage(tag) {
                val state by model.state.collectAsStateWithLifecycle()
                BirthDateStep(state, model, chrome)
            }
        }
        compose.onNode(hasContentDescription("روز") and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress))
            .performSemanticsAction(SemanticsActions.SetProgress) { it(13f) }
        compose.waitForIdle()
        val born = checkNotNull(model.state.value.birthDate)
        // The screen is made again in English (a per-app language change): the wheels show the same day in the
        // Gregorian calendar, not the Solar Hijri year read as a Gregorian one.
        tag = "en"
        restore.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        assertEquals(born.year.toString(), wheel("Year").config[SemanticsProperties.StateDescription])
        compose.onNode(hasContentDescription("Day") and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress))
            .performSemanticsAction(SemanticsActions.SetProgress) { it((born.dayOfMonth - 1).toFloat()) }
        compose.waitForIdle()
        assertEquals(born, model.state.value.birthDate)
    }

    @Test
    fun withAnAreaKeptTheLocationStepGoesOnWithoutAskingForItAgain() {
        val model = model()
        compose.waitUntil(5_000) { model.state.value.step != null }
        model.cityPicked(SampleData.city(112931))
        compose.waitUntil(5_000) { model.state.value.location is LocationPhase.Set && !model.state.value.busy }
        val located = api.requestLog.count { it == "me.location" }
        val written = api.requestLog.count { it == "me.profile" }
        compose.setContent {
            AppTheme(template = Templates.of(Templates.NEON)) {
                val state by model.state.collectAsStateWithLifecycle()
                LocationStep(state, model, chrome)
            }
        }
        // Back on the step with the area kept: «ادامه» passes it, no new fix or city.
        compose.onNodeWithText("Use my location").assertDoesNotExist()
        compose.onNodeWithText("Continue").assertIsEnabled().performClick()
        compose.waitUntil(5_000) { api.requestLog.count { it == "me.profile" } == written + 1 && !model.state.value.busy }
        assertEquals(located, api.requestLog.count { it == "me.location" })
    }

    @Test
    fun leavingTheLocationStepWhileThePhoneLooksGivesItsButtonBack() {
        val app = ApplicationProvider.getApplicationContext<android.app.Application>()
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_COARSE_LOCATION)
        val location = shadowOf(app.getSystemService(LocationManager::class.java))
        location.setProviderEnabled(LocationManager.GPS_PROVIDER, true)
        val model = model()
        compose.waitUntil(5_000) { model.state.value.step != null }
        var shown by mutableStateOf(true)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.NEON)) {
                val state by model.state.collectAsStateWithLifecycle()
                if (shown) LocationStep(state, model, chrome)
            }
        }
        compose.onNodeWithText("Use my location").performClick()
        compose.waitForIdle()
        assertEquals(LocationPhase.Locating, model.state.value.location)
        assertEquals(1, location.getLocationRequests(LocationManager.GPS_PROVIDER).size)
        compose.onNodeWithText("Use my location").assertIsNotEnabled()
        // Back to the step before while the phone looks: the step leaves the screen, its request is withdrawn.
        shown = false
        compose.waitForIdle()
        assertTrue(location.getLocationRequests(LocationManager.GPS_PROVIDER).isEmpty())
        assertEquals(LocationPhase.Idle, model.state.value.location)
        // On to it again: the button works, and the fix it finds is kept.
        shown = true
        compose.waitForIdle()
        compose.onNodeWithText("Use my location").assertIsEnabled().performClick()
        compose.waitForIdle()
        location.simulateLocation(
            LocationManager.GPS_PROVIDER,
            Location(LocationManager.GPS_PROVIDER).apply {
                latitude = 35.712
                longitude = 51.398
                accuracy = 2_000f
                time = System.currentTimeMillis()
                elapsedRealtimeNanos = SystemClock.elapsedRealtimeNanos()
            },
        )
        // The answer comes on the main thread's executor.
        compose.waitForIdle()
        compose.waitUntil(5_000) { model.state.value.location is LocationPhase.Set }
        assertTrue(api.requestLog.contains("me.location"))
    }

    /** A phone that says no to every permission; what it was [asked] for, in order. */
    private class NoPhone : ActivityResultRegistryOwner {
        val asked = mutableListOf<Any?>()
        override val activityResultRegistry = object : ActivityResultRegistry() {
            override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
                asked += input
                dispatchResult(requestCode, false)
            }
        }
    }

    @Test
    fun aNoToTheLocationIsNotAskedTwiceAndACityGoesOn() {
        val model = model()
        compose.waitUntil(5_000) { model.state.value.step != null }
        val phone = NoPhone()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides phone) {
                AppTheme(template = Templates.of(Templates.WHITE)) {
                    val state by model.state.collectAsStateWithLifecycle()
                    LocationStep(state, model, chrome)
                }
            }
        }
        // Nothing is asked before the page has said why and the person has said yes to it.
        compose.waitForIdle()
        assertEquals(emptyList<Any?>(), phone.asked)
        compose.onNodeWithText("Use my location").performClick()
        compose.waitForIdle()
        assertEquals(listOf<Any?>(Manifest.permission.ACCESS_COARSE_LOCATION), phone.asked)
        // The cities stand ready instead of a second question.
        compose.onNode(hasSetTextAction() and hasAnyAncestor(isDialog())).performTextInput("Teh")
        val tehran = hasText("Tehran", substring = true) and hasAnyAncestor(isDialog()) and hasClickAction()
        compose.waitUntil(5_000) { compose.onAllNodes(tehran).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodes(tehran)[0].performClick()
        compose.waitUntil(5_000) { model.state.value.location is LocationPhase.Set && !model.state.value.busy }
        assertEquals(1, phone.asked.size)
    }

    @Test @Config(sdk = [35])
    fun aNoToNotificationsGoesOnAllTheSame() {
        val model = model()
        compose.waitUntil(5_000) { model.state.value.step != null }
        val before = model.state.value.step
        val phone = NoPhone()
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides phone) {
                AppTheme(template = Templates.of(Templates.WHITE)) {
                    val state by model.state.collectAsStateWithLifecycle()
                    NotificationsStep(state, model, chrome)
                }
            }
        }
        compose.waitForIdle()
        assertEquals("the page speaks first", emptyList<Any?>(), phone.asked)
        compose.onNodeWithText(ApplicationProvider.getApplicationContext<android.content.Context>().getString(R.string.onboarding_notifications_allow)).performClick()
        compose.waitUntil(5_000) { model.state.value.step != before && !model.state.value.busy }
        assertEquals(listOf<Any?>(Manifest.permission.POST_NOTIFICATIONS), phone.asked)
        assertNull(model.state.value.error)
    }

    @Test @Config(qualifiers = "w360dp-h640dp", fontScale = 1.5f)
    fun theDoneTitleIsWholeOnASmallPhoneWithLargeTextInEnglish() = doneTitleIsWhole("en", "Alexandria-Margarita")

    @Test @Config(qualifiers = "w360dp-h640dp", fontScale = 1.5f)
    fun theDoneTitleIsWholeOnASmallPhoneWithLargeTextInTurkish() = doneTitleIsWhole("tr", "Alexandria-Margarita")

    @Test @Config(qualifiers = "w360dp-h640dp", fontScale = 1.5f)
    fun theDoneTitleIsWholeOnASmallPhoneWithLargeTextInPersian() = doneTitleIsWhole("fa", "اسکندر عبدالرحمانیان")

    /** The done screen with a 20-letter [name]: the title keeps every line (the card gives way, then the page scrolls). */
    private fun doneTitleIsWhole(tag: String, name: String) {
        val model = model()
        compose.waitUntil(5_000) { model.state.value.step != null }
        val done = model.state.value.copy(name = name, done = app.core.model.AuthUser("u", app.core.model.AccountStatus.Active, 0))
        compose.setContent { InLanguage(tag) { DoneStep(done, model, onLeave = {}) } }
        compose.waitForIdle()
        val title = compose.onNode(hasText(name, substring = true) and SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
        val layout = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        title.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layout) }
        assertTrue("the title is cut off ($tag)", layout.isNotEmpty() && !layout.first().hasVisualOverflow)
        // The page scrolls only where the card at its least still leaves too little room.
        if (compose.onAllNodes(hasScrollAction()).fetchSemanticsNodes().isNotEmpty()) title.performScrollTo()
        val whole = title.assertIsDisplayed().fetchSemanticsNode()
        assertEquals("a part of the title is out of sight ($tag)", whole.size.height.toFloat(), whole.boundsInRoot.height, 1f)
    }

    @Test
    fun aQuestionThatStandsReadyOpensForWritingAndTheOthersLeave() {
        val model = answers()
        // The first three written ones of the catalogue, each with its example; the voice's own is not among them.
        compose.onNodeWithText(TRIP).assertExists()
        compose.onNodeWithText(DAY).assertExists()
        compose.onNodeWithText(BREAKFAST).assertExists()
        compose.onNodeWithText("مثلاً: سه روز توی ماسوله", substring = true).assertExists()
        compose.onNodeWithText("ادامه").assertIsNotEnabled()
        compose.onNodeWithText(DAY).performClick()
        compose.waitForIdle()
        compose.onNodeWithText(TRIP).assertDoesNotExist()
        answer().assertIsFocused().performTextInput("صبح زود کوه")
        assertEquals(listOf(PromptAnswer(2, "صبح زود کوه")), model.state.value.prompts)
        compose.onNodeWithText("ادامه").assertIsEnabled()
        // Taken away again, the first three are back.
        compose.onNodeWithText("حذف").performClick()
        compose.waitForIdle()
        assertTrue(model.state.value.prompts.isEmpty())
        compose.onNodeWithText(TRIP).assertExists()
        assertTrue(compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun aTapOnAnAnswerGoesOnWritingAfterIt() {
        val model = answers()
        model.promptAdded(1)
        model.promptAnswered(1, "ماسوله")
        compose.waitForIdle()
        compose.onNodeWithText("ماسوله").performClick()
        compose.waitForIdle()
        answer().assertIsFocused().performTextInput(" با رفیقام")
        assertEquals("ماسوله با رفیقام", model.state.value.prompts.single().answer)
    }

    /** The end gives way to what is written before it; the cursor goes on from there. */
    @Test
    fun aFullAnswerIsStillWrittenWhereTheCursorStands() {
        val model = answers()
        val rest = "ا".repeat(OnboardingViewModel.PROMPT_MAX)
        model.promptAdded(1)
        model.promptAnswered(1, "کوه$rest")
        compose.waitForIdle()
        compose.onNodeWithText("کوه", substring = true).performClick()
        compose.waitForIdle()
        answer().performTextInputSelection(TextRange(3))
        answer().performTextInput("س")
        answer().performTextInput("ت")
        assertEquals("کوهست$rest".take(OnboardingViewModel.PROMPT_MAX), model.state.value.prompts.single().answer)
    }

    // The list is a window of its own: it speaks the phone's language.
    @Test @Config(qualifiers = "+fa")
    fun oneTapInTheListTakesAQuestionAndTheListLeaves() {
        val model = answers()
        model.promptAdded(1)
        model.promptAnswered(1, "ماسوله")
        compose.waitForIdle()
        compose.onNodeWithText("یه سؤال دیگه").performScrollTo().performClick()
        compose.waitForIdle()
        val inList = hasAnyAncestor(isDialog())
        // The one with an answer stands last and only says so; the others say how it could be answered.
        compose.onNode(hasText(TRIP) and hasText("جواب دادی") and inList).performScrollTo().assertHasNoClickAction()
        compose.onNode(hasText(OPINION) and hasText("مثلاً: چای از قهوه", substring = true) and inList).performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(isDialog()).fetchSemanticsNodes().isEmpty() }
        compose.waitForIdle()
        assertEquals(listOf(1, 5), model.state.value.prompts.map { it.promptId })
        answer().assertIsFocused()
        // Another question in its place: the one that is there has the accent, the taken one's place goes to the new one.
        compose.onNodeWithText("عوض کن").performClick()
        compose.waitForIdle()
        compose.onNode(hasText(BREAKFAST) and inList).performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(isDialog()).fetchSemanticsNodes().isEmpty() }
        assertEquals(listOf(1, 4), model.state.value.prompts.map { it.promptId })
    }

    // With type as wide as it is on a phone, so that lines break.
    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun anAnswerGrowsWithWhatIsWrittenAndItsRoomIsSaidOnlyNearTheEnd() {
        val model = answers()
        compose.onNodeWithText(TRIP).performClick()
        compose.waitForIdle()
        val empty = answer().fetchSemanticsNode().size.height
        model.promptAnswered(1, "یه هفته کوه‌پیمایی ".repeat(5))
        compose.waitForIdle()
        assertTrue("it is higher with more lines", answer().fetchSemanticsNode().size.height > empty)
        assertTrue(compose.onAllNodes(hasText("/ ۱۵۰", substring = true)).fetchSemanticsNodes().isEmpty())
        model.promptAnswered(1, "ک".repeat(130))
        compose.waitForIdle()
        compose.onNodeWithText("۱۳۰ / ۱۵۰").assertExists()
        // Past the limit nothing more goes in.
        model.promptAnswered(1, "ک".repeat(160))
        assertEquals(150, model.state.value.prompts.single().answer.length)
    }

    /** On an answer of one line too, nothing of the quote mark is under the pencil. */
    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun theQuoteMarkStandsClearOfThePencilOnAShortAnswer() {
        val model = answers()
        model.promptAdded(1)
        model.promptAnswered(1, "ماسوله")
        compose.waitForIdle()
        val card = compose.onNodeWithText("ماسوله").captureToImage().toPixelMap()
        val (pad, disc) = with(compose.density) { CardLayout.pad.roundToPx() to EditorLayout.mark.roundToPx() }
        for (y in pad + disc + 1..pad + disc + 4) {
            val ground = card[pad / 2, y]
            for (x in pad until pad + disc) assertEquals("at $x, $y", ground.green, card[x, y].green, 0.02f)
        }
    }

    @Test
    fun thePanelSaysHowManyQuestionsStandReady() {
        answers(said = Controls(JsonObject(mapOf("signup.answers_ready" to JsonPrimitive(1)))))
        compose.onNodeWithText(TRIP).assertExists()
        compose.onNodeWithText(DAY).assertDoesNotExist()
        // The rest of them are one tap away.
        compose.onNodeWithText("یه سؤال دیگه").assertExists()
    }

    @Test
    fun withNoPassingOverTheStepWaitsForOneAnswer() {
        val model = answers(said = noPassing)
        compose.onNodeWithText("رد شو").assertDoesNotExist()
        // The way on is closed until there is one, and the page says so.
        compose.onNodeWithText("ادامه").assertIsNotEnabled()
        compose.onNodeWithText("حداقل یکی، حداکثر ۳ تا.").assertIsDisplayed()
        compose.onNodeWithText(TRIP).performClick()
        compose.waitForIdle()
        answer().performTextInput("ماسوله")
        compose.onNodeWithText("ادامه").assertIsEnabled()
        assertEquals("ماسوله", model.state.value.prompts.single().answer)
    }

    @Test
    fun nobodyIsHeldAtAStepWithoutAQuestion() {
        val model = answers(said = noPassing) { it.copy(config = it.config?.run { copy(catalog = catalog.copy(prompts = emptyList())) }) }
        val before = model.state.value.step
        compose.onNodeWithText("یه سؤال دیگه").assertDoesNotExist()
        compose.onNodeWithText("رد شو").assertIsDisplayed().performClick()
        compose.waitUntil(5_000) { model.state.value.step != before }
    }

    @Test
    fun passingTakenBackWhileTheStepIsInFrontLeavesAWayOn() {
        var said by mutableStateOf(Controls.Own)
        val model = model(locale = "fa")
        persian {
            val state by model.state.collectAsStateWithLifecycle()
            CompositionLocalProvider(LocalControls provides ControlsHere(said)) { PromptsStep(state, model, chrome) }
        }
        compose.waitUntil(5_000) { model.state.value.config != null }
        compose.onNodeWithText("رد شو").assertIsDisplayed()
        compose.onNodeWithText("تا ۳ تا.").assertIsDisplayed()
        said = noPassing
        compose.waitForIdle()
        compose.onNodeWithText("رد شو").assertDoesNotExist()
        compose.onNodeWithText("حداقل یکی، حداکثر ۳ تا.").assertIsDisplayed()
        compose.onNodeWithText(TRIP).performClick()
        compose.waitForIdle()
        answer().performTextInput("ماسوله")
        compose.onNodeWithText("ادامه").assertIsEnabled()
        // Given back while somebody writes: the words stay, and so does the way on.
        said = Controls.Own
        compose.waitForIdle()
        compose.onNodeWithText("رد شو").assertIsDisplayed()
        assertEquals("ماسوله", model.state.value.prompts.single().answer)
        compose.onNodeWithText("ادامه").assertIsEnabled()
    }

    private val noPassing = Controls(JsonObject(mapOf("signup.answers_skip" to JsonPrimitive(false))))

    /** The answers' step in Persian, on its model, as the panel has it ([said]) and with its state [seen] so. */
    private fun answers(said: Controls = Controls.Own, seen: (OnboardingUiState) -> OnboardingUiState = { it }): OnboardingViewModel {
        val model = model(locale = "fa")
        persian {
            val state by model.state.collectAsStateWithLifecycle()
            CompositionLocalProvider(LocalControls provides ControlsHere(said)) { PromptsStep(seen(state), model, chrome) }
        }
        compose.waitUntil(5_000) { model.state.value.config != null }
        compose.waitForIdle()
        return model
    }

    private fun answer() = compose.onNode(hasSetTextAction() and hasContentDescription("جوابت"))

    @Test
    fun theHeightReadsInCentimetresAndShowsNothingWhileNotSet() {
        val model = model(locale = "fa")
        persian {
            val state by model.state.collectAsStateWithLifecycle()
            FieldsStep(state, model, chrome)
        }
        compose.waitUntil(5_000) { model.state.value.config != null }
        compose.waitForIdle()
        // Not set: no value beside «قد», not «cm», not «انتخاب نشده».
        assertTrue(compose.onAllNodes(hasText("سانتی‌متر", substring = true)).fetchSemanticsNodes().isEmpty())
        assertTrue(compose.onAllNodes(hasText("cm", substring = true)).fetchSemanticsNodes().isEmpty())
        model.fieldChanged(1, FieldAnswer(number = 178))
        compose.waitForIdle()
        compose.onNodeWithText("۱۷۸ سانتی‌متر").assertExists()
    }

    @Test
    fun aHeightMovedByMistakeCanBeClearedAlone() {
        val model = model(locale = "fa")
        persian {
            val state by model.state.collectAsStateWithLifecycle()
            FieldsStep(state, model, chrome)
        }
        compose.waitUntil(5_000) { model.state.value.config != null }
        compose.waitForIdle()
        // Nothing set: nothing to clear.
        assertTrue(compose.onAllNodes(hasContentDescription("پاک کردن قد")).fetchSemanticsNodes().isEmpty())
        model.fieldChanged(1, FieldAnswer(number = 178))
        model.fieldChanged(2, FieldAnswer(option = 21))
        compose.waitForIdle()
        compose.onNode(hasContentDescription("پاک کردن قد")).performClick()
        compose.waitForIdle()
        assertNull(model.state.value.fields[1]?.number)
        // The other answers on the step stay.
        assertEquals(21, model.state.value.fields[2]?.option)
        assertTrue(compose.onAllNodes(hasText("۱۷۸ سانتی‌متر")).fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun aMultipleChoiceSaysItsLimitInPersianAndStopsThere() {
        val model = model(locale = "fa")
        persian {
            val state by model.state.collectAsStateWithLifecycle()
            FieldsStep(state, model, chrome)
        }
        compose.waitUntil(5_000) { model.state.value.config != null }
        compose.waitForIdle()
        compose.onNodeWithText("حداکثر ۳ تا انتخاب کن").performScrollTo().assertIsDisplayed()
        model.fieldChanged(3, FieldAnswer(options = setOf(31, 33, 32)))
        compose.waitForIdle()
        // At three: the other languages wait, a chosen one can still be taken away.
        compose.onNodeWithText("عربی").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithText("فارسی").assertIsEnabled()
        compose.onNodeWithText("فارسی").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("عربی").assertIsEnabled()
        assertEquals(setOf(33, 32), model.state.value.fields[3]?.options)
    }

    private companion object {
        const val TRIP = "بهترین سفری که رفتم…"
        const val DAY = "یه روز عالی یعنی…"
        const val BREAKFAST = "بهترین صبحونه…"
        const val OPINION = "نظر غیرمحبوب من…"
    }

    private fun wheel(label: String) =
        compose.onNode(hasContentDescription(label) and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress)).fetchSemanticsNode()
}
