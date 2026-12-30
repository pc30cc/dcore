package app.core.feature.social

import android.app.LocaleManager
import android.os.LocaleList
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.brand.AppBrand
import app.core.common.Clock
import app.core.feature.card.isolate
import app.core.i18n.LocalAppName
import app.core.media.LocalRemoteImages
import app.core.model.Catalog
import app.core.model.PlanRequestStatus
import app.core.model.SocialProfileBody
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.net.SampleSocial
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.LocalDate
import java.time.ZoneId

/**
 * The mode walked from one end to the other over the sample backend: a plan
 * written, posted and answered; the same plan when the phone takes the app
 * away in the middle of it; the safety page and back; somebody blocked; and
 * a wave back, from the hand to the chat.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "en-w411dp-h891dp")
class SocialWalkTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val api = SampleApi(clock = Clock.System)
    private val chats = mutableListOf<String>()

    /** The safety page lies over this one. */
    private var safety by mutableStateOf(false)

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    private fun turnOn(api: SampleApi) = runBlocking { api.updateSocialProfile(SocialProfileBody(on = true, purposes = listOf(1), line = null, onMap = true)) }

    /** The page as an app start gives it: models that know nothing yet, over the same server. */
    @Composable
    private fun Page() {
        val model = remember { SocialModel(api).also { it.load() } }
        val plansModel = remember { SocialPlansModel(api, Clock.System) }
        val state by model.state.collectAsState()
        val plans by plansModel.state.collectAsState()
        LaunchedEffect(plansModel) { plansModel.chats.collect { chats += it } }
        AppTheme(template = Templates.White) {
            CompositionLocalProvider(LocalRemoteImages provides false) {
                SocialScreen(state, SampleSocial.config("en"), Catalog(), model, onBack = {}, onReport = { _, _ -> }, onBlock = {}, plans, plansModel, onOpenSafety = { safety = true })
            }
        }
    }

    private fun press(tag: String) {
        compose.onNodeWithTag(tag).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
    }

    private fun waitForTag(tag: String) = compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isNotEmpty() }

    private fun waitForNo(tag: String) = compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isEmpty() }

    private fun field(tag: String) = compose.onNode(hasSetTextAction() and (hasTestTag(tag) or hasAnyAncestor(hasTestTag(tag))))

    private fun inSheet(text: String) = compose.onNode(hasText(text) and isSelectable() and hasAnyAncestor(isDialog()))

    /** What a plan is and is called, and on to its day. */
    private fun writeWhat() {
        press(PLAN_NEW_TAG)
        waitForTag(PLAN_NEW_SHEET_TAG)
        inSheet("Sport").performScrollTo().performClick()
        field(PLAN_TITLE_TAG).performScrollTo().performTextInput("Morning run")
        press(PLAN_NEXT_TAG)
    }

    @Test
    fun aPlanIsWrittenPostedAndAnswered() {
        turnOn(api)
        compose.setContent { Page() }
        waitForTag(PLAN_NEW_TAG)
        writeWhat()
        compose.onNodeWithContentDescription("One more").performClick()
        press(PLAN_NEXT_TAG)
        // The finished ticket before it is posted, read as one.
        compose.onNode(SemanticsMatcher("the finished ticket") { node -> node.config.getOrElse(SemanticsProperties.ContentDescription) { emptyList() }.any { "Morning run" in it && "0 of 4 going" in it } }).assertExists()
        press(PLAN_POST_TAG)
        waitForNo(PLAN_NEW_SHEET_TAG)
        val posted = runBlocking { api.myPlans() }.hosting.single()
        assertEquals(listOf("Morning run", 1, 4), listOf(posted.title, posted.purpose, posted.capacity))

        // Somebody wants to come: their own plans say so, and «come along» opens the chat with them.
        press(PLANS_MINE_TAG)
        waitForTag(PLAN_MINE_ROW_TAG + posted.id)
        press(PLAN_MINE_ROW_TAG + posted.id)
        val asker = SampleData.people.first().id
        waitForTag(PLAN_REQUEST_TAG + asker)
        press(PLAN_ACCEPT_TAG + asker)
        compose.waitUntil(10_000) { chats.isNotEmpty() }
        assertEquals(PlanRequestStatus.Accepted, runBlocking { api.planRequests(posted.id) }.requests.single().status)
        assertEquals(1, runBlocking { api.myPlans() }.hosting.single().going)
    }

    @Test
    fun whatWasWrittenIsThereAgainWhenThePhoneTookTheAppAway() {
        turnOn(api)
        val phone = StateRestorationTester(compose)
        phone.setContent { Page() }
        waitForTag(PLAN_NEW_TAG)
        writeWhat()
        // Another day, and one place more.
        val day = LocalDate.now(ZoneId.systemDefault()).plusDays(4)
        press(PLAN_DAY_TAG + day)
        compose.onNodeWithContentDescription("One more").performClick()
        compose.waitForIdle()

        phone.emulateSavedInstanceStateRestore()
        waitForTag(PLAN_NEW_SHEET_TAG)
        // In the same step, as it was left; and what was written before it is there too.
        compose.onNodeWithTag(PLAN_DAY_TAG + day).assertIsSelected()
        compose.onNode(hasContentDescription("Back") and hasAnyAncestor(isDialog())).performClick()
        compose.waitForIdle()
        field(PLAN_TITLE_TAG).performScrollTo()
        compose.onNode(hasText("Morning run") and hasSetTextAction()).assertExists()
        inSheet("Sport").assertIsSelected()

        repeat(2) { press(PLAN_NEXT_TAG) }
        press(PLAN_POST_TAG)
        waitForNo(PLAN_NEW_SHEET_TAG)
        val posted = runBlocking { api.myPlans() }.hosting.single()
        assertEquals("Morning run" to 4, posted.title to posted.capacity)
        assertEquals(day, posted.startsAt.atZone(ZoneId.systemDefault()).toLocalDate())
    }

    @Test
    fun fromTheSafetyPageThePlanIsThereAgainWithWhatWasWritten() {
        turnOn(api)
        val plan = runBlocking { api.socialPlans(null, null) }.plans.first { it.canAsk }
        compose.setContent {
            val holder = rememberSaveableStateHolder()
            if (safety) Text("How to meet safely") else holder.SaveableStateProvider("social") { Page() }
        }
        waitForTag(PLAN_ROW_TAG + plan.id)
        press(PLAN_ROW_TAG + plan.id)
        waitForTag(PLAN_SHEET_TAG)
        field(PLAN_MESSAGE_TAG).performScrollTo().performTextInput("I have boots.")
        press(PLAN_SAFETY_TAG)
        compose.waitUntil(10_000) { safety }
        compose.waitForIdle()
        compose.onNodeWithText("How to meet safely").assertExists()

        safety = false
        waitForTag(PLAN_SHEET_TAG)
        compose.onNode(hasText("I have boots.") and hasSetTextAction()).assertExists()
        press(PLAN_ASK_TAG)
        compose.waitUntil(10_000) { api.planAsks[plan.id] == PlanRequestStatus.Pending }
        compose.waitForIdle()
        // Asked: only taking it back is left to do.
        compose.onNodeWithTag(PLAN_ASK_TAG).assertDoesNotExist()
        compose.onNodeWithTag(PLAN_WITHDRAW_TAG).assertExists()
    }

    /** The whole route on the app's own graph, opened at [start]; answers its server. */
    private fun route(start: SocialStart): SampleApi {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("en")
        val graph = app.graph
        val server = graph.api as SampleApi
        turnOn(server)
        graph.config.start()
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalAppGraph provides graph, LocalAppName provides AppBrand.appName, LocalIoDispatcher provides Dispatchers.Main, LocalRemoteImages provides false) {
                    SocialRoute(onBack = {}, onOpenChat = { chats += it }, start = start)
                }
            }
        }
        return server
    }

    /** Blocked where they are opened: they are gone from here, it is said, and the server knows. */
    @Test
    fun whoeverIsBlockedIsGoneAndItIsSaid() {
        val server = route(SocialStart.People)
        val person = SampleData.people.first()
        waitForTag(ROW_TAG_PREFIX + person.id)
        press(ROW_TAG_PREFIX + person.id)
        compose.onNode(hasContentDescription("More") and hasClickAction()).performClick()
        compose.waitForIdle()
        compose.onNode(hasText("Block") and hasClickAction()).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Block ${isolate(person.name)}?").assertExists()
        compose.onNode(hasText("Block") and hasClickAction()).performClick()
        waitForNo(ROW_TAG_PREFIX + person.id)
        compose.onNodeWithText("You won’t see each other again.").assertExists()
        assertEquals(listOf(person.id), runBlocking { server.blocks() }.items.map { it.user.id })
    }

    /** The chat opens once the two were seen to meet, and not before. */
    @Test
    fun aWaveBackIsAMeetingAndThenAChat() {
        val server = route(SocialStart.Waves)
        val waver = SampleData.people[1]
        waitForTag(WAVE_TAG_PREFIX + waver.id)
        // The clock goes by hand: waiting until everything rests would be longer than the meeting is.
        compose.mainClock.autoAdvance = false
        press(WAVE_TAG_PREFIX + waver.id)
        compose.waitUntil(10_000) {
            compose.mainClock.advanceTimeByFrame()
            compose.onAllNodes(hasText("You both waved")).fetchSemanticsNodes().isNotEmpty()
        }
        compose.mainClock.advanceTimeBy(1_000)
        assertTrue("the chat waits for the meeting", chats.isEmpty())
        compose.mainClock.autoAdvance = true
        compose.waitUntil(10_000) { chats.isNotEmpty() }
        assertEquals(listOf(waver.id), server.socialWavesSent)
        compose.onNode(hasText("You both waved")).assertDoesNotExist()
        // Answered, they are no longer waiting here.
        compose.onNodeWithTag(ROW_TAG_PREFIX + waver.id).assertDoesNotExist()
    }
}
