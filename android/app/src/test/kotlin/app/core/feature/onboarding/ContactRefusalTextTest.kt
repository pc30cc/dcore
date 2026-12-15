package app.core.feature.onboarding

import androidx.compose.material3.Text
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.ui.theme.AppTheme
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** A text refused for contact details (`reason: "contact"`) is told apart from other refusals, in every language. */
@RunWith(AndroidJUnit4::class)
class ContactRefusalTextTest {

    @get:Rule val compose = createComposeRule()

    @Test
    fun onlyAContactReasonOnARefusedTextCounts() {
        assertTrue(Problem.of(422, ProblemCodes.TEXT_REFUSED, "reason" to "contact").refusesContact)
        assertTrue(Problem.of(422, ProblemCodes.LINE_REJECTED, "reason" to "contact").refusesContact)
        assertFalse(Problem.of(422, ProblemCodes.TEXT_REFUSED).refusesContact)
        assertFalse(Problem.of(422, ProblemCodes.LINE_REJECTED, "reason" to "terms").refusesContact)
        assertFalse(Problem.of(403, ProblemCodes.CALLS_NOT_ALLOWED, "reason" to "contact").refusesContact)
    }

    @Test
    fun theRefusedFieldIsReadFromEitherShape() {
        assertEquals("/note", Problem.of(422, ProblemCodes.LINE_REJECTED, "pointer" to "/note").refusedPointer)
        val errors = buildJsonObject {
            put("errors", buildJsonArray { add(buildJsonObject { put("pointer", JsonPrimitive("/title")) }) })
        }
        assertEquals("/title", Problem(422, ProblemCodes.LINE_REJECTED, members = errors).refusedPointer)
        assertNull(Problem.of(422, ProblemCodes.LINE_REJECTED).refusedPointer)
    }

    @Test
    fun theStepSaysWhyInEnglish() {
        compose.setContent { AppTheme { Text(stepErrorText(StepError.ContactRefused).orEmpty()) } }
        compose.onNodeWithText("Contact details can’t go here: no numbers, e-mails, links or usernames.").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "fa")
    fun theStepSaysWhyInPersian() {
        compose.setContent { AppTheme { Text(stepErrorText(StepError.ContactRefused).orEmpty()) } }
        compose.onNodeWithText("اینجا نمی\u200Cشه شماره، ایمیل، لینک یا آیدی گذاشت.").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "tr")
    fun theStepSaysWhyInTurkish() {
        compose.setContent { AppTheme { Text(stepErrorText(StepError.ContactRefused).orEmpty()) } }
        compose.onNodeWithText("Buraya iletişim bilgisi yazılamaz: numara, e-posta, bağlantı ya da kullanıcı adı olmaz.").assertIsDisplayed()
    }
}
