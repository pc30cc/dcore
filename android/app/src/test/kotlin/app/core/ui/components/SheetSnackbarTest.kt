package app.core.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * What a page says while a sheet is over it: read on the sheet, which
 * covers the page's own snackbar, and still on the page once the sheet has
 * left; a sheet over a page that hands it nothing shows nothing more.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class SheetSnackbarTest {

    @get:Rule val compose = createComposeRule()

    private val said = SnackbarHostState()
    private var open by mutableStateOf(true)
    private lateinit var scope: CoroutineScope

    private val words = hasText("You’re offline")
    private val onTheSheet = words and hasAnyAncestor(isDialog())

    private fun show(handed: Boolean) {
        compose.setContent {
            scope = rememberCoroutineScope()
            AppTheme(template = Templates.White) {
                if (handed) CompositionLocalProvider(LocalSheetSnackbar provides said) { Page() } else Page()
            }
        }
        compose.waitForIdle()
        compose.runOnUiThread { scope.launch { said.showSnackbar("You’re offline") } }
        compose.waitForIdle()
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun Page() {
        Box(Modifier.fillMaxSize()) {
            SnackbarHost(said, Modifier.align(Alignment.BottomCenter)) { AppSnackbar(it.visuals.message) }
        }
        if (open) AppBottomSheet(onDismissRequest = { open = false }) { SheetBody(title = "Privacy") }
    }

    @Test
    fun whatThePageSaysIsReadOnTheSheetAndStaysWhenItLeaves() {
        show(handed = true)
        compose.onNode(onTheSheet).assertIsDisplayed()
        compose.onNode(hasContentDescription("Close") and hasClickAction()).performClick()
        compose.waitForIdle()
        compose.onAllNodes(isDialog()).assertCountEquals(0)
        compose.onNode(words).assertIsDisplayed()
    }

    @Test
    fun aPageThatHandsNothingKeepsItToItself() {
        show(handed = false)
        compose.onAllNodes(onTheSheet).assertCountEquals(0)
        compose.onAllNodes(words).assertCountEquals(1)
    }
}
