package app.core.feature.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** The rules and the privacy policy, and under them what a crash report holds: said only while the panel has crash reports on. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class LegalSheetTest {

    @get:Rule val compose = createComposeRule()

    private var kept by mutableStateOf(true)

    @Test
    fun whatACrashReportHoldsIsSaidWhileTheyAreKept() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                LegalSheet("https://app.example/terms", "https://app.example/privacy", "https://app.example/rules", onDismiss = {}, onOpen = {}, onLicences = {}, crashReports = kept)
            }
        }
        compose.waitForIdle()
        val line = hasText("Not your name, not your number, and nothing you’ve written.", substring = true)
        compose.onNode(line).assertExists()
        kept = false
        compose.waitForIdle()
        compose.onAllNodes(line).assertCountEquals(0)
        compose.onNode(hasText("Open-source licences")).assertExists()
    }
}
