package app.core.feature.explore

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.feature.likes.LikesSource
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.model.ExploreKind
import app.core.model.ExploreTab
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Explore's collections as cards, and the filters over the chosen one's people. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ExploreCollectionsTest {

    @get:Rule val compose = createComposeRule()

    private val tabs = listOf(
        ExploreTab("top", ExploreKind.Top, "Top picks"),
        ExploreTab("online", ExploreKind.Online, "Online now"),
        ExploreTab("goal", ExploreKind.Goal, "Looking for marriage"),
        ExploreTab("near", ExploreKind.Nearby, "Nearby", locked = true, feature = "nearby"),
    )
    private val tapped = mutableListOf<String>()
    private var selected by mutableStateOf("top")

    private fun cards(all: List<ExploreTab> = tabs) {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                // In the page's gutter, as in the list: the row itself runs from edge to edge.
                Box(Modifier.padding(horizontal = Space.gutter)) {
                    CollectionCards(all, selected, rememberScrollState()) {
                        tapped += it.id
                        if (!it.locked) selected = it.id
                    }
                }
            }
        }
    }

    @Test
    fun theChosenCardSaysSoAndATapChoosesAnother() {
        cards()
        compose.onNodeWithText("Top picks").assertIsSelected()
        compose.onNodeWithText("Online now").assertIsNotSelected().performClick()
        compose.onNodeWithText("Online now").assertIsSelected()
        compose.onNodeWithText("Top picks").assertIsNotSelected()
        assertEquals(listOf("online"), tapped)
    }

    @Test
    fun aLockedCardSaysSoAndItsTapIsHeard() {
        cards()
        compose.onNode(hasText("Nearby") and hasStateDescription("Needs a plan")).performScrollTo().performClick()
        assertEquals(listOf("near"), tapped)
        compose.onNodeWithText("Top picks").assertIsSelected()
    }

    @Test
    fun aCardChosenFromOutsideComesIntoView() {
        cards(tabs + ExploreTab("week", ExploreKind.Collection, "Travellers"))
        compose.onNodeWithText("Travellers").assertExists()
        selected = "week"
        compose.waitForIdle()
        val card = compose.onNodeWithText("Travellers").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val page = compose.onRoot().fetchSemanticsNode().boundsInRoot
        val gutter = with(compose.density) { Space.gutter.toPx() }
        assertEquals("whole, with the page's gutter beside it", page.right - gutter, card.right, 2f)
    }

    @Test
    @Config(fontScale = 1.5f)
    fun aLongNameIsWholeInLargeText() {
        cards()
        val name = compose.onNodeWithText("Looking for marriage", useUnmergedTree = true).performScrollTo().fetchSemanticsNode()
        val layout = mutableListOf<TextLayoutResult>()
        name.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(layout)
        assertFalse(layout.single().hasVisualOverflow)
    }

    @Test
    fun theFiltersStayOpenForBothAndTheButtonSaysTheyAreOn() {
        var filter by mutableStateOf(ExploreFilter())
        compose.setContent { AppTheme(template = Templates.of(Templates.WHITE)) { Column { ListFilters(filter) { filter = it } } } }
        compose.onNode(hasStateDescription("Filters are on")).assertDoesNotExist()
        compose.onNodeWithContentDescription("Filters").performClick()
        compose.onNodeWithText("Online now only").assertIsOff().performClick()
        compose.onNodeWithText("Online now only").assertIsOn()
        compose.onNodeWithText("Verified only").assertIsOff().performClick()
        compose.onNodeWithText("Verified only").assertIsOn()
        assertEquals(ExploreFilter(online = true, verified = true), filter)
        compose.onNode(hasContentDescription("Filters") and hasStateDescription("Filters are on")).assertExists()
    }

    @Test
    fun aListWithNobodyInItHasNoLineAndNoFilters() {
        var list by mutableStateOf(LikesUiState(source = LikesSource.Explore))
        var filter by mutableStateOf(ExploreFilter())
        compose.setContent { AppTheme(template = Templates.of(Templates.WHITE)) { ListLine(tabs.first(), list, filter) { filter = it } } }
        val button = compose.onNodeWithContentDescription("Filters")
        val name = compose.onNodeWithText("Top picks")
        button.assertExists("while it is read their place is kept")
        list = list.copy(status = LikesStatus.Ready)
        compose.waitForIdle()
        button.assertDoesNotExist()
        name.assertDoesNotExist()
        list = list.copy(items = listOf(LikeItem(liker = ScreenTestData.negar, kind = LikeKind.Like)))
        compose.waitForIdle()
        button.assertIsDisplayed()
        name.assertIsDisplayed()
        // Emptied while a filter is on: the button stays, to turn it off.
        filter = ExploreFilter(online = true)
        list = list.copy(items = emptyList())
        compose.waitForIdle()
        button.assertIsDisplayed()
    }

    @Test
    fun aFilterKeepsWhoFitsAndTheTwoTogetherWhoFitsBoth() {
        val here = ScreenTestData.negar.copy(activeRecently = true, verified = false)
        val checked = ScreenTestData.negar.copy(activeRecently = false, verified = true)
        assertTrue(ExploreFilter().keeps(here) && ExploreFilter().keeps(checked))
        assertFalse(ExploreFilter().on)
        assertEquals(listOf(true, false), listOf(here, checked).map { ExploreFilter(online = true).keeps(it) })
        assertEquals(listOf(false, true), listOf(here, checked).map { ExploreFilter(verified = true).keeps(it) })
        assertEquals(listOf(false, false), listOf(here, checked).map { ExploreFilter(online = true, verified = true).keeps(it) })
        assertTrue(ExploreFilter(online = true, verified = true).keeps(here.copy(verified = true)))
    }
}
