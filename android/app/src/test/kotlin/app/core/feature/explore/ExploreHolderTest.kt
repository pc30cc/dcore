package app.core.feature.explore

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Explore before its tabs are known: the grid's tiles while loading (no spinner), offline told from a failure. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ExploreHolderTest {

    @get:Rule val compose = createComposeRule()

    private var state by mutableStateOf(ExploreUiState())
    private var retries = 0

    private fun show(next: ExploreUiState) {
        state = next
        compose.waitForIdle()
    }

    private fun start() {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                ExploreHolder(state, chips = {}, retry = { retries++ }, modifier = Modifier)
            }
        }
    }

    @Test
    fun theFirstLoadDrawsSkeletonTilesNotASpinner() {
        start()
        show(ExploreUiState(status = ExploreStatus.Loading))
        // One label for the whole grid, and nothing that reads as a progress indicator.
        compose.onAllNodesWithContentDescription("Finding people for you").assertCountEquals(1)
        compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.ProgressBarRangeInfo)).assertCountEquals(0)
        compose.onNodeWithText("No one here right now").assertDoesNotExist()
    }

    @Test
    fun offlineIsToldFromAFailureAndBothTryAgain() {
        start()
        show(ExploreUiState(status = ExploreStatus.Offline))
        compose.onAllNodesWithContentDescription("Finding people for you").assertCountEquals(0)
        compose.onNodeWithText("You’re offline.").assertExists()
        compose.onNodeWithText("Try again").performClick()
        show(ExploreUiState(status = ExploreStatus.Failed))
        compose.onNodeWithText("Something went wrong. Try again.").assertExists()
        compose.onNodeWithText("You’re offline.").assertDoesNotExist()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(2, retries)
    }
}
