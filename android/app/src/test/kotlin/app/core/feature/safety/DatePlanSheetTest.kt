package app.core.feature.safety

import android.app.Application
import android.app.NotificationManager
import android.provider.Settings
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Instant

/**
 * «ایمنی قرار»: a place is all it needs before it can be shared, and the
 * friend's words are the ones shown; the reminder goes with them while its
 * switch is on; and a reminder the phone would not show is not promised
 * without saying so, with the way to the phone's settings.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class DatePlanSheetTest {

    @get:Rule val compose = createComposeRule()

    private val app: Application = ApplicationProvider.getApplicationContext()
    private val shared = mutableListOf<Pair<String, Instant?>>()

    private val place get() = compose.onNode(hasSetTextAction() and hasAnyAncestor(hasTestTag(DATE_PLACE_TAG)))
    private val share get() = compose.onNode(hasTestTag(DATE_SHARE_TAG))
    private val reminder get() = compose.onNode(hasTestTag(DATE_CHECKIN_TAG))
    private val offNote = hasText("Notifications are off on your phone") and hasClickAction()

    private fun show() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                DatePlanSheet("Sara", onShare = { text, at -> shared += text to at }, onEmergency = {}, onDismiss = {})
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun aPlaceIsAllItNeedsAndTheFriendReadsWhatIsShown() {
        show()
        share.assertIsNotEnabled()
        place.performScrollTo().performTextInput("  Café Naderi ")
        share.assertIsEnabled().performClick()
        val (text, at) = shared.single()
        assertTrue(text, text.contains("Who: Sara") && text.contains("Where: Café Naderi\nI’ll check in by "))
        assertNotNull(at)
        compose.onAllNodes(hasText(text, substring = true)).assertCountEquals(1)
    }

    @Test
    fun withoutTheReminderNoneIsPromised() {
        show()
        reminder.performScrollTo().performClick()
        place.performScrollTo().performTextInput("Café Naderi")
        share.performClick()
        val (text, at) = shared.single()
        assertTrue(text, text.endsWith("Where: Café Naderi"))
        assertNull(at)
    }

    @Test
    fun aReminderThePhoneWouldNotShowSaysSoAndLeadsToItsSettings() {
        shadowOf(app.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(false)
        show()
        compose.onNode(offNote).performScrollTo().performClick()
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, shadowOf(app).nextStartedActivity.action)
        // No reminder asked for: nothing to say about it.
        reminder.performScrollTo().performClick()
        compose.waitForIdle()
        compose.onAllNodes(offNote).assertCountEquals(0)
    }

    @Test
    fun aPhoneThatShowsItHasNothingToSay() {
        show()
        compose.onAllNodes(offNote).assertCountEquals(0)
    }
}
