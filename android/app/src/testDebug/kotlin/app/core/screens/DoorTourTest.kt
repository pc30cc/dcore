package app.core.screens

import android.os.Looper
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.feature.auth.ActiveChallenge
import app.core.feature.auth.CodeError
import app.core.feature.auth.CodePage
import app.core.feature.auth.LegalLine
import app.core.feature.auth.NoOtpSteps
import app.core.feature.auth.OtpState
import app.core.feature.auth.PhoneNumbers
import app.core.feature.auth.welcome.IntroPage
import app.core.feature.auth.welcome.WelcomeScreen
import app.core.feature.auth.welcome.WelcomeSources
import app.core.feature.onboarding.DoneStep
import app.core.feature.onboarding.LocalStepChrome
import app.core.feature.onboarding.OnboardingPage
import app.core.feature.onboarding.OnboardingStep
import app.core.feature.onboarding.OnboardingSteps
import app.core.feature.onboarding.OnboardingUiState
import app.core.feature.onboarding.SignUpGuest
import app.core.feature.onboarding.SignUpStage
import app.core.feature.onboarding.SignUpTheme
import app.core.feature.onboarding.StepOpening
import app.core.i18n.AppLanguage
import app.core.model.Controls
import app.core.model.OtpChannel
import app.core.net.Backend
import app.core.ui.components.PrimaryButton
import java.time.Duration
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The first minutes frame by frame, in Persian, for somebody to look at: the
 * welcome's cards at rest, between two pages and at their beat; a code that
 * runs in, is refused and is right; sign-up's pages turning into each other,
 * forwards and back; the last page as it comes. The static pages are
 * [ScreenTourTest]'s and [WelcomeTourTest]'s.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class DoorTourTest : PictureTour() {

    @get:Rule(order = 2) val folder = TemporaryFolder()

    override var part = ""
    private var stage: SignUpStage? = null

    @After
    fun close() {
        stage?.model?.viewModelScope?.cancel()
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    /** [content] as a page of the app over its sample backend. */
    private fun page(content: @Composable () -> Unit) {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        val graph = (app as CoreApp).graph
        show(emptyMap()) { CompositionLocalProvider(LocalAppGraph provides graph) { Surface(Modifier.fillMaxSize(), content = content) } }
    }

    /** Pictures at each of [at] milliseconds after [change], with the clock held in between. */
    private fun frames(vararg at: Int, change: () -> Unit = {}) {
        compose.mainClock.autoAdvance = false
        compose.runOnUiThread(change)
        compose.waitForIdle()
        var now = 0
        for (ms in at) {
            compose.mainClock.advanceTimeBy((ms - now).toLong())
            now = ms
            write("$ms")
        }
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
    }

    // MARK: - The welcome

    @Test @Config(qualifiers = "+fa") fun welcomeLight() = welcome()
    @Test @Config(qualifiers = "+fa-night") fun welcomeDark() = welcome()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp") fun welcomeSmallPhone() = welcome()
    @Test @Config(qualifiers = "+fa-w360dp-h640dp", fontScale = 1.5f) fun welcomeLargeText() = welcome()

    private fun welcome() {
        part = "welcome-"
        val pages = IntroPage.entries
        page { WelcomeScreen(WelcomeSources(), onSignUp = {}, onSignIn = {}, enabled = true, intro = true, pages = pages) { LegalLine() } }
        write("rest-1")
        val root = compose.onAllNodes(isRoot())[0]
        for (next in 2..pages.size) {
            compose.mainClock.autoAdvance = false
            // The next page lies to the left in Persian: the finger goes right.
            root.performTouchInput {
                down(Offset(width * 0.3f, height * 0.3f))
                repeat(12) { moveBy(Offset(width * 0.042f, 0f)) }
            }
            compose.mainClock.advanceTimeBy(32)
            write("between-${next - 1}-$next")
            root.performTouchInput {
                moveBy(Offset(width * 0.2f, 0f))
                up()
            }
            // The page is there and its pieces have come: the heart beats.
            for (ms in listOf(700, 320, 200)) {
                compose.mainClock.advanceTimeBy(ms.toLong())
                write("page-$next-$ms")
            }
            compose.mainClock.autoAdvance = true
            compose.waitForIdle()
        }
    }

    @Test @Config(qualifiers = "+fa") fun welcomeOtherOrderAndOnePage() {
        part = "welcome-order-"
        var pages by mutableStateOf(IntroPage.entries.reversed())
        page { WelcomeScreen(WelcomeSources(), onSignUp = {}, onSignIn = {}, enabled = true, intro = true, pages = pages) { LegalLine() } }
        write("reversed")
        compose.runOnUiThread { pages = listOf(IntroPage.Safe) }
        compose.waitForIdle()
        write("one")
    }

    // MARK: - The code

    /** What stands over the code page's title. */
    @Composable
    private fun opening() = StepOpening(app.getString(R.string.auth_code_kicker), R.drawable.signup_code)

    @Test @Config(qualifiers = "+fa") fun codeLight() = code()
    @Test @Config(qualifiers = "+fa-night") fun codeDark() = code()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun codeSmallPhoneLargeText() = code()

    private fun code() {
        part = "code-"
        val sent = ActiveChallenge("c", "+989123456789", 6, OtpChannel.Sms, sentAtMillis = 0, expiresAtMillis = 300_000, resendAtMillis = 60_000)
        var otp by mutableStateOf(OtpState(country = PhoneNumbers.country("IR")!!, phoneInput = "9123456789", challenge = sent, nowMillis = 4_000))
        var success by mutableStateOf(false)
        page { SignUpTheme { CodePage(otp, NoOtpSteps, AppLanguage.FA, success = success, opening = opening(), onHelp = {}) } }
        write("empty")
        frames(300) { otp = otp.copy(code = "482") }
        frames(500) { otp = otp.copy(code = "") }
        // From the text message, all at once.
        frames(48, 112, 176, 240, 400) { otp = otp.copy(code = "482710", verifying = true) }
        frames(48, 96, 160, 480) { otp = otp.copy(code = "", verifying = false, codeError = CodeError.Wrong(4), lastVerified = "482710") }
        frames(480) { otp = otp.copy(code = "482710", codeError = CodeError.Offline, lastVerified = null) }
        frames(400) { otp = otp.copy(code = "000000", codeError = null, verifying = true) }
        frames(96, 160, 224, 288, 352, 432) {
            otp = otp.copy(verifying = false)
            success = true
        }
    }

    // MARK: - The steps

    @Test @Config(qualifiers = "+fa") fun turningLight() = turning()
    @Test @Config(qualifiers = "+fa-night") fun turningDark() = turning()

    private fun turning() {
        part = "turn-"
        val at = signUp()
        val state = mutableStateOf(at.at(OnboardingStep.BirthDate, 2))
        steps(at, state)
        write("birth-date")
        frames(64, 144, 240, 360, 560) { state.value = at.at(OnboardingStep.Gender, 3) }
        frames(64, 144, 240, 360, 560) { state.value = at.at(OnboardingStep.BirthDate, 2) }
    }

    /** A question of another part of the app, in the same frame as its neighbours. */
    @Test @Config(qualifiers = "+fa") fun guestLight() = guest()
    @Test @Config(qualifiers = "+fa-night") fun guestDark() = guest()

    private fun guest() {
        part = "guest-"
        val at = signUp()
        val guest = SignUpGuest("sample", OnboardingStep.Photos) { done ->
            OnboardingPage(LocalStepChrome.current, "پرسش یک بخش دیگر", actions = { PrimaryButton(app.getString(R.string.onboarding_continue), done) }) {}
        }
        val state = mutableStateOf(at.at(OnboardingStep.Intention, 5))
        steps(at, state, listOf(guest))
        write("before")
        frames(96, 240, 560) { state.value = at.at(guest.stop, 6) }
        frames(96, 240, 560) { state.value = at.at(OnboardingStep.Photos, 7) }
    }

    // MARK: - Every step, and its photos

    @Test @Config(qualifiers = "+fa") fun stepsLight() = everyStep()
    @Test @Config(qualifiers = "+fa-night") fun stepsDark() = everyStep()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp") fun stepsSmallPhone() = everyStep()
    @Test @Config(qualifiers = "+fa-w360dp-h740dp", fontScale = 1.5f) fun stepsLargeText() = everyStep()

    private fun everyStep() {
        part = "steps-"
        val at = signUp()
        val state = mutableStateOf(at.at(OnboardingStep.Name, 1))
        steps(at, state)
        write("name")
        OnboardingStep.entries.drop(2).forEachIndexed { index, step ->
            compose.runOnUiThread { state.value = at.at(step, index + 2) }
            compose.waitForIdle()
            write(step.name.lowercase())
        }
    }

    @Test @Config(qualifiers = "+fa") fun photosLight() = photos()
    @Test @Config(qualifiers = "+fa-night") fun photosDark() = photos()
    @Test @Config(qualifiers = "+fa-w393dp-h852dp") fun photosMiddlePhone() = photos("middle-")
    @Test @Config(qualifiers = "+fa-w360dp-h800dp") fun photosNarrowPhone() = photos("narrow-")
    @Test @Config(qualifiers = "+fa-w360dp-h740dp", fontScale = 1.5f) fun photosLargeText() = photos()

    /** Three places, two of them taken, and the row that comes once the third is; then the tips. */
    private fun photos(phone: String = "") {
        part = "photos-$phone"
        val at = signUp()
        steps(at, mutableStateOf(at.at(OnboardingStep.Photos, 6)), waitFor = R.string.onboarding_photos_choose)
        write("none")
        compose.runOnUiThread { at.addPhotos() }
        waitForPhotos(at)
        compose.waitForIdle()
        write("two")
        frames(48, 112, 192, 320, 600) { at.addPhotos() }
        waitForPhotos(at, 4)
        compose.waitForIdle()
        write("four")
        compose.onNodeWithContentDescription(app.getString(R.string.photo_guide_bad, app.getString(R.string.photo_guide_example_group))).performScrollTo()
        compose.waitForIdle()
        write("four-down")
        compose.onNodeWithText(app.getString(R.string.photo_guide_title)).performScrollTo().performClick()
        compose.waitForIdle()
        write("tips")
    }

    /** One answer being written, and the list of all questions over it. */
    @Test @Config(qualifiers = "+fa") fun questionsLight() = questions()
    @Test @Config(qualifiers = "+fa-night") fun questionsDark() = questions()
    @Test @Config(qualifiers = "+fa-w360dp-h740dp", fontScale = 1.5f) fun questionsLargeText() = questions()

    private fun questions() {
        part = "questions-"
        val at = signUp()
        steps(at, mutableStateOf(at.at(OnboardingStep.Prompts, 8)))
        write("answered")
        compose.onNodeWithText("چای داغ", substring = true).performClick()
        compose.waitForIdle()
        write("writing")
        compose.onNodeWithText(app.getString(R.string.onboarding_prompts_add)).performScrollTo().performClick()
        compose.waitForIdle()
        write("list")
    }

    /** The same step where the panel lets nobody pass it: it says that one answer is asked for. */
    @Test @Config(qualifiers = "+fa") fun oneAnswerAskedLight() = oneAnswerAsked()
    @Test @Config(qualifiers = "+fa-night") fun oneAnswerAskedDark() = oneAnswerAsked()

    private fun oneAnswerAsked() {
        part = "questions-"
        val at = signUp()
        val noPassing = ControlsHere(Controls(JsonObject(mapOf("signup.answers_skip" to JsonPrimitive(false)))))
        show(emptyMap()) {
            CompositionLocalProvider(LocalControls provides noPassing) {
                SignUpTheme { OnboardingSteps(at.at(OnboardingStep.Prompts, 8).copy(prompts = emptyList()), at.model, emptyList(), back = {}) }
            }
        }
        compose.waitForIdle()
        write("one-asked")
    }

    // MARK: - The end

    @Test @Config(qualifiers = "+fa") fun endLight() = end()
    @Test @Config(qualifiers = "+fa-night") fun endDark() = end()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp") fun endSmallPhone() = end()
    @Test @Config(qualifiers = "+fa-w360dp-h640dp", fontScale = 1.5f) fun endLargeText() = end("اسکندر عبدالرحمانیان")
    @Test @Config(qualifiers = "+fa-w891dp-h411dp-land") fun endLandscape() = end(phone = "wide-")

    private fun end(name: String = "آرش", phone: String = "") {
        part = "end-$phone"
        val at = signUp()
        at.addPhotos()
        waitForPhotos(at)
        compose.mainClock.autoAdvance = false
        show(emptyMap()) { SignUpTheme { DoneStep(at.done(name), at.model, onLeave = {}) } }
        frames(160, 240, 320, 400, 480, 640, 900, 1500, 4000)
    }

    /** The sample's uploads done and their pictures decoded. */
    private fun waitForPhotos(at: SignUpStage, count: Int = 2) {
        val until = System.currentTimeMillis() + 10_000
        while (at.model.photos.state.value.uploaded.size < count && System.currentTimeMillis() < until) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))
            Thread.sleep(20)
        }
    }

    private fun signUp(): SignUpStage = SignUpStage(folder.newFolder()).also { stage = it }

    private fun steps(at: SignUpStage, state: MutableState<OnboardingUiState>, guests: List<SignUpGuest> = emptyList(), waitFor: Int = R.string.onboarding_continue) {
        show(emptyMap()) { SignUpTheme { OnboardingSteps(state.value, at.model, guests, back = {}) } }
        compose.waitUntil(5_000) { compose.onAllNodes(hasText(app.getString(waitFor))).fetchSemanticsNodes().isNotEmpty() }
    }
}
