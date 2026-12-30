package app.core.feature.settings

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.i18n.AppLanguage
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * «حساب»: «شماره‌ی موبایل» first, with the number this phone knows (as the
 * person writes it at home, kept left to right), opening the number change;
 * without a number it is still there, to add one.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class AccountSheetTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private fun show(phone: String?, google: Boolean? = null, googleRow: Boolean = false, googleNote: String? = null) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                AccountSheet(
                    exporting = false,
                    onDismiss = {},
                    onExport = { calls += "export" },
                    onSignOutEverywhere = { calls += "out" },
                    phone = phone,
                    onPhone = { calls += "phone" },
                    google = google,
                    onGoogle = if (googleRow) { { calls += "google" } } else null,
                    googleNote = googleNote,
                )
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun theNumberRowShowsTheNumberAndOpensTheChange() {
        show("+989121234567")
        compose.onAllNodes(hasText(signInLabel("+989121234567", AppLanguage.EN))).assertCountEquals(1)
        compose.onNode(hasText("Phone number")).performSemanticsAction(SemanticsActions.OnClick)
        // The sheet slides away first, then the page opens.
        compose.waitForIdle()
        assertEquals(listOf("phone"), calls)
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun withoutANumberTheRowIsThereToAddOne() {
        show(null)
        compose.onAllNodes(hasText("شماره‌ی موبایل")).assertCountEquals(1)
        compose.onNode(hasText("شماره‌ی موبایل")).performSemanticsAction(SemanticsActions.OnClick)
        compose.onNode(hasText("یه نسخه از اطلاعاتم رو بگیر")).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf("phone", "export"), calls)
    }

    @Test
    fun withoutGoogleInThisBuildThereIsNoRow() {
        show("+989121234567")
        compose.onAllNodes(hasText("Google account")).assertCountEquals(0)
    }

    @Test
    fun theGoogleRowSaysWhetherItIsConnectedAndOpens() {
        show("+989121234567", google = true, googleRow = true)
        compose.onAllNodes(hasText("Connected")).assertCountEquals(1)
        compose.onNode(hasText("Google account")).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf("google"), calls)
    }

    @Test
    fun beforeTheReadTheGoogleRowHasNoValue() {
        show("+989121234567", google = null, googleRow = true)
        compose.onAllNodes(hasText("Google account")).assertCountEquals(1)
        compose.onAllNodes(hasText("Connected")).assertCountEquals(0)
        compose.onAllNodes(hasText("Not connected")).assertCountEquals(0)
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun inPersianTheRowSaysNotConnected() {
        show("+989121234567", google = false, googleRow = true)
        compose.onAllNodes(hasText("حساب گوگل")).assertCountEquals(1)
        compose.onAllNodes(hasText("وصل نیست")).assertCountEquals(1)
    }

    @Test
    fun theLastGoogleActionIsSaidInsideTheSheet() {
        show("+989121234567", google = true, googleRow = true, googleNote = "Add a phone number first")
        compose.onAllNodes(hasText("Add a phone number first")).assertCountEquals(1)
    }
}
