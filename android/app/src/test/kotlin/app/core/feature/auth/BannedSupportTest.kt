package app.core.feature.auth

import android.app.Application
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.i18n.AppLanguage
import app.core.model.Config
import app.core.model.LegalLinks
import app.core.model.OtpChannel
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.ui.theme.AppTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

/**
 * A banned number (`phone_banned`) or phone (`device_banned`) on the sign-in
 * pages: «تماس با پشتیبانی» under the refusal, the same for both, opening
 * the website's support page, else a mail to the team.
 */
@RunWith(AndroidJUnit4::class)
@org.robolectric.annotation.Config(qualifiers = "w411dp-h891dp")
class BannedSupportTest {

    @get:Rule val compose = createComposeRule()

    private val app: Application = ApplicationProvider.getApplicationContext()
    private val homeIr = PhoneNumbers.country("IR")!!
    private val page = SupportLink.Page("https://example.test/support")

    private fun banned(code: String) = ApiError.Http(403, Problem.of(403, code))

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

    private var otp by mutableStateOf(OtpState(country = PhoneNumbers.country("IR")!!))

    private fun showNumberPage(link: SupportLink?) {
        compose.setContent {
            AppTheme {
                NumberPage(otp, NoSteps, AppLanguage.EN, title = "Your number", onBack = {}, support = link)
            }
        }
    }

    @Test
    fun bothBansReadAsOneAndAskForTheTeam() {
        for (code in listOf(ProblemCodes.PHONE_BANNED, ProblemCodes.DEVICE_BANNED)) {
            assertEquals(SendError.Banned, OtpFlow.sendError(banned(code), 0))
            assertEquals(CodeError.Banned, OtpFlow.codeError(banned(code), 0))
            assertTrue(OtpState(country = homeIr, sendError = SendError.Banned).banned)
            assertTrue(OtpState(country = homeIr, codeError = CodeError.Banned).banned)
        }
        assertFalse(OtpState(country = homeIr, sendError = SendError.Invalid).banned)
        assertFalse(OtpState(country = homeIr, codeError = CodeError.Locked).banned)
    }

    @Test
    fun eachBanOnTheNumberPageOffersTheSupportPage() {
        showNumberPage(page)
        compose.onNodeWithTag(CONTACT_SUPPORT_TAG).assertDoesNotExist()
        for (code in listOf(ProblemCodes.PHONE_BANNED, ProblemCodes.DEVICE_BANNED)) {
            otp = OtpState(country = homeIr, sendError = OtpFlow.sendError(banned(code), 0))
            compose.onNodeWithText("This number or phone can’t be used.").assertIsDisplayed()
            compose.onNodeWithText("Contact support").assertIsDisplayed().performClick()
            val opened = shadowOf(app).nextStartedActivity
            assertEquals(Intent.ACTION_VIEW, opened.action)
            assertEquals("https://example.test/support", opened.dataString)
        }
        // Any other refusal: nothing to contact.
        otp = OtpState(country = homeIr, sendError = SendError.Invalid)
        compose.onNodeWithTag(CONTACT_SUPPORT_TAG).assertDoesNotExist()
    }

    @Test
    fun withoutAPageItWritesToTheTeamAndWithoutAMailAppCopiesTheAddress() {
        val mail = SupportLink.of(Config(legal = LegalLinks(supportEmail = "help@example.test")), pageUrl = "", brandEmail = "brand@example.test")
        assertEquals(SupportLink.Mail("help@example.test"), mail)
        otp = OtpState(country = homeIr, sendError = SendError.Banned)
        showNumberPage(mail)
        compose.onNodeWithText("Contact support").performClick()
        val opened = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_SENDTO, opened.action)
        assertEquals("mailto:help@example.test", opened.dataString)

        // No app answers a mail: the address is copied, and the page says so.
        shadowOf(app).checkActivities(true)
        compose.onNodeWithText("Contact support").performClick()
        compose.onNodeWithText("No e-mail app on this phone. The address is copied: help@example.test").assertIsDisplayed()
        val clip = app.getSystemService(ClipboardManager::class.java).primaryClip
        assertEquals("help@example.test", clip?.getItemAt(0)?.text?.toString())
    }

    @Test
    fun theSupportPageComesFirstThenTheConfigsAddressThenTheBrands() {
        val config = Config(legal = LegalLinks(supportEmail = "help@example.test"))
        assertEquals(
            "a page carries the address, for a phone with no browser",
            SupportLink.Page("https://example.test/support", "help@example.test"),
            SupportLink.of(config, pageUrl = " https://example.test/support ", brandEmail = "brand@example.test"),
        )
        assertEquals(SupportLink.Page("https://example.test/support", "brand@example.test"), SupportLink.of(null, pageUrl = "https://example.test/support", brandEmail = "brand@example.test"))
        // Only an https page is opened.
        assertEquals(SupportLink.Mail("help@example.test"), SupportLink.of(config, pageUrl = "http://example.test/support", brandEmail = ""))
        assertEquals(SupportLink.Mail("brand@example.test"), SupportLink.of(Config(), pageUrl = "", brandEmail = "brand@example.test"))
        assertEquals(SupportLink.Mail("brand@example.test"), SupportLink.of(null, pageUrl = "", brandEmail = "brand@example.test"))
        assertNull(SupportLink.of(null, pageUrl = "", brandEmail = " "))
    }

    @Test
    fun withNoWayToReachTheTeamNothingIsOffered() {
        otp = OtpState(country = homeIr, sendError = SendError.Banned)
        showNumberPage(null)
        compose.onNodeWithText("This number or phone can’t be used.").assertIsDisplayed()
        compose.onNodeWithTag(CONTACT_SUPPORT_TAG).assertDoesNotExist()
    }

    @Test
    fun aPageWithNoBrowserWritesToTheTeamInstead() {
        otp = OtpState(country = homeIr, sendError = SendError.Banned)
        showNumberPage(SupportLink.Page("https://example.test/support", "help@example.test"))
        // Only a mail app on this phone.
        shadowOf(app).checkActivities(true)
        val mailApp = ComponentName("mail.example.test", "mail.example.test.Compose")
        shadowOf(app.packageManager).addActivityIfNotPresent(mailApp)
        shadowOf(app.packageManager).addIntentFilterForActivity(
            mailApp,
            IntentFilter(Intent.ACTION_SENDTO).apply {
                addCategory(Intent.CATEGORY_DEFAULT)
                addDataScheme("mailto")
            },
        )
        compose.onNodeWithText("Contact support").performClick()
        val opened = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_SENDTO, opened.action)
        assertEquals("mailto:help@example.test", opened.dataString)
    }

    @Test
    fun aPageWithNoBrowserAndNoMailAppCopiesTheAddress() {
        otp = OtpState(country = homeIr, sendError = SendError.Banned)
        showNumberPage(SupportLink.Page("https://example.test/support", "help@example.test"))
        shadowOf(app).checkActivities(true)
        compose.onNodeWithText("Contact support").performClick()
        compose.onNodeWithText("No e-mail app on this phone. The address is copied: help@example.test").assertIsDisplayed()
        assertEquals("help@example.test", app.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text?.toString())
    }

    @Test
    fun aPageWithNoAddressAndNoBrowserCopiesThePage() {
        otp = OtpState(country = homeIr, sendError = SendError.Banned)
        showNumberPage(page)
        shadowOf(app).checkActivities(true)
        compose.onNodeWithText("Contact support").performClick()
        compose.onNodeWithText("No browser on this phone. The address is copied: https://example.test/support").assertIsDisplayed()
        assertEquals("https://example.test/support", app.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text?.toString())
    }
}
