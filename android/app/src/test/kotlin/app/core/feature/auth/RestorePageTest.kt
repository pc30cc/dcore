package app.core.feature.auth

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.Duration
import java.time.Instant

/**
 * An account on its way out: the days that are left (the one that has begun
 * counted whole, never less than none), the last day it can come back, the
 * button that brings it back and signing out.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class RestorePageTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private fun show(until: String?, daysLeft: Int?, error: String? = null) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                RestorePage(until, daysLeft, busy = false, error = error, onRestore = { calls += "restore" }, onSignOut = { calls += "signOut" })
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun aDayThatHasBegunCountsWhole() {
        val now = Instant.parse("2026-11-20T10:00:00Z")
        assertEquals(30, daysUntil(now + Duration.ofDays(30), now))
        assertEquals(30, daysUntil(now + Duration.ofDays(29) + Duration.ofMinutes(1), now))
        assertEquals(1, daysUntil(now + Duration.ofSeconds(1), now))
        assertEquals(0, daysUntil(now, now))
        assertEquals("the phone's clock is ahead", 0, daysUntil(now - Duration.ofHours(5), now))
    }

    @Test
    fun theDaysLeftAreReadAsOneAndBothWaysOnWork() {
        show(until = "December 10, 2026", daysLeft = 12)
        compose.onAllNodes(hasText("12", substring = true) or hasContentDescription("12", substring = true)).assertCountEquals(1)
        compose.onNodeWithText("You can bring it back until December 10, 2026.").assertIsDisplayed()
        compose.onNodeWithText("Restore my account").performClick()
        compose.onNode(hasText("Sign out")).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf("restore", "signOut"), calls)
    }

    @Test
    fun withoutADateItStillSaysItCanComeBack() {
        show(until = null, daysLeft = null, error = "You’re offline.")
        compose.onNodeWithText("You can still bring it back.").assertIsDisplayed()
        compose.onNodeWithText("You’re offline.").assertIsDisplayed()
        compose.onNodeWithText("Restore my account").assertIsDisplayed()
    }
}
