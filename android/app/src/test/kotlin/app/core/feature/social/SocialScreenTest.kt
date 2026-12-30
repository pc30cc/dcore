package app.core.feature.social

import android.os.Looper
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.Clock
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.media.LocalRemoteImages
import app.core.model.Catalog
import app.core.model.Controls
import app.core.model.MyPlans
import app.core.model.PlanRequest
import app.core.model.PlanRequestStatus
import app.core.model.PlanStatus
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.SocialConfig
import app.core.model.SocialMap
import app.core.model.SocialMapCell
import app.core.model.SocialMapTiles
import app.core.model.SocialWaveResult
import app.core.net.ApiError
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.IOException
import java.time.Duration
import java.time.Instant

/**
 * The mode's page: which view it opens with, that it asks for nothing it
 * does not show, where it was left, where its map opens, a wave from the
 * touch to its answer, and the panel closing the mode while somebody is on
 * it.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "en-w411dp-h891dp")
class SocialScreenTest {

    @get:Rule val compose = createComposeRule()

    private val api = FakeSocialApi()
    private var social by mutableStateOf(openMode)
    private var left = 0

    /** The phone made the page anew (its look or its letters changed) while the models lived on. */
    private val page = StateRestorationTester(compose)
    private lateinit var model: SocialModel
    private lateinit var plansModel: SocialPlansModel

    private fun open(start: SocialStart = SocialStart.Home, controls: String = "{}") {
        model = SocialModel(api).also { it.load() }
        plansModel = SocialPlansModel(api, Clock.System)
        page.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(
                    LocalRemoteImages provides false,
                    LocalControls provides ControlsHere(Controls(Json.parseToJsonElement(controls).jsonObject)),
                ) {
                    val state by model.state.collectAsState()
                    val plans by plansModel.state.collectAsState()
                    SocialScreen(state, social, Catalog(), model, onBack = { left++ }, onReport = { _, _ -> }, onBlock = {}, plans, plansModel, start)
                }
            }
        }
        compose.waitForIdle()
    }

    private fun view(label: String) = compose.onNode(hasText(label) and isSelectable())

    /** The hand on somebody's tile: once waved it is a part of what the tile says, and nothing to touch. */
    private fun hand(id: String) = compose.onNodeWithTag(WAVE_TAG_PREFIX + id, useUnmergedTree = true)

    private fun waitForWords(text: String) = compose.waitUntil(5_000) { compose.onAllNodes(hasText(text)).fetchSemanticsNodes().isNotEmpty() }

    // MARK: - What it opens with

    @Test
    fun itOpensWithThePlansAndReadsNothingElse() {
        open()
        view("Plans").assertIsSelected()
        assertEquals(setOf("plans", "mine"), api.read.toSet())
        // People are asked for once somebody looks at them.
        view("People").performClick()
        compose.waitForIdle()
        hand("a").assertExists()
        assertEquals(1, api.read.count { it == "people" })
    }

    @Test
    fun whatThePlansAreNarrowedToHoldsForThePeopleOnceTheyAreLookedAt() {
        open()
        api.read.clear()
        view("Coffee").performClick()
        compose.waitForIdle()
        assertEquals(listOf("plans"), api.read)
        view("People").performClick()
        compose.waitForIdle()
        assertEquals(listOf("plans", "people"), api.read)
        assertEquals(4, api.narrowed)
    }

    @Test
    fun thePanelMayOpenItWithThePeople() {
        open(controls = """{"social.first":"people"}""")
        view("People").assertIsSelected()
        assertEquals(listOf("people"), api.read)
    }

    @Test
    fun whatALinkOrAPushOpensComesFirst() {
        open(SocialStart.Waves, controls = """{"social.first":"people"}""")
        view("Waves").assertIsSelected()
        assertEquals(listOf("waves"), api.read)
    }

    @Test
    fun withoutPlansThereIsNoTraceOfThem() {
        social = openMode.copy(plans = false)
        open(SocialStart.Plans)
        view("Plans").assertDoesNotExist()
        view("Map").assertDoesNotExist()
        view("People").assertIsSelected()
        assertEquals(listOf("people"), api.read)
    }

    @Test
    fun behindItsSettingsItStaysWhereItWasLeft() {
        open()
        view("People").performClick()
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Your Social settings").performClick()
        compose.waitForIdle()
        view("People").assertDoesNotExist()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.waitForIdle()
        view("People").assertIsSelected()
        assertEquals(0, left)
    }

    // MARK: - The map

    private val city = SocialMap(cells = listOf(SocialMapCell("few", 36.3, 59.6, 2), SocialMapCell("many", 35.7, 51.4, 40)))

    private fun openTheMap() {
        social = openMode.copy(map = SocialMapTiles("https://tiles.example.com/{z}/{x}/{y}.png", "© Map"))
        open()
        view("Map").performClick()
        theMapSettles()
    }

    /** Its counts are asked for once it has been still for a moment. */
    private fun theMapSettles() {
        compose.waitForIdle()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(500))
        compose.waitForIdle()
    }

    @Test
    fun withoutAnAreaOfTheirOwnTheMapOpensWhereMostPeopleAre() {
        api.map = city
        openTheMap()
        compose.onNodeWithTag(BUBBLE_TAG_PREFIX + "many").assertIsDisplayed()
        compose.onNodeWithTag(BUBBLE_TAG_PREFIX + "few").assertDoesNotExist()
        // Those who are there, in a sheet over the map.
        compose.onNodeWithTag(BUBBLE_TAG_PREFIX + "many").performClick()
        compose.waitForIdle()
        compose.onNode(hasTestTag(ROW_TAG_PREFIX + "a") and hasAnyAncestor(isDialog())).assertExists()
    }

    @Test
    fun aMapWithNobodyOnItSaysSoInsteadOfWaiting() {
        openTheMap()
        compose.onNodeWithText("Nobody around here yet").assertExists()
        compose.onNode(hasText("See who’s nearby") and hasClickAction()).performClick()
        compose.waitForIdle()
        view("People").assertIsSelected()
        // Looked at again it asks again, and somebody has come since.
        api.map = city
        view("Map").performClick()
        theMapSettles()
        compose.onNodeWithTag(BUBBLE_TAG_PREFIX + "many").assertIsDisplayed()
    }

    // MARK: - A wave

    @Test
    fun aWaveGoesOnceHoweverOftenTheHandIsTouched() {
        val answer = CompletableDeferred<SocialWaveResult>()
        api.waiting = answer
        open(SocialStart.People)
        hand("a").assertHasClickAction().performClick()
        // Still on its way: it already looks waved at, and a second touch neither waves nor opens who is under it.
        compose.waitForIdle()
        hand("a").assertHasNoClickAction().performClick()
        compose.waitForIdle()
        compose.onNode(isDialog()).assertDoesNotExist()
        assertEquals(listOf("a"), api.waved)

        answer.complete(SocialWaveResult())
        waitForWords("Wave sent. If they wave back, you can chat.")
        hand("a").assertHasNoClickAction()
        hand("b").assertHasClickAction()
        assertEquals(listOf("a"), api.waved)
    }

    @Test
    fun whenTheDaysWavesAreUsedUpTheHandIsGivenBack() {
        api.waves = { throw ApiError.Http(429, Problem.of(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "social_waves")) }
        open(SocialStart.People)
        hand("a").performClick()
        compose.waitForIdle()
        hand("a").assertHasClickAction()
    }

    @Test
    fun withNoConnectionTheHandIsGivenBackAndItSaysSo() {
        api.waves = { throw ApiError.Network(IOException("offline")) }
        open(SocialStart.People)
        hand("a").performClick()
        waitForWords("You’re offline.")
        hand("a").assertHasClickAction()
    }

    @Test
    fun aHiddenWaveIsGoneAtOnceWithoutAWord() {
        open(SocialStart.Waves)
        compose.onNodeWithTag(HIDE_TAG_PREFIX + "w").performClick()
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(1_000)
        hand("w").assertDoesNotExist()
        assertEquals(listOf("w"), api.hidden)
        compose.onNodeWithText("No waves yet").assertExists()
    }

    // MARK: - A plan's sheet

    /** Its one button is what there is to press again: what went wrong is said over it, not on it. */
    @Test
    fun whatAPlansSheetSaysLeavesItsButtonFree() {
        api.offers = listOf(socialPlan("1"))
        api.asks = { throw ApiError.Network(IOException("offline")) }
        open()
        compose.onNodeWithTag(PLAN_ROW_TAG + "1").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(PLAN_ASK_TAG).performClick()
        waitForWords("You’re offline.")
        compose.waitForIdle()
        val said = compose.onNode(hasText("You’re offline.") and hasAnyAncestor(isDialog())).fetchSemanticsNode().boundsInWindow
        val button = compose.onNodeWithTag(PLAN_ASK_TAG).assertIsEnabled().fetchSemanticsNode().boundsInWindow
        assertTrue("$said over $button", said.bottom <= button.top)
    }

    // MARK: - A plan of one's own

    private fun hosts(status: PlanStatus) {
        api.mine = MyPlans(hosting = listOf(socialPlan("9").copy(mine = true, pending = 1, status = status)))
        api.guests = listOf(
            PlanRequest(socialCard("g", "Nima"), message = "I have a car", status = PlanRequestStatus.Pending, createdAt = Instant.now()),
            PlanRequest(socialCard("k", "Kian"), status = PlanRequestStatus.Accepted, createdAt = Instant.now()),
        )
    }

    private fun openOwnPlan() {
        compose.onNodeWithTag(PLANS_MINE_TAG).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(PLAN_MINE_ROW_TAG + "9").performClick()
        compose.waitForIdle()
    }

    @Test
    fun aPlanThatIsCalledOffWaitsForNoAnswerAnyMore() {
        hosts(PlanStatus.Cancelled)
        open()
        compose.onNode(hasText("1 person wants to come"), useUnmergedTree = true).assertDoesNotExist()
        openOwnPlan()
        compose.onNodeWithText("Your plan").assertExists()
        // Who wanted to come is still there, with nothing to say to it.
        compose.onNodeWithTag(PLAN_REQUEST_TAG + "g").assertExists()
        compose.onNodeWithTag(PLAN_ACCEPT_TAG + "g").assertDoesNotExist()
        compose.onNodeWithTag(PLAN_DECLINE_TAG + "g").assertDoesNotExist()
        compose.onNodeWithText("Was going to come").assertExists()
        compose.onNodeWithTag(PLAN_CANCEL_TAG).assertDoesNotExist()
    }

    @Test
    fun callingAPlanOffTakesItsSheetAwayAndSaysSo() {
        hosts(PlanStatus.Open)
        open()
        compose.onNode(hasText("1 person wants to come"), useUnmergedTree = true).assertExists()
        openOwnPlan()
        compose.onNodeWithTag(PLAN_ACCEPT_TAG + "g").assertIsEnabled()
        compose.onNodeWithTag(PLAN_CANCEL_TAG).performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNode(hasText("Call off the plan") and hasClickAction() and !hasTestTag(PLAN_CANCEL_TAG)).performClick()
        waitForWords("The plan is off.")
        compose.waitForIdle()
        assertEquals(listOf("9"), api.calledOff)
        compose.onNodeWithTag(PLAN_HOST_SHEET_TAG).assertDoesNotExist()
        compose.onNode(hasText("1 person wants to come"), useUnmergedTree = true).assertDoesNotExist()
    }

    // MARK: - Closed in the middle

    @Test
    fun closedByThePanelItSaysSoAndNothingOfItIsLeft() {
        open(SocialStart.People)
        compose.onNodeWithTag(ROW_TAG_PREFIX + "a").performClick()
        compose.waitForIdle()
        compose.onNode(isDialog()).assertExists()
        api.read.clear()

        social = SocialConfig()
        compose.waitForIdle()
        compose.onNode(isDialog()).assertDoesNotExist()
        hand("a").assertDoesNotExist()
        view("People").assertDoesNotExist()
        compose.onNode(hasText("Back") and hasClickAction()).performClick()
        assertEquals(1, left)
        assertEquals(emptyList<String>(), api.read)
    }

    @Test
    fun turnedOffOnAnotherPhoneItIsTheDoorAgain() {
        open(SocialStart.People)
        api.waves = { throw ApiError.Http(409, Problem.of(409, ProblemCodes.SOCIAL_OFF)) }
        hand("a").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Good company is close by").assertExists()
        // Said by the page that comes, not as something that went wrong.
        compose.onNodeWithText("Something went wrong. Try again.").assertDoesNotExist()
    }

    private val refusedByThePanel = ApiError.Http(409, Problem.of(409, ProblemCodes.SOCIAL_DISABLED))

    /** The panel has a switch for the plans alone, and the server answers for both with one code. */
    @Test
    fun thePlansClosedAloneLeaveThePeople() {
        api.plansFail = refusedByThePanel
        open()
        waitForWords("Plans are closed right now.")
        view("People").assertIsSelected()
        view("Plans").assertDoesNotExist()
        hand("a").assertExists()
        compose.onNodeWithText("Social isn’t open right now.").assertDoesNotExist()
    }

    @Test
    fun closedAltogetherItIsNotSaidOfThePlansAlone() {
        api.plansFail = refusedByThePanel
        api.peopleFail = refusedByThePanel
        open()
        compose.onNodeWithText("Social isn’t open right now.").assertExists()
        compose.onNodeWithText("Plans are closed right now.").assertDoesNotExist()
    }

    /** What the lists are narrowed to may be taken off the panel's list: then they are everybody's again. */
    @Test
    fun aPurposeThatIsNoLongerOfferedNarrowsNothing() {
        open()
        view("Coffee").performClick()
        compose.waitForIdle()
        assertEquals(4, api.narrowed)
        social = openMode.copy(purposes = openMode.purposes.filterNot { it.id == 4 })
        compose.waitForIdle()
        view("All").assertIsSelected()
        assertEquals(null, api.narrowed)
    }

    // MARK: - The page made anew while an answer is on its way

    @Test
    fun aPlanPostedWhileThePageWasMadeAnewLeavesNothingToPostAgain() {
        api.posting = CompletableDeferred()
        open()
        compose.onNode(hasText("New plan") and hasClickAction()).performClick()
        compose.waitForIdle()
        compose.onNode(hasText("Sport") and hasAnyAncestor(hasTestTag(PLAN_NEW_SHEET_TAG))).performClick()
        compose.onNode(hasSetTextAction() and hasAnyAncestor(hasTestTag(PLAN_TITLE_TAG))).performScrollTo().performTextInput("Morning run")
        compose.onNodeWithTag(PLAN_NEXT_TAG).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(PLAN_NEXT_TAG).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(PLAN_POST_TAG).performClick()
        compose.waitForIdle()
        assertEquals(1, api.posted.size)

        page.emulateSavedInstanceStateRestore()
        api.posting?.complete(Unit)
        waitForWords("Your plan is up. We’ll tell you when someone wants to come.")
        compose.waitForIdle()
        compose.onNodeWithTag(PLAN_NEW_SHEET_TAG).assertDoesNotExist()
        // The next one begins with a clean sheet.
        compose.onNode(hasText("New plan") and hasClickAction()).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(PLAN_NEW_SHEET_TAG).assertExists()
        compose.onNodeWithText("Morning run").assertDoesNotExist()
    }

    @Test
    fun settingsSavedWhileThePageWasMadeAnewCloseAsTheyWould() {
        api.saving = CompletableDeferred()
        open()
        compose.onNodeWithContentDescription("Your Social settings").performClick()
        compose.waitForIdle()
        compose.onNode(hasText("Coffee") and isToggleable()).performScrollTo().performClick()
        compose.onNode(hasText("Save") and hasClickAction()).performClick()
        compose.waitForIdle()
        page.emulateSavedInstanceStateRestore()
        api.saving?.complete(Unit)
        compose.waitForIdle()
        view("Plans").assertExists()
        // And they open again.
        compose.onNodeWithContentDescription("Your Social settings").performClick()
        compose.waitForIdle()
        view("Plans").assertDoesNotExist()
    }

    // MARK: - What is said

    /** The people's and the plans' own word may be the same one: each is said and gone, so the next is heard. */
    @Test
    fun theSameWordsFromBothPartsAreBothSaid() {
        open()
        view("People").performClick()
        compose.waitForIdle()
        val offline = ApiError.Network(IOException("offline"))
        api.offers = listOf(socialPlan("1"))
        plansModel.refresh()
        compose.waitForIdle()
        api.peopleFail = offline
        api.plansFail = offline
        model.refreshPeople(keep = true)
        plansModel.refresh(keep = true)
        compose.waitUntil(20_000) {
            compose.mainClock.advanceTimeBy(1_000)
            model.state.value.notice == null && plansModel.state.value.notice == null
        }
    }
}
