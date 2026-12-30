package app.core.feature.auth

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.i18n.AppLanguage
import app.core.model.OtpChannel
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Touch
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** How the number page answers a number that is refused. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class NumberPageTest {

    @get:Rule val compose = createComposeRule()

    private val felt = mutableListOf<HapticFeedbackType>()
    private val hand = object : HapticFeedback {
        override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
            felt += hapticFeedbackType
        }
    }

    private object NoSteps : OtpSteps {
        override fun phoneChanged(input: String) = Unit
        override fun countryChanged(country: DialCountry) = Unit
        override fun sendCode(channel: OtpChannel?) = Unit
        override fun resend(channel: OtpChannel?) = Unit
        override fun codeChanged(input: String) = Unit
        override fun codeReceived(code: String) = Unit
        override fun retryVerify() = Unit
        override fun back(): Boolean = true
    }

    private val number = OtpState(country = PhoneNumbers.country("IR")!!, phoneInput = "9123456789")
    private var otp by mutableStateOf(number)

    @Test
    fun aRefusedNumberIsFeltOnceAndNotAgainWhenThePageIsMadeAnew() {
        val again = StateRestorationTester(compose)
        again.setContent {
            AppTheme {
                CompositionLocalProvider(LocalHapticFeedback provides hand) {
                    NumberPage(otp, NoSteps, AppLanguage.EN, title = "Your number", onBack = {})
                }
            }
        }
        compose.waitForIdle()
        assertEquals(emptyList<HapticFeedbackType>(), felt)
        otp = number.copy(sendError = SendError.Invalid)
        compose.waitForIdle()
        assertEquals(listOf(Touch.Refuse.type), felt)
        // Night comes, or the font is made larger: the refusal is still there, and is not felt a second time.
        again.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        assertEquals(listOf(Touch.Refuse.type), felt)
        // Sent again and refused again: that one is.
        otp = number.copy(sending = true)
        compose.waitForIdle()
        otp = number.copy(sendError = SendError.Invalid)
        compose.waitForIdle()
        assertEquals(listOf(Touch.Refuse.type, Touch.Refuse.type), felt)
    }
}
