package app.core.feature.onboarding

import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.auth.ActiveChallenge
import app.core.feature.auth.CodeError
import app.core.feature.auth.CodePage
import app.core.feature.auth.LegalLine
import app.core.feature.auth.NoOtpSteps
import app.core.feature.auth.NumberPage
import app.core.feature.auth.OtpState
import app.core.feature.auth.PhoneNumbers
import app.core.feature.auth.welcome.IntroPage
import app.core.feature.auth.welcome.WelcomeScreen
import app.core.feature.auth.welcome.WelcomeSources
import app.core.i18n.AppLanguage
import app.core.model.OtpChannel
import app.core.net.Backend
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Nobody is stuck on the way in: on the smallest phone, with large text and
 * on a phone on its side every page from the welcome to «بریم» has its button
 * whole in the window, the way back in reach, and all it says can be brought
 * over the button; with the keyboard up the field that is written in and the
 * button both stay above it, without anybody scrolling.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w320dp-h640dp")
class SignUpFitsTest {

    @get:Rule(order = 0) val compose = createAndroidComposeRule<ComponentActivity>()
    @get:Rule(order = 1) val folder = TemporaryFolder()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private var stage: SignUpStage? = null
    private var view: View? = null

    @After
    fun close() {
        stage?.model?.viewModelScope?.cancel()
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    // MARK: - The steps

    @Test fun everyStepFitsASmallPhone() = everyStep(Templates.WHITE)
    @Test fun everyStepFitsASmallPhoneInTheDark() = everyStep(Templates.NEON)
    @Test @Config(fontScale = 1.5f) fun everyStepFitsASmallPhoneWithLargeText() = everyStep(Templates.WHITE)
    @Test @Config(qualifiers = "fa-w640dp-h360dp-land") fun everyStepFitsAPhoneOnItsSide() = everyStep(Templates.WHITE)

    /** Turkish has the longest words of the app's languages. */
    @Test @Config(qualifiers = "tr-w320dp-h640dp", fontScale = 1.5f) fun everyStepFitsASmallPhoneWithLargeTextInTurkish() = everyStep(Templates.WHITE)

    private fun everyStep(template: String) {
        val at = signUp()
        val state = mutableStateOf(at.at(OnboardingStep.Name, 1))
        show(template) { OnboardingSteps(state.value, at.model, emptyList(), back = {}) }
        for ((step, button) in STEPS) {
            compose.runOnUiThread { state.value = at.at(step, step.ordinal) }
            compose.waitForIdle()
            fits(step.name, compose.activity.getString(button))
        }
    }

    /** The page called [name]: [button] and the way back whole, and the last of its words over the button once it is scrolled to its end. */
    private fun fits(name: String, button: String) {
        val main = compose.onNode(hasClickAction() and hasText(button)).fetchSemanticsNode()
        assertTrue("$name: «$button» is not whole: ${main.boundsInRoot} in $window", main.isWhole(least = 48))
        val back = compose.onNode(hasContentDescription(compose.activity.getString(R.string.ui_back)) and hasClickAction()).fetchSemanticsNode()
        assertTrue("$name: back is not whole: ${back.boundsInRoot} in $window", back.isWhole(least = 48))
        val page = compose.onAllNodes(PAGE).fetchSemanticsNodes().maxByOrNull { it.size.width * it.size.height } ?: return
        compose.runOnUiThread { page.config[SemanticsActions.ScrollBy].action?.invoke(0f, FAR) }
        compose.waitForIdle()
        val end = page.said().maxOf { it.boundsInRoot.bottom }
        assertTrue("$name: its last words end at $end, under «$button» at ${main.boundsInRoot.top}", end <= main.boundsInRoot.top)
    }

    // MARK: - With the keyboard

    @Test fun theNumberStaysOverTheKeyboard() = numberOverTheKeyboard()
    @Test @Config(fontScale = 1.5f) fun theNumberStaysOverTheKeyboardWithLargeText() = numberOverTheKeyboard()

    private fun numberOverTheKeyboard() {
        val otp = OtpState(country = PhoneNumbers.country("IR")!!, phoneInput = "9123456789")
        show(Templates.WHITE) {
            NumberPage(
                otp, NoOtpSteps, AppLanguage.FA, stringResource(R.string.auth_phone_title), onBack = {},
                lead = stringResource(R.string.auth_phone_body), opening = StepOpening(stringResource(R.string.auth_phone_kicker), R.drawable.signup_phone),
            )
        }
        keyboard()
        overTheKeyboard("the number", writtenIn())
        overTheKeyboard("the button", button(R.string.auth_send_code).fetchSemanticsNode())
    }

    @Test fun theCodeStaysOverTheKeyboard() = codeOverTheKeyboard()
    @Test @Config(fontScale = 1.5f) fun theCodeStaysOverTheKeyboardWithLargeText() = codeOverTheKeyboard()

    /** The cells by themselves; what is under them (what went wrong, a new code) with a finger. */
    private fun codeOverTheKeyboard() {
        val sent = ActiveChallenge("c", "+989123456789", 6, OtpChannel.Sms, sentAtMillis = 0, expiresAtMillis = 300_000, resendAtMillis = 60_000)
        val otp = OtpState(country = PhoneNumbers.country("IR")!!, phoneInput = "9123456789", challenge = sent, codeError = CodeError.Wrong(4), lastVerified = "482710", nowMillis = 61_000)
        show(Templates.WHITE) {
            CodePage(otp, NoOtpSteps, AppLanguage.FA, success = false, opening = StepOpening(stringResource(R.string.auth_code_kicker), R.drawable.signup_code))
        }
        keyboard()
        overTheKeyboard("the code", writtenIn())
        overTheKeyboard("what went wrong", compose.onNode(hasText(compose.activity.getString(R.string.auth_code_wrong))).broughtIntoSight().fetchSemanticsNode())
        overTheKeyboard("a new code", button(R.string.auth_new_code).broughtIntoSight().fetchSemanticsNode())
    }

    @Test fun theNameStaysOverTheKeyboard() = nameOverTheKeyboard()
    @Test @Config(fontScale = 1.5f) fun theNameStaysOverTheKeyboardWithLargeText() = nameOverTheKeyboard()

    private fun nameOverTheKeyboard() {
        val at = signUp()
        show(Templates.WHITE) { OnboardingSteps(at.at(OnboardingStep.Name), at.model, emptyList(), back = {}) }
        keyboard()
        overTheKeyboard("the name", writtenIn())
        overTheKeyboard("the button", button(R.string.onboarding_continue).fetchSemanticsNode())
    }

    @Test fun anAnswerStaysOverTheKeyboard() = answerOverTheKeyboard()
    @Test @Config(fontScale = 1.5f) fun anAnswerStaysOverTheKeyboardWithLargeText() = answerOverTheKeyboard()

    private fun answerOverTheKeyboard() {
        val at = signUp()
        show(Templates.WHITE) { OnboardingSteps(at.at(OnboardingStep.Prompts, 7), at.model, emptyList(), back = {}) }
        compose.onNode(hasText("صبح زود کوه", substring = true)).performScrollTo().performClick()
        keyboard()
        overTheKeyboard("the answer", writtenIn())
        overTheKeyboard("the button", button(R.string.onboarding_continue).fetchSemanticsNode())
    }

    /** The field that has the keyboard. */
    private fun writtenIn(): SemanticsNode = compose.onNode(hasSetTextAction() and isFocused()).fetchSemanticsNode()

    private fun button(label: Int) = compose.onNode(hasClickAction() and hasText(compose.activity.getString(label)))

    private fun overTheKeyboard(what: String, node: SemanticsNode) {
        val top = window.bottom - KEYBOARD * compose.density.density
        assertTrue("$what is under the keyboard: ${node.boundsInRoot}, the keyboard from $top", node.isWhole() && node.boundsInRoot.bottom <= top + 0.5f)
    }

    // MARK: - The welcome and the end

    @Test fun theWelcomeFitsASmallPhone() = welcome()
    @Test @Config(fontScale = 1.5f) fun theWelcomeFitsASmallPhoneWithLargeText() = welcome()
    @Test @Config(qualifiers = "fa-w640dp-h360dp-land") fun theWelcomeFitsAPhoneOnItsSide() = welcome()

    private fun welcome() {
        for (intro in listOf(true, false)) {
            val pages = if (intro) IntroPage.entries else emptyList()
            show(Templates.WHITE) {
                Surface(Modifier.fillMaxSize()) {
                    WelcomeScreen(WelcomeSources(), onSignUp = {}, onSignIn = {}, enabled = true, intro = intro, pages = pages) { LegalLine() }
                }
            }
            for (label in listOf(R.string.welcome_sign_up, R.string.welcome_sign_in, R.string.welcome_adults)) {
                val words = compose.activity.getString(label)
                val node = compose.onNode(hasText(words)).broughtIntoSight().fetchSemanticsNode()
                assertTrue("intro $intro: «$words» is not whole: ${node.boundsInRoot} in $window", node.isWhole(least = if (label == R.string.welcome_adults) 0 else 48))
            }
        }
    }

    @Test fun theLastPageFitsASmallPhone() = lastPage()
    @Test @Config(fontScale = 1.5f) fun theLastPageFitsASmallPhoneWithLargeText() = lastPage()
    @Test @Config(qualifiers = "fa-w640dp-h360dp-land") fun theLastPageFitsAPhoneOnItsSide() = lastPage()
    @Test @Config(qualifiers = "fa-w640dp-h360dp-land", fontScale = 1.5f) fun theLastPageFitsAPhoneOnItsSideWithLargeText() = lastPage()

    private fun lastPage() {
        val at = signUp()
        show(Templates.WHITE) { DoneStep(at.done("اسکندر عبدالرحمانیان"), at.model, onLeave = {}) }
        val go = compose.onNode(hasClickAction() and hasText(compose.activity.getString(R.string.onboarding_done_go))).fetchSemanticsNode()
        assertTrue("«بریم» is not whole: ${go.boundsInRoot} in $window", go.isWhole(least = 48))
        val title = compose.onNode(hasText("آماده\u200cای", substring = true)).broughtIntoSight().fetchSemanticsNode()
        assertTrue("the title is not whole: ${title.boundsInRoot} in $window", title.isWhole())
        assertTrue("the title is under the button", title.boundsInRoot.bottom <= go.boundsInRoot.top)
    }

    // MARK: - Helpers

    private fun signUp(): SignUpStage = SignUpStage(folder.newFolder(), compose.activity.resources.configuration.locales[0].language).also { stage = it }

    private val page = mutableStateOf<@Composable () -> Unit>({})

    private fun show(template: String, content: @Composable () -> Unit) {
        val first = view == null
        compose.runOnUiThread { page.value = content }
        if (first) {
            System.setProperty(Backend.SAMPLE_PROPERTY, "true")
            val graph = app.graph
            compose.runOnUiThread { WindowCompat.setDecorFitsSystemWindows(compose.activity.window, false) }
            compose.setContent {
                view = LocalView.current
                CompositionLocalProvider(LocalAppGraph provides graph) {
                    AppTheme(template = Templates.of(template)) { SignUpTheme { page.value() } }
                }
            }
        }
        compose.waitForIdle()
    }

    /** The keyboard comes up, as the window reports it. */
    private fun keyboard() {
        compose.runOnUiThread {
            val insets = WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, (KEYBOARD * compose.density.density).toInt()))
                .setVisible(WindowInsetsCompat.Type.ime(), true)
                .build()
            ViewCompat.dispatchApplyWindowInsets(view!!, insets)
        }
        compose.waitForIdle()
    }

    private val window: Rect get() = compose.onAllNodes(isRoot())[0].fetchSemanticsNode().boundsInRoot

    /** All of it is in the window (nothing of it cut off by what it lies in), and it is at least [least] dp high. */
    private fun SemanticsNode.isWhole(least: Int = 0): Boolean {
        val seen = boundsInRoot
        return seen.height >= size.height - 1f && seen.height >= least * compose.density.density - 1f && seen.top >= window.top && seen.bottom <= window.bottom + 0.5f
    }

    /** Brought into sight where the page scrolls; where everything fits it does not. */
    private fun SemanticsNodeInteraction.broughtIntoSight() = also { if (compose.onAllNodes(PAGE).fetchSemanticsNodes().isNotEmpty()) it.performScrollTo() }

    /** Every node in it that says something. */
    private fun SemanticsNode.said(): List<SemanticsNode> =
        children.flatMap { it.said() } + listOfNotNull(takeIf { it.config.getOrNull(SemanticsProperties.Text) != null })

    private companion object {
        /** Further than any page is long. */
        const val FAR = 100_000f

        /** The height of a Persian keyboard with its suggestions, dp. */
        const val KEYBOARD = 270

        /** The step's own column: it scrolls down, and is not a wheel. */
        val PAGE = SemanticsMatcher("a page that scrolls") {
            it.config.getOrNull(SemanticsProperties.VerticalScrollAxisRange) != null && it.config.getOrNull(SemanticsActions.ScrollBy) != null && it.config.getOrNull(SemanticsProperties.CollectionInfo) == null
        }

        /** Each step and the button it goes on with. */
        val STEPS = listOf(
            OnboardingStep.Privacy to R.string.privacy_accept,
            OnboardingStep.Name to R.string.onboarding_continue,
            OnboardingStep.BirthDate to R.string.onboarding_continue,
            OnboardingStep.Gender to R.string.onboarding_continue,
            OnboardingStep.InterestedIn to R.string.onboarding_continue,
            OnboardingStep.Intention to R.string.onboarding_continue,
            OnboardingStep.Photos to R.string.onboarding_photos_choose,
            OnboardingStep.Prompts to R.string.onboarding_continue,
            OnboardingStep.Fields to R.string.onboarding_continue,
            OnboardingStep.Location to R.string.onboarding_location_use,
            OnboardingStep.Notifications to R.string.onboarding_notifications_allow,
            OnboardingStep.Guidelines to R.string.onboarding_rules_agree,
        )
    }
}
