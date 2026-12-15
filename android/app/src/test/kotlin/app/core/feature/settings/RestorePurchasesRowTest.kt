package app.core.feature.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.feature.paywall.RestoreNotice
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * Settings' «بازیابی خریدها»: a row that runs the restore, waits while one
 * is on its way, then says the paywall's answer under it, in a line of its
 * own that TalkBack reads out.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class RestorePurchasesRowTest {

    @get:Rule val compose = createComposeRule()

    private var restoring by mutableStateOf(false)
    private var notice by mutableStateOf<RestoreNotice?>(null)
    private var taps = 0

    private val storeName: String
        get() = ApplicationProvider.getApplicationContext<android.content.Context>().getString(R.string.store_name)

    private fun show() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                RestorePurchasesRow(restoring, notice, onRestore = { taps++ })
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun aTapRunsTheRestoreAndTheRowWaitsWhileItAsks() {
        show()
        val row = compose.onNode(hasText("Restore purchases") and hasClickAction())
        row.assertIsDisplayed().assertIsEnabled()
        compose.onNodeWithText("Checking your purchases…", substring = true).assertDoesNotExist()
        row.performClick()
        assertEquals(1, taps)
        restoring = true
        compose.waitForIdle()
        row.assertIsNotEnabled()
        compose.onNodeWithText("Checking your purchases…", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    fun theAnswerIsThePaywallsLineUnderTheRow() {
        show()
        restoring = true
        compose.waitForIdle()
        restoring = false
        notice = RestoreNotice.RESTORED
        compose.waitForIdle()
        compose.onNodeWithText("Your purchases are back.", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Checking your purchases…", useUnmergedTree = true).assertDoesNotExist()
        compose.onNode(hasText("Restore purchases") and hasClickAction()).assertIsEnabled()
        notice = RestoreNotice.NOTHING
        compose.waitForIdle()
        compose.onNodeWithText("Nothing to restore.", useUnmergedTree = true).assertIsDisplayed()
        // A store that did not answer is named, as the paywall names it.
        notice = RestoreNotice.STORE_UNAVAILABLE
        compose.waitForIdle()
        compose.onNodeWithText("$storeName didn’t answer.", useUnmergedTree = true).assertIsDisplayed()
        notice = RestoreNotice.OFFLINE
        compose.waitForIdle()
        compose.onNodeWithText("You’re offline.", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    fun theAnswerIsANodeOfItsOwnThatTalkBackReadsOutAsItChanges() {
        notice = RestoreNotice.RESTORED
        show()
        // Not merged into the row's tap target: its own node, a polite live region.
        compose.onNode(hasText("Your purchases are back.") and SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite))
            .assertIsDisplayed()
        compose.onNode(hasText("Restore purchases") and hasClickAction()).assert(!hasText("Your purchases are back."))
        val row = compose.onNode(hasText("Restore purchases") and hasClickAction()).fetchSemanticsNode().boundsInRoot
        val line = compose.onNodeWithText("Your purchases are back.").fetchSemanticsNode().boundsInRoot
        assertTrue("the line is under the row (${line.top} vs ${row.bottom})", line.top >= row.bottom)
        // Asking again: the same node says so.
        notice = null
        restoring = true
        compose.waitForIdle()
        compose.onNode(hasText("Checking your purchases…") and SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite))
            .assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "+fa")
    fun inPersianTheRowAndItsAnswerAreTheAppsOwn() {
        notice = RestoreNotice.RESTORED
        show()
        compose.onNode(hasText("بازیابی خریدها") and hasClickAction()).assertIsDisplayed()
        compose.onNodeWithText("خریدهات برگشتن.", useUnmergedTree = true).assertIsDisplayed()
    }
}
