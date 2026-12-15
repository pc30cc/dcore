package app.core.feature.deck

import androidx.activity.FullyDrawnReporter
import androidx.activity.FullyDrawnReporterOwner
import androidx.activity.compose.LocalFullyDrawnReporterOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.LikeTarget
import app.core.feature.card.ScreenTestData
import app.core.media.LocalRemoteImages
import app.core.model.Id
import app.core.model.PreferencesPatch
import app.core.model.ProfileCard
import app.core.model.SwipeAction
import app.core.sync.DeckState
import app.core.sync.DeckStatus
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The deck reports the start fully drawn once it has its first card or the
 * pane in its place, never while the first page is on its way. The reporter
 * here runs its report at once (the activity's waits for the next frame to
 * be drawn), and counts how often it did.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class DeckReportDrawnTest {

    @get:Rule val compose = createComposeRule()

    private var reports = 0
    private val reporter = FullyDrawnReporter({ it.run() }) { reports++ }
    private val owner = object : FullyDrawnReporterOwner {
        override val fullyDrawnReporter: FullyDrawnReporter = reporter
    }

    private var state by mutableStateOf(DeckUiState(deck = DeckState(status = DeckStatus.Loading)))

    private val none = object : DeckActions {
        override fun swiped(card: ProfileCard, action: SwipeAction) = Unit
        override fun returnShown(id: String) = Unit
        override fun openDetails(card: ProfileCard) = Unit
        override fun closeDetails() = Unit
        override fun fromDetails(action: SwipeAction) = Unit
        override fun openItemLike(target: LikeTarget) = Unit
        override fun sendItemLike(target: LikeTarget, comment: String) = Unit
        override fun rewind() = Unit
        override fun openFilters() = Unit
        override fun applyFilters(patch: PreferencesPatch) = Unit
        override fun widenDistance() = Unit
        override fun widenAge() = Unit
        override fun boost() = Unit
        override fun wakeUp() = Unit
        override fun retry() = Unit
        override fun dismissSheet() = Unit
        override fun dismissMatch() = Unit
        override fun messageShown(id: Long) = Unit
        override fun openChat(conversationId: Id?) = Unit
        override fun openProfile() = Unit
    }

    private fun start() {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalFullyDrawnReporterOwner provides owner) {
                    DeckScreen(state, ScreenTestData.catalog, 300, none)
                }
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun theFirstCardReportsTheStartOnce() {
        start()
        assertFalse(reporter.isFullyDrawnReported)
        // A page on its way with nothing queued yet is still the placeholder.
        state = DeckUiState(deck = DeckState(status = DeckStatus.Ready))
        compose.waitForIdle()
        assertFalse(reporter.isFullyDrawnReported)
        state = DeckUiState(deck = DeckState(cards = listOf(ScreenTestData.negar, ScreenTestData.elif), status = DeckStatus.Ready))
        compose.waitForIdle()
        assertTrue(reporter.isFullyDrawnReported)
        // Later changes report nothing more.
        state = DeckUiState(deck = DeckState(status = DeckStatus.Exhausted))
        compose.waitForIdle()
        assertEquals(1, reports)
    }

    @Test
    fun theEmptyOrErrorPaneReportsTheStartToo() {
        start()
        assertFalse(reporter.isFullyDrawnReported)
        state = DeckUiState(deck = DeckState(status = DeckStatus.Offline))
        compose.waitForIdle()
        assertTrue(reporter.isFullyDrawnReported)
        assertEquals(1, reports)
    }
}
