package app.core.feature.support

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.brand.AppBrand
import app.core.feature.settings.HelpSheet
import app.core.feature.support.SupportTestApi.Companion.message
import app.core.feature.support.SupportTestApi.Companion.ticket
import app.core.model.CatalogEntry
import app.core.model.Id
import app.core.model.TicketAuthor
import app.core.model.TicketStatus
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
import java.time.Instant

/**
 * The support screens as drawn: the empty list and one with an unseen
 * answer, the new request sheet with the configuration's topics and the
 * safety line, the thread with the team under «{appName} team», a message
 * that failed, the closed state, the dot on Settings → Help; and in Persian,
 * right to left.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class SupportScreensTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()
    private val now: Instant = SupportTestApi.T0.plusSeconds(3_600)

    private val catalog = listOf(
        CatalogEntry("account", "Account"),
        CatalogEntry("billing", "Payments and subscriptions"),
        CatalogEntry("safety", "Safety"),
        CatalogEntry("other", "Something else"),
    )

    private val listActions = object : SupportListActions {
        override fun back() { calls += "back" }
        override fun open(ticketId: Id) { calls += "open:$ticketId" }
        override fun newRequest() { calls += "new" }
        override fun retry() { calls += "retry" }
        override fun loadMore() { calls += "more" }
    }

    private val threadActions = object : SupportThreadActions {
        override fun back() { calls += "back" }
        override fun send(text: String): Boolean { calls += "send:$text"; return true }
        override fun retry(clientId: String) { calls += "retry:$clientId" }
        override fun loadOlder() { calls += "older" }
        override fun reload() { calls += "reload" }
        override fun close() { calls += "close" }
        override fun newRequest(body: String) { calls += "new:$body" }
        override fun noticeShown(id: Long) {}
    }

    private fun showList(state: SupportListState, dark: Boolean = false) {
        compose.setContent {
            AppTheme(template = Templates.of(if (dark) Templates.NEON else Templates.WHITE)) {
                SupportScreen(state, catalog, listActions, now = now)
            }
        }
    }

    private fun showThread(state: SupportThreadState) {
        compose.setContent {
            AppTheme(template = Templates.White) { SupportThreadScreen(state, catalog, threadActions) }
        }
    }

    @Test
    fun anEmptyListSaysWhereTheAnswerComesAndOffersANewRequest() {
        showList(SupportListState(loaded = true))
        compose.onNodeWithText("No requests yet").assertIsDisplayed()
        compose.onNodeWithText("Write to us about anything. The answer comes here.").assertIsDisplayed()
        compose.onNodeWithText("New request").performClick()
        assertEquals(listOf("new"), calls)
    }

    @Test
    fun aRequestShowsItsTopicSubjectStateAndTheDotWhileAnAnswerIsUnseen() {
        showList(
            SupportListState(
                loaded = true,
                items = listOf(
                    ticket("t2", category = "billing", subject = "Plan", status = TicketStatus.Answered, unread = 1),
                    ticket("t1", category = "safety", status = TicketStatus.Closed),
                ),
            ),
            dark = true,
        )
        compose.onNodeWithText("Payments and subscriptions").assertIsDisplayed()
        compose.onNodeWithText("Plan").assertIsDisplayed()
        compose.onNodeWithText("Answered", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Safety").assertIsDisplayed()
        compose.onNodeWithText("Closed", substring = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("New answer", substring = true, useUnmergedTree = true).assertIsDisplayed()
        assertEquals("one dot, for the unread one", 1, compose.onAllNodes(androidx.compose.ui.test.hasContentDescription("New answer"), useUnmergedTree = true).fetchSemanticsNodes().size)
        compose.onNodeWithText("Plan").performClick()
        assertEquals(listOf("open:t2"), calls)
    }

    @Test
    fun aFailedFirstReadOffersToTryAgain() {
        showList(SupportListState(failed = true, offline = true))
        compose.onNodeWithText("You’re offline").assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry"), calls)
    }

    @Test
    fun theNewRequestSheetOffersTheTopicsInOrderAndSendsOnlyWithATopicAndAMessage() {
        var state by mutableStateOf(NewRequestState())
        compose.setContent {
            AppTheme(template = Templates.White) {
                NewRequestSheet(
                    state = state,
                    catalog = catalog,
                    onCategory = { state = state.copy(category = it) },
                    onSubject = { state = state.copy(subject = it) },
                    onBody = { state = state.copy(body = it) },
                    onSend = { calls += "send:${state.category}:${state.body}" },
                    onDismiss = { calls += "dismiss" },
                    onOpened = { calls += "opened:$it" },
                )
            }
        }
        compose.waitForIdle()
        for (entry in catalog) compose.onNodeWithText(entry.label).assertExists()
        compose.onNode(hasText("Send") and hasClickAction()).assertIsNotEnabled()
        compose.onNodeWithText("Safety").performClick()
        compose.onNodeWithText("To report someone, use Report on their profile or in your chat.").assertExists()
        compose.onNodeWithText("Account").performClick()
        assertTrue(compose.onAllNodesWithText("To report someone", substring = true).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithContentDescription("Tell us what happened.").performScrollTo().performTextInput("My plan is gone")
        compose.onNode(hasText("Send") and hasClickAction()).assertIsEnabled().performClick()
        assertEquals(listOf("send:account:My plan is gone"), calls)

        state = state.copy(error = NewRequestError.Limit)
        compose.waitForIdle()
        compose.onNodeWithText("You already have open requests. Reply there or close one.").assertExists()

        // Once it is with the team the sheet leaves, then their talk opens.
        calls.clear()
        state = state.copy(error = null, opened = "t9")
        compose.waitForIdle()
        assertEquals(listOf("dismiss", "opened:t9"), calls)
    }

    @Test
    fun theThreadShowsTheTeamUnderTheAppsNameAndAFailedMessageRetries() {
        showThread(
            SupportThreadState(
                ticket = ticket("t1", category = "billing", status = TicketStatus.Answered),
                messages = listOf(
                    message("m1", "I paid but the plan still shows free.", TicketAuthor.User),
                    message("m2", "Thanks, it is fixed now.", TicketAuthor.Staff),
                ),
                pending = listOf(PendingSupportMessage("c-1", "Still free", SupportTestApi.T0, failed = true)),
                loading = false,
            ),
        )
        compose.onNodeWithText("Payments and subscriptions").assertIsDisplayed()
        compose.onNodeWithText("Answered").assertIsDisplayed()
        compose.onNodeWithText("${AppBrand.appName} team").assertIsDisplayed()
        compose.onNodeWithText("Thanks, it is fixed now.").assertIsDisplayed()
        compose.onNodeWithText("Not sent. Tap to try again.").assertIsDisplayed()
        compose.onNodeWithText("Still free").performClick()
        assertEquals(listOf("retry:c-1"), calls)

        compose.onNodeWithContentDescription("Write a message").performTextInput("Thanks")
        compose.onNodeWithContentDescription("Send").performClick()
        assertEquals("send:Thanks", calls.last())

        compose.onNodeWithContentDescription("More options").performClick()
        compose.onNodeWithText("My problem is solved").performClick()
        compose.onNodeWithText("Close this request?").assertIsDisplayed()
        compose.onNodeWithText("Close it").performClick()
        assertEquals("close", calls.last())
    }

    @Test
    fun aClosedRequestTakesNoMessageAndOffersANewOne() {
        showThread(
            SupportThreadState(
                ticket = ticket("t1", status = TicketStatus.Closed, closedAt = SupportTestApi.T0),
                messages = listOf(message("m1", "Fixed now", TicketAuthor.Staff)),
                loading = false,
            ),
        )
        compose.onNodeWithText("This request is closed.").assertIsDisplayed()
        assertTrue(compose.onAllNodes(androidx.compose.ui.test.hasContentDescription("Write a message")).fetchSemanticsNodes().isEmpty())
        assertTrue("no menu to close it again", compose.onAllNodes(androidx.compose.ui.test.hasContentDescription("More options")).fetchSemanticsNodes().isEmpty())
        assertTrue("nothing kept, nothing said", compose.onAllNodesWithText("Your message wasn’t sent. It’s kept for a new request.").fetchSemanticsNodes().isEmpty())
        compose.onNodeWithText("Start a new request").performClick()
        assertEquals(listOf("new:"), calls)
    }

    @Test
    fun wordsAClosedRequestRefusedGoIntoTheNewRequest() {
        // Sent as the team closed it (409): the words wait, and the closed bar says so.
        showThread(
            SupportThreadState(
                ticket = ticket("t1", status = TicketStatus.Closed, closedAt = SupportTestApi.T0),
                messages = listOf(message("m1", "Fixed now", TicketAuthor.Staff)),
                loading = false,
                unsent = "One more thing about the refund",
            ),
        )
        compose.onNodeWithText("Your message wasn’t sent. It’s kept for a new request.").assertIsDisplayed()
        compose.onNodeWithText("Start a new request").performClick()
        assertEquals(listOf("new:One more thing about the refund"), calls)
    }

    @Test
    fun aDraftLeftInTheComposerWhenTheRequestClosesGoesIntoTheNewRequest() {
        // Closed by the team (realtime) while the person was typing: the composer gives way, the draft does not.
        var state by mutableStateOf(
            SupportThreadState(ticket = ticket("t1", status = TicketStatus.Answered), messages = listOf(message("m1", "Fixed now", TicketAuthor.Staff)), loading = false),
        )
        compose.setContent { AppTheme(template = Templates.White) { SupportThreadScreen(state, catalog, threadActions) } }
        compose.onNode(androidx.compose.ui.test.hasContentDescription("Write a message")).performTextInput("Still charged twice")
        state = state.copy(ticket = ticket("t1", status = TicketStatus.Closed, closedAt = SupportTestApi.T0))
        compose.waitForIdle()
        compose.onNodeWithText("Your message wasn’t sent. It’s kept for a new request.").assertIsDisplayed()
        compose.onNodeWithText("Start a new request").performClick()
        assertEquals(listOf("new:Still charged twice"), calls)
    }

    @Test
    fun aRequestThatIsNotThereSaysSoAndGoesBack() {
        showThread(SupportThreadState(loading = false, missing = true))
        compose.onNodeWithText("This request isn’t available.").assertIsDisplayed()
        compose.onNodeWithText("Back").performClick()
        assertEquals(listOf("back"), calls)
    }

    @Test
    fun helpOffersSupportFirstWithTheDotWhileAnAnswerIsUnseen() {
        var unread by mutableStateOf(true)
        compose.setContent {
            AppTheme(template = Templates.White) {
                HelpSheet(
                    supportEmail = "",
                    onDismiss = {},
                    onEmail = {},
                    onRate = {},
                    onUpdates = {},
                    supportUnread = unread,
                    onSupport = { calls += "support" },
                )
            }
        }
        compose.waitForIdle()
        compose.onNodeWithContentDescription("New answer", useUnmergedTree = true).assertExists()
        // The sheet slides away first, then the page opens.
        compose.onNodeWithText("Message support").performClick()
        compose.waitForIdle()
        assertEquals(listOf("support"), calls)
        unread = false
        compose.waitForIdle()
        assertTrue(compose.onAllNodes(androidx.compose.ui.test.hasContentDescription("New answer"), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun helpListsTheCommonQuestionsFirst() {
        var open by mutableStateOf(true)
        compose.setContent {
            AppTheme(template = Templates.White) {
                if (open) HelpSheet(
                    supportEmail = "",
                    onDismiss = { open = false },
                    onEmail = {},
                    onRate = {},
                    onUpdates = {},
                    onSupport = { calls += "support" },
                    onQuestions = { calls += "questions" },
                )
            }
        }
        // Either row closes the sheet, then opens its page.
        for (row in listOf("Common questions", "Message support")) {
            open = true
            compose.waitForIdle()
            compose.onNodeWithText(row).performClick()
            compose.waitForIdle()
            assertFalse("the sheet stays after $row", open)
        }
        assertEquals(listOf("questions", "support"), calls)
    }

    @Test
    @Config(qualifiers = "+fa")
    fun inPersianTheThreadIsRightToLeftAndTheTeamIsTheAppsTeam() {
        var direction: LayoutDirection? = null
        compose.setContent {
            AppTheme(template = Templates.Neon) {
                direction = LocalLayoutDirection.current
                SupportThreadScreen(
                    SupportThreadState(
                        ticket = ticket("t1", category = "billing", status = TicketStatus.Answered),
                        messages = listOf(message("m2", "درست شد.", TicketAuthor.Staff)),
                        loading = false,
                    ),
                    listOf(CatalogEntry("billing", "پرداخت و اشتراک")),
                    threadActions,
                )
            }
        }
        compose.waitForIdle()
        assertEquals(LayoutDirection.Rtl, direction)
        compose.onNodeWithText("پرداخت و اشتراک").assertIsDisplayed()
        compose.onNodeWithText("جواب داده شد").assertIsDisplayed()
        compose.onNodeWithText("تیم ${AppBrand.appName}").assertIsDisplayed()
        compose.onNodeWithContentDescription("یه پیام بنویس").assertExists()
    }

    @Test
    @Config(qualifiers = "+fa")
    fun inPersianThePersonsMessagesAreOnTheRightAndTheTeamsOnTheLeft() = sides(LayoutDirection.Rtl)

    @Test
    fun inEnglishThePersonsMessagesAreOnTheRightAndTheTeamsOnTheLeft() = sides(LayoutDirection.Ltr)

    /** The person's messages (sent and on their way) against the right edge, the team's against the left, in [direction]. */
    private fun sides(direction: LayoutDirection) {
        compose.setContent {
            CompositionLocalProvider(LocalLayoutDirection provides direction) {
                AppTheme(template = Templates.White) {
                    SupportThreadScreen(
                        SupportThreadState(
                            ticket = ticket("t1", category = "billing", status = TicketStatus.Answered),
                            messages = listOf(
                                message("m1", "Mine sent", TicketAuthor.User),
                                message("m2", "Team answer", TicketAuthor.Staff),
                            ),
                            pending = listOf(PendingSupportMessage("c-1", "Mine pending", SupportTestApi.T0)),
                            loading = false,
                        ),
                        catalog,
                        threadActions,
                    )
                }
            }
        }
        compose.waitForIdle()
        val root = compose.onRoot().fetchSemanticsNode().boundsInRoot
        val gutter = with(compose.density) { Space.gutter.toPx() }
        for (body in listOf("Mine sent", "Mine pending")) {
            val b = compose.onNodeWithText(body).fetchSemanticsNode().boundsInRoot
            assertEquals("$body: against the right edge", root.right - gutter, b.right, 1f)
            assertTrue("$body: in the right half ($b)", b.left > root.center.x)
        }
        val team = compose.onNodeWithText("Team answer").fetchSemanticsNode().boundsInRoot
        assertEquals("the team's answer: against the left edge", root.left + gutter, team.left, 1f)
        assertTrue("the team's answer: in the left half ($team)", team.right < root.center.x)
    }
}
