package app.core.feature.social

import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.media.LocalRemoteImages
import app.core.model.SocialCard
import app.core.model.SocialMapCell
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * Social's lists before their first page: skeleton rows (one "loading" for
 * TalkBack, never the empty text), offline told from a failure, each with
 * «دوباره»; the people list (nearby, a map cell's) and the plans.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class SocialListStatesTest {

    @get:Rule val compose = createComposeRule()

    private var people by mutableStateOf(PeopleState())
    private var plans by mutableStateOf<PlansUiState?>(null)
    private val calls = mutableListOf<String>()
    private var composed = false

    private fun show(people: PeopleState? = null, plans: PlansUiState? = null) {
        if (people != null) this.people = people
        this.plans = plans
        if (!composed) {
            composed = true
            compose.setContent {
                AppTheme(template = Templates.of(Templates.WHITE)) {
                    CompositionLocalProvider(LocalRemoteImages provides false) {
                        val shownPlans = this.plans
                        if (shownPlans == null) {
                            PeopleList(this.people, onMore = { calls += "more" }, onRetry = { calls += "retry" }, empty = R.string.social_empty) { card -> Text(card.name) }
                        } else {
                            PlansList(shownPlans, emptyMap(), onOpen = {}, onNew = {}, onMine = {}, onMore = { calls += "more" }, onRetry = { calls += "retry" })
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun assertSkeleton() {
        compose.onNodeWithTag(SKELETON_TAG).assertExists()
        // The area is read once, not row by row.
        compose.onAllNodesWithContentDescription("Loading").assertCountEquals(1)
    }

    @Test
    fun peopleNotReadYetAreSkeletonRowsNeverTheEmptyText() {
        val cell = SocialMapCell("872cf3016ffffff", 35.69, 51.39, 3)
        for (state in listOf(PeopleState(), PeopleState(status = LoadStatus.Loading), PeopleState(SocialList.Cell(cell), status = LoadStatus.Loading))) {
            show(people = state)
            assertSkeleton()
            compose.onNodeWithText("No one here yet").assertDoesNotExist()
            compose.onNodeWithTag(LIST_TAG).assertDoesNotExist()
        }
        // Read and empty: the empty text, no skeleton.
        show(people = PeopleState(status = LoadStatus.Ready))
        compose.onNodeWithText("No one here yet").assertExists()
        compose.onNodeWithTag(SKELETON_TAG).assertDoesNotExist()
        // A next page on its way under people already shown keeps the list.
        show(people = PeopleState(cards = listOf(SocialCard("a", "Ava")), status = LoadStatus.Ready, nextCursor = "c", loadingMore = true))
        compose.onNodeWithText("Ava").assertExists()
        compose.onNodeWithTag(SKELETON_TAG).assertDoesNotExist()
    }

    @Test
    fun peopleOfflineIsToldFromAFailureAndBothTryAgain() {
        show(people = PeopleState(status = LoadStatus.Offline))
        compose.onNodeWithText("You’re offline.").assertExists()
        compose.onNodeWithText("Something went wrong. Try again.").assertDoesNotExist()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry"), calls)

        show(people = PeopleState(status = LoadStatus.Failed))
        compose.onNodeWithText("Something went wrong. Try again.").assertExists()
        compose.onNodeWithText("You’re offline.").assertDoesNotExist()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry", "retry"), calls)
    }

    @Test
    fun plansNotReadYetAreSkeletonRowsUnderTheActions() {
        for (status in listOf(LoadStatus.Idle, LoadStatus.Loading)) {
            show(plans = PlansUiState(status = status))
            compose.onNodeWithText("New plan").assertExists()
            assertSkeleton()
            compose.onNodeWithText("No plans nearby yet").assertDoesNotExist()
        }
        show(plans = PlansUiState(status = LoadStatus.Ready))
        compose.onNodeWithText("No plans nearby yet").assertExists()
        compose.onNodeWithTag(SKELETON_TAG).assertDoesNotExist()
    }

    @Test
    fun plansOfflineIsToldFromAFailureAndBothTryAgain() {
        show(plans = PlansUiState(status = LoadStatus.Offline))
        compose.onNodeWithText("You’re offline.").assertExists()
        compose.onNodeWithText("Something went wrong. Try again.").assertDoesNotExist()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry"), calls)

        show(plans = PlansUiState(status = LoadStatus.Failed))
        compose.onNodeWithText("Something went wrong. Try again.").assertExists()
        compose.onNodeWithText("You’re offline.").assertDoesNotExist()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry", "retry"), calls)
    }
}
