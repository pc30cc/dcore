package app.core.feature.boost

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.paywall.OfferShots
import app.core.model.BoostKind
import app.core.model.Entitlements
import app.core.model.Quota
import app.core.model.Quotas
import app.core.model.Wallet
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The boost's sheet: what it does and for how long, the choice of the two, and the time left once it runs. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h560dp-xhdpi")
class BoostSheetTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private var state by mutableStateOf(BoostUiState())
    private var entitlements by mutableStateOf(Entitlements(wallet = Wallet(boost = 2)))
    private val started = mutableListOf<BoostKind>()
    private var closed = 0
    private var composed = false

    private fun show(next: BoostUiState, wallet: Entitlements = entitlements, template: AppTemplate = Templates.White) {
        state = next
        entitlements = wallet
        if (!composed) {
            composed = true
            compose.setContent {
                AppTheme(template = template) {
                    Box(Modifier.fillMaxWidth().background(AppTheme.template.colors.surfaceSheet).padding(top = 22.dp)) {
                        BoostContent(state, entitlements, { started += it }, { closed++ })
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun running(minutes: Long, kind: BoostKind = BoostKind.Boost, launched: Boolean = false) =
        BoostUiState(news = BoostNews.Started(Instant.now().plusSeconds(minutes * 60), kind), launched = launched)

    private fun gone(text: String) = compose.onAllNodesWithText(text).fetchSemanticsNodes().isEmpty()

    @Test
    fun theQuestionSaysWhatItDoesForHowLongAndHowManyAreLeft() {
        show(BoostUiState(ask = BoostAsk.Confirm))
        compose.onNode(hasText("Time to be seen") and SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading)).assertIsDisplayed()
        compose.onNodeWithText("For 30 minutes, more people nearby see you.").assertIsDisplayed()
        compose.onNodeWithText("You have 2").assertIsDisplayed()
        // One kind only: nothing to choose between.
        assertTrue(compose.onAllNodes(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)).fetchSemanticsNodes().isEmpty())
        compose.onNode(hasText("Start it") and hasClickAction()).performClick()
        assertEquals(listOf(BoostKind.Boost), started)
    }

    @Test
    fun withSpotlightsInTheWalletTheTwoAreAChoiceAndEachSaysItsOwn() {
        show(BoostUiState(ask = BoostAsk.Choice), Entitlements(quotas = Quotas(boosts = Quota(limit = 1)), wallet = Wallet(spotlight = 3)))
        compose.onNode(hasText("Boost") and hasClickAction()).assertIsSelected()
        compose.onNodeWithText("You have 1").assertIsDisplayed()
        compose.onNode(hasText("Spotlight") and hasClickAction()).performClick()
        compose.onNodeWithText("For 30 minutes, you’re the first one people nearby see.").assertIsDisplayed()
        compose.onNodeWithText("You have 3").assertIsDisplayed()
        compose.onNode(hasText("Start it") and hasClickAction()).performClick()
        assertEquals(listOf(BoostKind.Spotlight), started)
    }

    @Test
    fun outOfBoostsTheSpotlightInTheWalletIsOfferedFirst() {
        show(BoostUiState(ask = BoostAsk.Choice), Entitlements(wallet = Wallet(spotlight = 1)))
        compose.onNode(hasText("Spotlight") and hasClickAction()).assertIsSelected()
    }

    @Test
    fun whileItIsBeingStartedTheButtonWorksAndNothingElseCanBeTapped() {
        show(BoostUiState(ask = BoostAsk.Choice, starting = BoostKind.Spotlight), Entitlements(wallet = Wallet(boost = 1, spotlight = 1)))
        compose.onNode(hasText("Boost") and hasClickAction()).assertIsNotEnabled()
        compose.onNode(hasText("Start it") and SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Loading")).assertExists()
    }

    @Test
    fun aRunningOneShowsTheTimeLeftAndItsEndAndOnlyCloses() {
        show(running(minutes = 12))
        compose.onNodeWithText("You’re boosted").assertIsDisplayed()
        compose.onNode(hasText("left", substring = true)).assertIsDisplayed()
        assertTrue(gone("Start it"))
        compose.onNode(hasText("OK") and hasClickAction()).performClick()
        assertEquals(1, closed)
    }

    @Test
    fun startedItGoesFromTheQuestionToTheClockInTheSameSheet() {
        show(BoostUiState(ask = BoostAsk.Confirm))
        show(running(minutes = 30, launched = true))
        assertTrue(gone("Time to be seen"))
        compose.onNodeWithText("You’re boosted").assertIsDisplayed()
        // What is left after it, once the account says so.
        show(running(minutes = 30, launched = true), Entitlements(wallet = Wallet(boost = 1)))
        compose.onNodeWithText("You have 1").assertIsDisplayed()
        assertTrue(gone("You have 2"))
    }

    @Test
    fun theSecondsLeftAreWholeAndNeverMoreThanABoost() {
        val end = Instant.parse("2026-11-09T08:30:00Z")
        assertEquals(1800, secondsLeft(end, end.minusSeconds(1800)))
        assertEquals("a second under way counts", 60, secondsLeft(end, end.minusMillis(59_200)))
        assertEquals(1, secondsLeft(end, end.minusMillis(1)))
        assertEquals("over", 0, secondsLeft(end, end))
        assertEquals("over", 0, secondsLeft(end, end.plusSeconds(90)))
        assertEquals("the phone's clock is behind the server's", 1800, secondsLeft(end, end.minusSeconds(4_000)))
    }

    @Test @Config(qualifiers = "+fa") fun itGoesUpAndTheClockComesInWhite() = steps(Templates.White)

    @Test @Config(qualifiers = "+fa") fun itGoesUpAndTheClockComesInNeon() = steps(Templates.Neon)

    /** Each stage for looking at: the choice, the medal going up, the clock. */
    private fun steps(template: AppTemplate) {
        show(BoostUiState(ask = BoostAsk.Confirm), template = template)
        OfferShots.take(compose, "boost-${template.id}-1-ask")
        show(BoostUiState(ask = BoostAsk.Choice), Entitlements(quotas = Quotas(boosts = Quota(limit = 1)), wallet = Wallet(spotlight = 3)))
        OfferShots.take(compose, "boost-${template.id}-2-choice")
        compose.onNode(hasText("نمایش ویژه") and hasClickAction()).performClick()
        compose.waitForIdle()
        OfferShots.take(compose, "boost-${template.id}-3-spotlight")
        show(BoostUiState(ask = BoostAsk.Confirm))
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        show(running(minutes = 30, launched = true))
        val from = compose.mainClock.currentTime
        for (at in listOf(180, 420, 640, 900, 1_200)) {
            compose.mainClock.advanceTimeBy(from + at - compose.mainClock.currentTime)
            OfferShots.take(compose, "boost-${template.id}-4-launch-$at")
        }
        compose.mainClock.autoAdvance = true
        show(running(minutes = 13), Entitlements(wallet = Wallet(boost = 1)))
        compose.onNodeWithText("بوستت روشنه").assertIsDisplayed()
        OfferShots.take(compose, "boost-${template.id}-5-running")
    }
}
