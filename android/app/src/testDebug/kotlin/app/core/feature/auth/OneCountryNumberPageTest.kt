package app.core.feature.auth

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.brand.LocalMarket
import app.core.brand.Market
import app.core.i18n.AppLanguage
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The number page of an app for one country: a number is all it asks for. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp")
class OneCountryNumberPageTest {

    @get:Rule val compose = createComposeRule()

    private var otp by mutableStateOf(OtpFlow.start(PhoneNumbers.country("IR")!!, 0))

    private fun show(market: Market) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalMarket provides market) {
                    val steps = object : OtpSteps by NoOtpSteps {
                        override fun phoneChanged(input: String) {
                            otp = OtpFlow.phoneChanged(otp, input, oneCountry = market.only != null)
                        }
                    }
                    NumberPage(otp, steps, AppLanguage.FA, title = "شماره", onBack = {})
                }
            }
        }
        compose.waitForIdle()
    }

    private fun shown(text: String) = compose.onAllNodes(hasText(text, substring = true))

    @Test
    fun noCodeAndNoCountryAreShown() {
        show(Market(listOf("IR")))
        shown("+").assertCountEquals(0)
        shown("۹۸").assertCountEquals(0)
        // What a number looks like is shown where it is written, and leaves with the first digit.
        shown("۰۹۱۲ ۳۴۵ ۶۷۸۹").assertCountEquals(1)
        compose.onNode(hasSetTextAction()).performTextInput("+989121112233")
        compose.waitForIdle()
        assertEquals("09121112233", otp.phoneInput)
        assertEquals("+989121112233", (otp.parsed as PhoneParse.Valid).e164)
    }

    @Test
    fun aNumberOfAnotherCountryIsRefusedInItsOwnWords() {
        otp = otp.copy(phoneInput = "+905321234567", sendError = SendError.NotAllowed)
        show(Market(listOf("IR")))
        compose.onNode(hasText("فقط با شماره‌ی ایران می‌شه وارد شد.")).assertIsDisplayed()
    }

    @Test
    fun anAppForMoreCountriesAsksWhich() {
        show(Market())
        shown("۹۸").assertCountEquals(1)
    }
}
