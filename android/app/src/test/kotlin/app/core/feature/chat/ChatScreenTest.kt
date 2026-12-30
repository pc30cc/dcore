package app.core.feature.chat

import android.view.View
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.performCustomAccessibilityActionWithLabel
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.cache.SendState
import app.core.feature.card.ScreenTestData
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.NEGAR
import app.core.feature.chat.ChatTestData.callLine
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.minutesAgo
import app.core.feature.chat.ChatTestData.peer
import app.core.feature.chat.ChatTestData.row
import app.core.feature.poem.Couplet
import app.core.feature.poem.PoetCouplet
import app.core.media.LocalRemoteImages
import app.core.media.VoicePlayback
import app.core.model.CallKind
import app.core.model.CallOutcome
import app.core.model.CallsAllowed
import app.core.model.Conversation
import app.core.model.ConversationState
import app.core.model.MessageCaution
import app.core.model.MessageKind
import app.core.model.ReportReason
import app.core.realtime.RealtimeHealth
import app.core.sync.ChatMessage
import app.core.ui.components.BubbleTicks
import app.core.ui.components.ticksTag
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs
import java.time.LocalDate
import java.util.Locale
import androidx.compose.runtime.setValue
import androidx.compose.runtime.getValue

/** Every state of a thread: loading, failed, gone, ended, sending, failed sends, marks, typing, actions, safety. */
@OptIn(androidx.compose.ui.test.ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ChatScreenTest {

    @get:Rule val compose = createComposeRule()

    private class Recorder : ChatActions {
        val calls = mutableListOf<String>()
        override fun back() { calls += "back" }
        override fun send(text: String): Boolean { calls += "send:$text"; return true }
        override fun typed() { if (calls.lastOrNull() != "typed") calls += "typed" }
        override fun retry(message: ChatMessage) { calls += "retry:${message.localId}" }
        override fun delete(message: ChatMessage) { calls += "delete:${message.localId}" }
        override fun sendAnyway(message: ChatMessage) { calls += "sendAnyway:${message.localId}" }
        override fun react(message: ChatMessage, emoji: String, current: String?) { calls += "react:${message.serverId}:$emoji:$current" }
        override fun unsend(message: ChatMessage) { calls += "unsend:${message.serverId}" }
        override fun copied() { calls += "copied" }
        override fun nearTop(shownRows: Int) {}
        override fun retryOlder() { calls += "retryOlder" }
        override fun reload() { calls += "reload" }
        override fun openProfile() { calls += "profile" }
        override fun closeProfile() { calls += "closeProfile" }
        override fun setMuted(muted: Boolean) { calls += "muted:$muted" }
        override fun unmatch() { calls += "unmatch" }
        override fun block() { calls += "block" }
        override fun report(reason: ReportReason, details: String?, block: Boolean, message: ChatMessage?) {
            calls += "report:${reason.wire}:$block:${message?.serverId}"
        }
        override fun reportPhoto(photoId: String, reason: ReportReason, details: String?, block: Boolean) {
            calls += "reportPhoto:$photoId:${reason.wire}:$block"
        }
        val noticesShown = mutableListOf<Long>()
        override fun noticeShown(id: Long) { noticesShown += id }
        override fun startRecording(): Boolean { calls += "startRecording"; return true }
        override fun finishRecording() { calls += "finishRecording" }
        override fun cancelRecording() { calls += "cancelRecording" }
        override fun togglePlay(message: ChatMessage) { calls += "togglePlay:${message.localId}" }
        override fun hideCaution(message: ChatMessage) { calls += "hideCaution:${message.serverId}" }
    }

    private val actions = Recorder()


    private fun show(state: ChatUiState, dark: Boolean = false) {
        compose.setContent {
            AppTheme(template = Templates.of(if (dark) Templates.NEON else Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
    }

    private fun thread(
        rows: List<ChatMessage>,
        marks: List<ChatMessage> = emptyList(),
        conversation: Conversation = conversation(peerReadId = "101", peerDeliveredId = "102"),
        readReceipts: Boolean = true,
        atTop: Boolean = true,
    ) = ChatUiState(
        me = ME,
        conversation = conversation,
        items = buildTranscript(rows, marks, conversation, readReceipts, atTop, ME, ChatTestData.zone),
        loading = false,
        moreOlder = !atTop,
        connection = RealtimeHealth.CONNECTED,
        ended = conversation.state == ConversationState.Ended,
    )

    /** A bubble TalkBack reads as [start] … [end]: who and what first, its state last. */
    private fun bubble(start: String, end: String = "") = SemanticsMatcher("bubble \"$start…$end\"") { node ->
        node.config.getOrNull(SemanticsProperties.ContentDescription)?.any { it.startsWith(start) && it.endsWith(end) } == true
    }

    @Test
    fun theFirstReadIsASkeletonWithALabel() {
        show(ChatUiState(me = ME, conversation = conversation(), loading = true))
        compose.onNodeWithContentDescription("Loading messages").assertIsDisplayed()
        compose.onNodeWithText("Negar").assertIsDisplayed()
    }

    @Test
    fun aFailedFirstReadOfflineSaysSoAndTriesAgain() {
        show(ChatUiState(me = ME, conversation = conversation(), loading = false, loadFailed = true, offline = true))
        compose.onNodeWithText("You’re offline.").assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("reload"), actions.calls)
    }

    @Test
    fun aGoneConversationHasNoComposerAndLeadsBack() {
        show(ChatUiState(me = ME, loading = false, gone = true))
        compose.onNodeWithText("This conversation isn’t available").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNodeWithText("Back").performClick()
        assertEquals(listOf("back"), actions.calls)
    }

    @Test
    fun anEndedConversationIsReadOnly() {
        show(thread(listOf(row(1, mine = false, body = "Bye")), conversation = conversation(state = ConversationState.Ended)))
        compose.onNodeWithText("Bye").assertIsDisplayed()
        compose.onNodeWithText("This conversation has ended").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
    }

    /** A thread whose newest [count] messages of theirs waited unread when it was opened. */
    private fun unreadThread(count: Int): ChatUiState {
        val read = (1L..3L).map { row(it, mine = false, body = "Read $it") }
        val rows = (read + (1L..count).map { row(3 + it, mine = false, body = "New $it") }).reversed()
        return thread(rows).let { it.copy(items = withUnread(it.items, UnreadAtOpen(count, after = 3), ChatTestData.zone)) }
    }

    @Test
    fun aThreadOpensWhereALongUnreadBegins() {
        show(unreadThread(40))
        compose.waitForIdle()
        compose.onNodeWithText("40 unread").assertIsDisplayed()
        compose.onNode(bubble("Read 3")).assertIsDisplayed()
        compose.onNode(bubble("New 1,")).assertIsDisplayed()
        compose.onNode(bubble("New 40")).assertDoesNotExist()
        // The way down says how many wait there.
        compose.onNodeWithContentDescription("Go to the newest message").performClick()
        compose.waitForIdle()
        compose.onNode(bubble("New 40")).assertIsDisplayed()
        compose.onNodeWithContentDescription("Go to the newest message").assertDoesNotExist()
    }

    @Test
    fun aFewUnreadAreAllThereAtTheNewest() {
        show(unreadThread(2))
        compose.onNodeWithText("2 unread").assertIsDisplayed()
        compose.onNode(bubble("New 2")).assertIsDisplayed()
        compose.onNodeWithContentDescription("Go to the newest message").assertDoesNotExist()
    }

    /** An ended thread, with the call buttons another feature adds to the bar. */
    private fun showEnded(state: ChatUiState = thread(listOf(row(1, mine = false, body = "Bye")), conversation = conversation(state = ConversationState.Ended))) {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(
                    LocalRemoteImages provides false,
                    LocalChatHeaderActions provides { Box(Modifier.testTag(CALLS_TAG)) },
                ) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
    }

    @Test
    fun anEndedConversationsMenuOffersOnlyReportAndBlock() {
        showEnded()
        compose.onNodeWithTag(CALLS_TAG).assertDoesNotExist()
        compose.onNodeWithContentDescription("More options").performClick()
        val report = compose.onNodeWithText("Report").assertIsDisplayed().getBoundsInRoot()
        val block = compose.onNodeWithText("Block").assertIsDisplayed().getBoundsInRoot()
        assertTrue("report, then block", report.top < block.top)
        for (gone in listOf("View profile", "Mute notifications", "Unmute notifications", "Date safety", "Unmatch")) {
            compose.onNodeWithText(gone).assertDoesNotExist()
        }
    }

    @Test
    fun aLiveConversationsMenuIsUnchanged() {
        showEnded(thread(listOf(row(1, mine = false, body = "Hey"))))
        compose.onNodeWithTag(CALLS_TAG).assertExists()
        compose.onNodeWithContentDescription("More options").performClick()
        val tops = listOf("View profile", "Mute notifications", "Date safety", "Report", "Block", "Unmatch").map { text ->
            compose.onNodeWithText(text).assertIsDisplayed().getBoundsInRoot().top
        }
        assertEquals(tops.sorted(), tops)
    }

    @Test
    fun anEndedConversationIsReportedWithItsRecentMessages() {
        showEnded()
        compose.onNodeWithContentDescription("More options").performClick()
        compose.onNodeWithText("Report").performClick()
        compose.onNodeWithText("Their recent messages go with the report, so the team can check.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Harassment or bullying").performScrollTo().performClick()
        compose.onNodeWithText("Send report").performScrollTo().performClick()
        assertEquals(listOf("report:harassment:true:null"), actions.calls)
    }

    @Test
    fun anEndedConversationCanBeBlockedAfterAConfirmation() {
        showEnded()
        compose.onNodeWithContentDescription("More options").performClick()
        compose.onNodeWithText("Block").performClick()
        compose.onNodeWithText("Block \u2068Negar\u2069?").assertIsDisplayed()
        compose.onNodeWithText("Block").performClick()
        assertEquals(listOf("block"), actions.calls)
    }

    @Test
    fun aGoneConversationHasNoMenu() {
        val ended = conversation(state = ConversationState.Ended)
        showEnded(ChatUiState(me = ME, conversation = ended, loading = false, gone = true, ended = true))
        compose.onNodeWithText("This conversation isn’t available").assertIsDisplayed()
        compose.onNodeWithContentDescription("More options").assertDoesNotExist()
        compose.onNodeWithTag(CALLS_TAG).assertDoesNotExist()
    }

    @Test
    fun theThreadOpensWithItsIntroductionAndDaySeparators() {
        show(
            thread(
                listOf(
                    row(3, mine = false, body = "Good morning", at = minutesAgo(5)),
                    row(2, mine = true, body = "Hi Negar", at = minutesAgo(60 * 24)),
                ),
            ),
        )
        compose.onNodeWithText("You matched 3 days ago").assertIsDisplayed()
        compose.onNodeWithText("Yesterday").assertIsDisplayed()
        compose.onNodeWithText("Today").assertIsDisplayed()
        compose.onNodeWithText("Good morning").assertIsDisplayed()
    }

    private val couplet = PoetCouplet("Hafez", Couplet("The first half", "The second half"))

    /** It greets the two in an empty thread, stays over their first line, and is neither where it was not read nor in a thread with somebody not matched. */
    @Test
    fun theCoupletOfTheTwoIsAtTheHeadOfTheirThread() {
        var state by mutableStateOf(thread(emptyList()).copy(couplet = couplet))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        val title = "A couplet for you two"
        compose.onNodeWithText("You matched 3 days ago").assertIsDisplayed()
        compose.onNodeWithText(title).assertIsDisplayed()
        compose.onNodeWithText("Hafez").assertIsDisplayed()

        state = thread(listOf(row(2, mine = true, body = "Hi Negar", at = minutesAgo(5)))).copy(couplet = couplet)
        compose.waitForIdle()
        val head = compose.onNodeWithText(title).assertIsDisplayed().getBoundsInRoot()
        assertTrue("under the day they matched", head.top > compose.onNodeWithText("You matched 3 days ago").getBoundsInRoot().bottom)
        assertTrue("over the first line", head.bottom < compose.onNodeWithText("Hi Negar").getBoundsInRoot().top)

        state = state.copy(couplet = null)
        compose.waitForIdle()
        compose.onNodeWithText(title).assertDoesNotExist()
    }

    @Test
    fun theFirstLineOfANewDayComesIntoViewWhenTheReaderWasAtTheNewest() {
        // A long yesterday, read down to its newest line.
        val yesterday = (40 downTo 1).map { n ->
            row(n.toLong(), mine = n % 2 == 0, body = "Yesterday $n", at = minutesAgo(60L * 24 + 41 - n))
        }
        var state by mutableStateOf(thread(yesterday))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        compose.onNodeWithText("Yesterday 40").assertIsDisplayed()

        // Today's first line from the other person: it brings its own "Today" separator,
        // so the line that was newest is two rows up. The thread still follows it.
        state = thread(listOf(row(41, mine = false, body = "Good morning", at = minutesAgo(1))) + yesterday)
        compose.waitForIdle()
        compose.onNodeWithText("Good morning").assertIsDisplayed()
        compose.onNodeWithText("Today").assertIsDisplayed()
        compose.onNodeWithContentDescription("Go to the newest message").assertDoesNotExist()
    }

    @Test
    fun ownMessagesSaySendingSentDeliveredAndReadToTalkBack() {
        show(
            thread(
                listOf(
                    row(104, mine = true, body = "Fourth", state = SendState.PENDING, at = minutesAgo(1)),
                    row(103, mine = true, body = "Third", at = minutesAgo(2)),
                    row(102, mine = true, body = "Second", at = minutesAgo(3)),
                    row(101, mine = true, body = "First", at = minutesAgo(4)),
                ),
            ),
        )
        compose.onNode(bubble("You, Fourth", ", Sending")).assertIsDisplayed()
        compose.onNode(bubble("You, Third", ", Sent")).assertIsDisplayed()
        compose.onNode(bubble("You, Second", ", Delivered")).assertIsDisplayed()
        compose.onNode(bubble("You, First", ", Seen")).assertIsDisplayed()
    }

    /** How many of the node [tag]'s pixels are within a few levels of [color]. */
    private fun pixelsNear(tag: String, color: androidx.compose.ui.graphics.Color): Int {
        val image = compose.onNodeWithTag(tag, useUnmergedTree = true).captureToImage().asAndroidBitmap()
        val (r, g, b) = Triple((color.red * 255).toInt(), (color.green * 255).toInt(), (color.blue * 255).toInt())
        var count = 0
        for (y in 0 until image.height) for (x in 0 until image.width) {
            val p = image.getPixel(x, y)
            if (abs(android.graphics.Color.red(p) - r) + abs(android.graphics.Color.green(p) - g) + abs(android.graphics.Color.blue(p) - b) < 24) count++
        }
        return count
    }

    @Test
    fun everyOwnMessageCarriesItsTimeAndHowFarItGotInTicks() {
        // First was read, Second (the newest of yours) only delivered; TalkBack reads each one's state.
        val rows = listOf(row(102, mine = true, body = "Second", at = minutesAgo(3)), row(101, mine = true, body = "First", at = minutesAgo(4)))
        var state by mutableStateOf(thread(rows, conversation = conversation(peerReadId = "101", peerDeliveredId = "102")))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        fun ticks(which: BubbleTicks, count: Int) =
            compose.onAllNodesWithTag(ticksTag(which), useUnmergedTree = true).assertCountEquals(count)
        ticks(BubbleTicks.Read, 1)
        ticks(BubbleTicks.Delivered, 1)
        compose.onNodeWithTag(metaTag(Delivery.Delivered), useUnmergedTree = true).assertIsDisplayed()
        compose.onNode(bubble("You, First", ", Seen")).assertIsDisplayed()

        // Once the newest is read, both are.
        state = thread(rows, conversation = conversation(peerReadId = "102", peerDeliveredId = "102"))
        compose.waitForIdle()
        ticks(BubbleTicks.Read, 2)
        ticks(BubbleTicks.Delivered, 0)
    }

    @Test
    fun withoutReadReceiptsNothingReadsAsRead() {
        show(thread(listOf(row(102, mine = true, body = "Second"), row(101, mine = true, body = "First")), readReceipts = false))
        compose.onNode(bubble("You, First", ", Delivered")).assertIsDisplayed()
        compose.onNode(bubble("You, First", ", Seen")).assertDoesNotExist()
    }

    @Test
    fun aFailedSendIsMarkedAndOffersRetryEditAndDelete() {
        show(thread(listOf(row(7, mine = true, body = "Lost one", state = SendState.FAILED, errorCode = "network"))))
        compose.onNodeWithText("Not sent. Tap for options.").assertIsDisplayed().performClick()
        compose.onNodeWithText("Try again").assertIsDisplayed()
        compose.onNodeWithText("Edit").assertIsDisplayed()
        compose.onNodeWithText("Delete").assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry:local-7"), actions.calls)
    }

    @Test
    fun aRefusedMessageCannotBeRetriedOnlyEditedOrDeleted() {
        show(thread(listOf(row(8, mine = true, body = "Not allowed", state = SendState.FAILED, errorCode = "message_refused"))))
        compose.onNodeWithText("Not sent: this message goes against the community guidelines.").performClick()
        compose.onNodeWithText("Try again").assertDoesNotExist()
        compose.onNodeWithText("Delete").performClick()
        assertEquals(listOf("delete:local-8"), actions.calls)
    }

    @Test
    fun theServersAreYouSureAsksBeforeSending() {
        val waiting = row(9, mine = true, body = "Send me the money", state = SendState.CONFIRM, errorCode = "money")
        show(thread(listOf(waiting)).copy(confirm = waiting))
        compose.onNodeWithText("Before you send").assertIsDisplayed()
        compose.onNodeWithText("Messages about money are a common way people get scammed. Never send money to someone you haven't met.").assertIsDisplayed()
        compose.onNodeWithText("Send anyway").performClick()
        assertEquals(listOf("sendAnyway:local-9"), actions.calls)
    }

    @Test
    fun aLongPressOnTheirMessageReactsCopiesOrReports() {
        show(thread(listOf(row(50, mine = false, body = "Look at this view"))))
        compose.onNode(bubble("Look at this view")).performTouchInput { longClick() }
        compose.onNodeWithContentDescription("React with ❤️").assertIsDisplayed()
        compose.onNodeWithText("Copy").assertIsDisplayed()
        compose.onNodeWithText("Unsend").assertDoesNotExist()
        compose.onNodeWithContentDescription("React with ❤️").performClick()
        assertEquals(listOf("react:50:❤️:null"), actions.calls)

        compose.onNode(bubble("Look at this view")).performTouchInput { longClick() }
        compose.onNodeWithText("Report message").performClick()
        compose.onNodeWithText("Report \u2068Negar\u2069").assertIsDisplayed()
        compose.onNodeWithText("The message you picked goes with the report.").assertIsDisplayed()
        compose.onNodeWithText("Send report").assertIsNotEnabled()
        compose.onNodeWithText("Harassment or bullying").performClick()
        compose.onNodeWithText("Send report").assertIsEnabled().performClick()
        assertEquals("report:harassment:true:50", actions.calls.last())
    }

    @Test
    fun aMessageOfAnEndedConversationCanStillBeReported() {
        show(thread(listOf(row(51, mine = false, body = "Nasty words")), conversation = conversation(state = ConversationState.Ended)))
        compose.onNode(bubble("Nasty words")).performTouchInput { longClick() }
        compose.onNodeWithContentDescription("React with ❤️").assertDoesNotExist()
        compose.onNodeWithText("Copy").assertIsDisplayed()
        compose.onNodeWithText("Report message").performClick()
        compose.onNodeWithText("The message you picked goes with the report.").assertIsDisplayed()
        compose.onNodeWithText("Harassment or bullying").performClick()
        compose.onNodeWithText("Send report").assertIsEnabled().performClick()
        assertEquals("report:harassment:true:51", actions.calls.last())
    }

    @Test
    fun ownMessagesCanBeUnsentAfterAConfirmation() {
        show(thread(listOf(row(60, mine = true, body = "Oops"))))
        compose.onNode(bubble("You, Oops")).performTouchInput { longClick() }
        compose.onNodeWithText("Report message").assertDoesNotExist()
        compose.onNodeWithText("Unsend").performClick()
        compose.onNodeWithText("Unsend this message?").assertIsDisplayed()
        compose.onNodeWithText("Unsend").performClick()
        assertEquals(listOf("unsend:60"), actions.calls)
    }

    @Test
    fun aMessageWithNothingToDoHasNoMenu() {
        show(thread(rows = listOf(row(70, mine = true, body = "Never mind")), marks = listOf(row(72, mine = true, kind = MessageKind.Unsend, body = null, refId = 70))))
        val gone = compose.onNode(bubble("You, You unsent this message")).fetchSemanticsNode().config
        assertNull(gone.getOrNull(SemanticsActions.OnLongClick))
        assertTrue(gone.getOrNull(SemanticsActions.CustomActions).orEmpty().isEmpty())
    }

    @Test
    fun unsentAndRemovedMessagesKeepNoText() {
        show(
            thread(
                rows = listOf(row(71, mine = false, body = "Something rude"), row(70, mine = true, body = "Never mind"), row(69, mine = false, body = "Taken back")),
                marks = listOf(
                    row(72, mine = true, kind = MessageKind.Unsend, body = null, refId = 70),
                    row(73, mine = false, kind = MessageKind.Unsend, body = null, refId = 69),
                    row(74, mine = false, kind = MessageKind.Unsend, body = null, refId = 71, sender = "zmoderation00"),
                ),
            ),
        )
        compose.onNodeWithText("You unsent this message").assertIsDisplayed()
        compose.onNodeWithText("This message was unsent").assertIsDisplayed()
        compose.onNodeWithText("This message was removed").assertIsDisplayed()
        compose.onNodeWithText("Never mind").assertDoesNotExist()
        compose.onNodeWithText("Something rude").assertDoesNotExist()
    }

    @Test
    fun reactionsShowUnderTheBubbleAndAreRead() {
        show(
            thread(
                rows = listOf(row(80, mine = false, body = "A photo from the trip")),
                marks = listOf(row(81, mine = true, kind = MessageKind.Reaction, body = "🔥", refId = 80)),
            ),
        )
        compose.onNodeWithText("🔥").assertIsDisplayed()
        compose.onNode(bubble("A photo from the trip", ", Reactions: 🔥")).assertIsDisplayed()
    }

    @Test
    fun typingShowsAsABubbleAndInTheHeader() {
        show(thread(listOf(row(1, mine = false, body = "Hey"))).copy(typing = true))
        compose.onNodeWithText("typing…").assertIsDisplayed()
        compose.onNodeWithContentDescription("\u2068Negar\u2069 is typing").assertIsDisplayed()
    }

    @Test
    fun typingThatStartsWhileTheNewestMessageIsReadComesIntoView() {
        val rows = (1..30L).map { id -> row(id, mine = id % 2 == 0L, body = "Line $id", at = minutesAgo(60 - id)) }.reversed()
        var state by mutableStateOf(thread(rows))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        compose.onNodeWithText("Line 30").assertIsDisplayed()
        // The reader is at the newest message when the other person starts typing.
        state = state.copy(typing = true)
        compose.waitForIdle()
        compose.onNodeWithContentDescription("\u2068Negar\u2069 is typing").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun withLargeTextTheBarGrowsAndOnlineIsWhole() {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(
                    LocalRemoteImages provides false,
                    androidx.compose.ui.platform.LocalDensity provides androidx.compose.ui.unit.Density(compose.density.density, fontScale = 1.5f),
                ) {
                    ChatScreen(thread(listOf(row(1, mine = false, body = "سلام")), conversation = conversation(peer = peer(online = true))), actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        // Each line drawn whole: what is on screen (clipped by the bar) is as tall as the text's own lines.
        for (text in listOf("آنلاین", "Negar")) {
            val node = compose.onNodeWithText(text, useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode()
            val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
            node.config[androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
            val needed = layouts.single().multiParagraph.height
            assertTrue("«$text»: ${node.boundsInRoot.height} px shown of $needed", node.boundsInRoot.height >= needed - 1f)
        }
    }

    @Test
    fun presenceIsShownOnlyWhenTheServerSentIt() {
        show(thread(listOf(row(1, mine = false, body = "Hey")), conversation = conversation(peer = peer(online = true))))
        compose.onNodeWithText("Online").assertIsDisplayed()
    }

    @Test
    fun noPresenceNoLine() {
        show(thread(listOf(row(1, mine = false, body = "Hey")), conversation = conversation(peer = peer(online = false))))
        compose.onNodeWithText("Online").assertDoesNotExist()
        compose.onNodeWithText("Active recently").assertDoesNotExist()
    }

    @Test
    fun theComposerSendsWhatWasTypedAndStartsAgainEmpty() {
        show(thread(listOf(row(1, mine = false, body = "Hey"))))
        compose.onNodeWithContentDescription("Send").assertIsNotEnabled()
        compose.onNode(hasSetTextAction()).performTextInput("Coffee on Friday?")
        compose.onNodeWithContentDescription("Send").assertIsEnabled().performClick()
        assertEquals(listOf("typed", "send:Coffee on Friday?"), actions.calls)
        compose.onNodeWithText("Coffee on Friday?").assertDoesNotExist()
    }

    @Test
    fun blockAndUnmatchAskFirstFromTheMenu() {
        show(thread(listOf(row(1, mine = false, body = "Hey"))))
        compose.onNodeWithContentDescription("More options").performClick()
        compose.onNodeWithText("Block").performClick()
        compose.onNodeWithText("Block \u2068Negar\u2069?").assertIsDisplayed()
        compose.onNodeWithText("Block").performClick()
        assertEquals(listOf("block"), actions.calls)

        compose.onNodeWithContentDescription("More options").performClick()
        compose.onNodeWithText("Unmatch").performClick()
        compose.onNodeWithText("Unmatch?").assertIsDisplayed()
        compose.onNodeWithText("Keep").performClick()
        assertEquals(listOf("block"), actions.calls)
    }

    @Test
    fun reportFromTheMenuSendsTheRecentMessagesAndBlocksByDefault() {
        show(thread(listOf(row(1, mine = false, body = "Hey"))))
        compose.onNodeWithContentDescription("More options").performClick()
        compose.onNodeWithText("Report").performClick()
        compose.onNodeWithText("Their recent messages go with the report, so the team can check.").assertIsDisplayed()
        compose.onNodeWithText("Fake profile").performClick()
        compose.onNodeWithText("Also block them").performClick()
        compose.onNodeWithText("Send report").performClick()
        assertEquals(listOf("report:fake:false:null"), actions.calls)
    }

    @Test
    fun harshWordsAskWhetherTheyBotheredAndReportWithHarassmentChosen() {
        show(thread(listOf(row(7, mine = false, body = "Hey", caution = MessageCaution.Harsh))))
        compose.onNodeWithTag("chat.caution.harsh").assertIsDisplayed()
        compose.onNodeWithText("Did this bother you?").assertIsDisplayed()
        compose.onNodeWithText("Report").performClick()
        // The reason is chosen already and the message goes with it; blocking stays on by default.
        compose.onNodeWithText("Send report").performClick()
        assertEquals(listOf("report:harassment:true:7"), actions.calls)
    }

    @Test
    fun aLikeNotesHarshWordsAreAskedAboutAndReportedWithTheNote() {
        show(thread(listOf(row(9, mine = false, body = "Ugly photo", kind = MessageKind.LikeNote, refId = 7001, caution = MessageCaution.Harsh))))
        compose.onNodeWithTag("chat.caution.harsh").assertIsDisplayed()
        compose.onNodeWithText("Did this bother you?").assertIsDisplayed()
        compose.onNodeWithText("Report").performClick()
        compose.onNodeWithText("Send report").performClick()
        assertEquals(listOf("report:harassment:true:9"), actions.calls)
    }

    @Test
    fun aWordOfCareIsPutAwayAndContactDetailsOfferNoReport() {
        show(thread(listOf(row(8, mine = false, body = "Hey", caution = MessageCaution.Contact))))
        compose.onNodeWithTag("chat.caution.contact").assertIsDisplayed()
        compose.onNodeWithText("Report").assertDoesNotExist()
        compose.onNodeWithText("Got it").performClick()
        assertEquals(listOf("hideCaution:8"), actions.calls)
    }

    @Test
    fun aCallLineSaysWhatHappenedFromThisSide() {
        show(
            thread(
                listOf(
                    row(92, mine = true, kind = MessageKind.Call, body = null, call = callLine(92, ME, CallOutcome.Declined, kind = CallKind.Video)),
                    row(91, mine = false, kind = MessageKind.Call, body = null, sender = NEGAR, call = callLine(91, NEGAR, CallOutcome.Missed)),
                    row(90, mine = true, kind = MessageKind.Call, body = null, call = callLine(90, ME, CallOutcome.Completed, seconds = 125)),
                ),
            ),
        )
        // One sentence each, from this side; the length in units, not "2:05".
        compose.onNode(hasContentDescription("Missed voice call, Incoming, ", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription("Voice call, 2 minutes, 5 seconds, Outgoing, ", substring = true)).assertIsDisplayed()
        // A declined call says it was a call, and which kind: the icon is not read.
        val declined = compose.onNodeWithTag("call.line.92").fetchSemanticsNode().config[SemanticsProperties.ContentDescription].single()
        assertTrue(declined, declined.startsWith("Video call, Declined, Outgoing, "))
        compose.onNode(hasContentDescription("2:05", substring = true)).assertDoesNotExist()
        compose.onNodeWithTag("call.line.90").assert(hasClickAction().not())
    }

    @Test
    fun aCallLineCallsBackWithItsKindWhileBothAllowCalls() {
        val back = mutableListOf<String>()
        var on by mutableStateOf(true)
        val rows = listOf(row(92, mine = false, kind = MessageKind.Call, body = null, sender = NEGAR, call = callLine(92, NEGAR, CallOutcome.Missed, kind = CallKind.Video)))
        var state by mutableStateOf(thread(rows, conversation = conversation(callsAllowed = CallsAllowed(me = true, peer = true))))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(
                    LocalRemoteImages provides false,
                    LocalChatCallBack provides { kind -> { conversation: Conversation -> back += "${conversation.id}:${kind.wire}" }.takeIf { on } },
                ) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        compose.onNodeWithTag("call.line.92").assert(hasClickAction()).performClick()
        assertEquals(listOf("${ChatTestData.CONVERSATION}:video"), back)

        // The panel has calls of this kind off: the line is only a record.
        on = false
        compose.onNodeWithTag("call.line.92").assert(hasClickAction().not())
        on = true
        compose.onNodeWithTag("call.line.92").assert(hasClickAction())

        // Calls switched off by one of them: the line is only a record.
        state = thread(rows, conversation = conversation(callsAllowed = CallsAllowed(me = true, peer = false)))
        compose.onNodeWithTag("call.line.92").assert(hasClickAction().not())
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun theCallBackButtonShowsOnlyWhileBothAllowCalls() {
        // An answered call of theirs: nothing else in it is drawn in the accent (the account's own stand on it).
        val rows = listOf(row(93, mine = false, kind = MessageKind.Call, body = null, sender = NEGAR, call = callLine(93, NEGAR, CallOutcome.Completed, seconds = 65)))
        var state by mutableStateOf(thread(rows, conversation = conversation(callsAllowed = CallsAllowed(me = true, peer = true))))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalChatCallBack provides { { } }) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        val accent = app.core.ui.theme.Templates.White.colors.primary
        val withButton = pixelsNear("call.line.93", accent)
        state = thread(rows, conversation = conversation(callsAllowed = CallsAllowed(me = true, peer = false)))
        compose.waitForIdle()
        val record = pixelsNear("call.line.93", accent)
        assertTrue("the call-back button's phone in the accent: $withButton px", withButton > 40)
        assertEquals("a record has no button", 0, record)
    }

    @Test
    fun theIntroDoesNotSayTheDayOfTheSeparatorUnderItAgain() {
        val matched = conversation(peerReadId = "101", peerDeliveredId = "102") // three days ago
        val day = matched.createdAt.atZone(ChatTestData.zone).toLocalDate()
        val clock = ChatClockText(Locale.US)
        val weekday = clock.weekday(day)
        show(thread(listOf(row(1, mine = false, body = "Hey", at = matched.createdAt.plusSeconds(600))), conversation = matched))
        compose.onNodeWithText("You matched 3 days ago").assertIsDisplayed()
        // The intro places that day: no separator names it again under it, and no date over it.
        compose.onAllNodesWithText(weekday).assertCountEquals(0)
        compose.onNodeWithText(clock.day(day, LocalDate.now(ChatTestData.zone))).assertDoesNotExist()
    }

    @Test
    fun anEmptyThreadSaysOnlyWhenTheyMatched() {
        show(thread(emptyList()))
        compose.onNodeWithText("You matched 3 days ago").assertIsDisplayed()
        compose.onNodeWithText("Say something about their profile", substring = true).assertDoesNotExist()
    }

    @Test
    fun theIntroCountsTheDaysSinceTheMatchAndTheSeparatorNamesToday() {
        val matched = conversation(peerReadId = "101", peerDeliveredId = "102")
        show(thread(listOf(row(1, mine = false, body = "Hey", at = minutesAgo(1))), conversation = matched))
        compose.onNodeWithText("You matched 3 days ago").assertIsDisplayed()
        compose.onNodeWithText("Today").assertIsDisplayed()
    }

    @Test
    fun earlierMessagesThatFailedToLoadOfferAnotherTry() {
        show(thread(listOf(row(1, mine = false, body = "Hey")), atTop = false).copy(olderFailed = true))
        compose.onNodeWithText("Earlier messages didn’t load").assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retryOlder"), actions.calls)
    }

    @Test
    fun reconnectingIsAQuietLineOverTheThread() {
        show(thread(listOf(row(1, mine = false, body = "Hey"))).copy(connection = RealtimeHealth.DEGRADED))
        compose.onNodeWithText("Reconnecting…").assertIsDisplayed()
        compose.onNodeWithText("Hey").assertIsDisplayed()
    }

    @Test
    fun darkThemeDrawsTheSameThread() {
        show(thread(listOf(row(2, mine = true, body = "Mine"), row(1, mine = false, body = "Theirs"))), dark = true)
        compose.onNodeWithText("Mine").assertIsDisplayed()
        compose.onNodeWithText("Theirs").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun persianUsesPersianWordsAndDigits() {
        show(
            thread(
                listOf(
                    row(2, mine = false, kind = MessageKind.Call, body = null, call = callLine(2, NEGAR, CallOutcome.Completed, seconds = 125)),
                    row(1, mine = true, body = "سلام", at = minutesAgo(3)),
                ),
            ),
        )
        compose.onNodeWithText("امروز").assertIsDisplayed()
        compose.onNodeWithText("سلام").assertIsDisplayed()
        // Times and lengths in Persian digits: no ASCII digit is left in what TalkBack reads.
        val mine = compose.onNode(bubble("تو، سلام")).fetchSemanticsNode()
        val description = mine.config[SemanticsProperties.ContentDescription].single()
        assertTrue(description, description.none { it in '0'..'9' })
        assertTrue(description, description.any { it in '۰'..'۹' })
        compose.onNode(hasContentDescription("۲ دقیقه و ۵ ثانیه", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription("۲:۰۵", substring = true)).assertDoesNotExist()
    }

    @Test
    fun aDeliveredMessageWithoutReadReceiptsOffersThePlans() {
        val opened = mutableListOf<app.core.feature.paywall.PaywallRequest>()
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(
                    LocalRemoteImages provides false,
                    app.core.feature.paywall.LocalPaywall provides app.core.feature.paywall.PaywallLauncher { opened += it },
                ) {
                    ChatScreen(
                        thread(listOf(row(102, mine = true, body = "Second"), row(101, mine = true, body = "First")), readReceipts = false).copy(readReceiptsLocked = true),
                        actions,
                        messageMax = 2_000,
                        catalog = ScreenTestData.catalog,
                    )
                }
            }
        }
        // No line in the thread offers the plans; your newest message's ticks do.
        compose.onNodeWithText("See when it's read").assertDoesNotExist()
        compose.onNodeWithTag(metaTag(Delivery.Delivered), useUnmergedTree = true).performClick()
        assertEquals(listOf(app.core.feature.paywall.PaywallRequest.Plans(app.core.feature.paywall.PaywallEntry.READ_RECEIPTS)), opened)
    }

    @Test
    fun aSentMessageNewerThanTheDeliveredOneStillOffersThePlans() {
        val opened = mutableListOf<app.core.feature.paywall.PaywallRequest>()
        val items = thread(listOf(row(103, mine = true, body = "Third"), row(102, mine = true, body = "Second")), readReceipts = false).items
        assertTrue(offersReadReceipts(items))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(
                    LocalRemoteImages provides false,
                    app.core.feature.paywall.LocalPaywall provides app.core.feature.paywall.PaywallLauncher { opened += it },
                ) {
                    ChatScreen(
                        thread(listOf(row(103, mine = true, body = "Third"), row(102, mine = true, body = "Second")), readReceipts = false).copy(readReceiptsLocked = true),
                        actions,
                        messageMax = 2_000,
                        catalog = ScreenTestData.catalog,
                    )
                }
            }
        }
        // The other phone is off: the newest has one check, and that is the way to the plans.
        compose.onNodeWithTag(metaTag(Delivery.Sent), useUnmergedTree = true).performClick()
        assertEquals(listOf(app.core.feature.paywall.PaywallRequest.Plans(app.core.feature.paywall.PaywallEntry.READ_RECEIPTS)), opened)
    }

    private fun showVoice(state: ChatUiState, recording: RecordingState? = null, playback: VoicePlayback? = null) {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(
                        state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog,
                        canRecord = true, recording = recording, playback = playback,
                    )
                }
            }
        }
    }

    @Test
    fun anEmptyDraftOffersTheMicrophoneAndTypingTurnsItIntoSend() {
        showVoice(thread(listOf(row(100, mine = false))))
        compose.onNodeWithContentDescription("Record a voice message").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).performTextInput("hi")
        compose.onNodeWithContentDescription("Record a voice message").assertDoesNotExist()
        compose.onNodeWithContentDescription("Send").assertIsEnabled()
    }

    @Test
    fun aRecordingTakesTheComposersPlaceWithItsTimeAndIsSentOrThrownAway() {
        showVoice(thread(listOf(row(100, mine = false))), recording = RecordingState(elapsedMs = 7_400, level = 0.5f))
        compose.onNodeWithContentDescription("Recording, 0:07").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNodeWithContentDescription("Send voice message").performClick()
        compose.onNodeWithContentDescription("Delete recording").performClick()
        assertEquals(listOf("finishRecording", "cancelRecording"), actions.calls)
    }

    @Test
    fun aVoiceMessagePlaysPausesAndCountsWhatIsLeft() {
        val voice = row(100, mine = false, body = null, kind = MessageKind.Voice)
            .copy(media = app.core.model.MessageMedia(id = "1287390234923417850", mime = "audio/mp4", durationMs = 18_000))
        var playback by mutableStateOf<VoicePlayback?>(null)
        val state = thread(listOf(voice))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog, canRecord = true, playback = playback)
                }
            }
        }
        compose.onNodeWithContentDescription("Play").performClick()
        assertEquals(listOf("togglePlay:local-100"), actions.calls)
        compose.onAllNodesWithText("0:18", useUnmergedTree = true).assertCountEquals(1)

        playback = VoicePlayback("local-100", playing = true, loading = false, positionMs = 5_000, durationMs = 18_000)
        compose.onNodeWithContentDescription("Pause").assertIsDisplayed()
        compose.onAllNodesWithText("0:13", useUnmergedTree = true).assertCountEquals(1)
    }

    @Test
    fun theirLikeNoteQuotesTheAnswerOrPhotoOfYoursTheyLiked() {
        val own = app.core.model.OwnProfile(
            id = ME,
            photos = listOf(app.core.model.OwnPhoto(id = "7001", position = 0, url = "https://media.test/p/7001/1/320.webp")),
            prompts = listOf(
                app.core.model.OwnPrompt(promptId = 12, answer = "Sunday hikes"),
                app.core.model.OwnPrompt(promptId = 14, audioMs = 9_000, audioUrl = "https://media.test/a/14.m4a"),
            ),
        )
        val base = thread(
            listOf(
                row(1, mine = false, body = "Love this", kind = MessageKind.LikeNote, refId = 12),
                row(2, mine = false, body = null, kind = MessageKind.LikeNote, refId = 7001),
                // A voice answer is named, not quoted.
                row(4, mine = false, body = "", kind = MessageKind.LikeNote, refId = 14, at = minutesAgo(2)),
                row(3, mine = true, body = "Thanks!", at = minutesAgo(1)),
            ),
        )
        show(base.copy(items = withLikedQuotes(base.items, own)))
        compose.onNodeWithText("Sunday hikes").assertIsDisplayed()
        compose.onNode(bubble("Liked your answer: Sunday hikes: Love this")).assertExists()
        // A note with no words of its own says what was liked; the photo is beside it.
        compose.onNodeWithText("Liked your photo").assertIsDisplayed()
        compose.onNodeWithText("Liked your answer").assertIsDisplayed()
        // A blank note adds nothing after the label: only the answer's own bubble goes on after it.
        compose.onAllNodes(hasContentDescription("Liked your answer: ", substring = true)).assertCountEquals(1)
        compose.onAllNodesWithTag(LIKED_QUOTE_TAG, useUnmergedTree = true).assertCountEquals(2)
    }

    /** A live thread with the match's profile open over it. */
    private fun withProfile() = thread(listOf(row(1, mine = false, body = "Hey"))).copy(profile = ScreenTestData.negar)

    /** The app's windows, bottom to top: the order they were added in. */
    private fun windows(): List<View> {
        val global = Class.forName("android.view.WindowManagerGlobal")
        val instance = global.getMethod("getInstance").invoke(null)
        val views = global.getDeclaredField("mViews").apply { isAccessible = true }.get(instance) as List<*>
        return views.filterIsInstance<View>()
    }

    /** The place among [windows] of the window that holds [matcher]'s node. */
    private fun windowOf(matcher: SemanticsMatcher): Int {
        val root = compose.onNode(matcher).fetchSemanticsNode().root as ViewRootForTest
        return windows().indexOf(root.view.rootView).also { assertTrue("${matcher.description} is in no window", it >= 0) }
    }

    /** The profile's window: its first screen's photos. */
    private val profilePhotos = hasStateDescription("Photo 1 of 4") or hasStateDescription("Photo 2 of 4")

    @Test
    fun theMatchProfilesMoreOffersReportThePhotoAndBlockButNoMessage() {
        show(withProfile())
        compose.onNodeWithContentDescription("More").performClick()
        val report = compose.onAllNodesWithText("Report \u2068Negar\u2069").onLast().assertIsDisplayed().getBoundsInRoot()
        val photo = compose.onAllNodesWithText("Report this photo").onLast().assertIsDisplayed().getBoundsInRoot()
        val block = compose.onAllNodesWithText("Block").onLast().assertIsDisplayed().getBoundsInRoot()
        assertTrue("report, then the photo, then block", report.top < photo.top && photo.top < block.top)
        compose.onNodeWithText("Message them").assertDoesNotExist()
    }

    @Test
    fun fromTheMatchProfilesBarMoreOffersReportAndBlockOnly() {
        show(withProfile())
        compose.onNode(hasScrollAction() and hasAnyAncestor(isDialog())).performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 3000f) }
        compose.waitForIdle()
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report \u2068Negar\u2069").onLast().assertIsDisplayed()
        compose.onAllNodesWithText("Block").onLast().assertIsDisplayed()
        compose.onNodeWithText("Report this photo").assertDoesNotExist()
        compose.onNodeWithText("Message them").assertDoesNotExist()
    }

    @Test
    fun theMatchProfilesReportIsTheConversationsOwnAndItsNoticeShowsOverTheProfile() {
        var state by mutableStateOf(withProfile())
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report \u2068Negar\u2069").onLast().performClick()
        // The conversation's report: its recent messages go with it. Its sheet is over the profile.
        val note = hasText("Their recent messages go with the report, so the team can check.")
        compose.onNode(note).performScrollTo().assertIsDisplayed()
        assertTrue("the report sheet is over the profile", windowOf(note) > windowOf(profilePhotos))
        compose.onNodeWithText("Fake profile").performScrollTo().performClick()
        compose.onNodeWithText("Also block them").performScrollTo().performClick()
        compose.onNodeWithText("Send report").performScrollTo().performClick()
        assertEquals(listOf("report:fake:false:null"), actions.calls)

        // Sent without a block: the profile stays up and says so over itself.
        state = state.copy(notice = ChatNotice.Reported(1, blocked = false))
        compose.onNode(hasText("Report sent.") and hasAnyAncestor(isDialog())).assertIsDisplayed()
        assertEquals(windowOf(profilePhotos), windowOf(hasText("Report sent.")))
        compose.waitUntil(10_000) { actions.noticesShown == listOf(1L) }
    }

    @Test
    fun aNoticeWithTheProfileClosedShowsOnTheThread() {
        show(thread(listOf(row(1, mine = false, body = "Hey"))).copy(notice = ChatNotice.Reported(2, blocked = false)))
        compose.onNodeWithText("Report sent.").assertIsDisplayed()
        compose.waitUntil(10_000) { actions.noticesShown == listOf(2L) }
    }

    @Test
    fun thePhotoInViewIsReportedFromTheMatchProfileWithThePhotosNote() {
        show(withProfile())
        compose.onNode(hasStateDescription("Photo 1 of 4")).performCustomAccessibilityActionWithLabel("Next photo")
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report this photo").onLast().performClick()
        val note = hasText("The team checks this photo with your report.")
        compose.onNode(note).performScrollTo().assertIsDisplayed()
        assertTrue("the photo's report sheet is over the profile", windowOf(note) > windowOf(profilePhotos))
        compose.onNodeWithText("Their recent messages go with the report, so the team can check.").assertDoesNotExist()
        compose.onNodeWithText("Fake profile").performScrollTo().performClick()
        // Blocking stays ticked: the conversation is left once the report went through.
        compose.onNodeWithText("Send report").performScrollTo().performClick()
        assertEquals(listOf("reportPhoto:9002:fake:true"), actions.calls)
        compose.onNode(note).assertDoesNotExist()
    }

    @Test
    fun theMatchProfilesBlockIsTheChatsOwnOverTheProfile() {
        show(withProfile())
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Block").onLast().performClick()
        val title = hasText("Block \u2068Negar\u2069?")
        compose.onNode(title).assertIsDisplayed()
        compose.onNodeWithText("They won't be able to see you or write to you, and this conversation ends. They aren't told.").assertIsDisplayed()
        assertTrue("the block dialog is over the profile", windowOf(title) > windowOf(profilePhotos))
        compose.onAllNodesWithText("Block").onLast().performClick()
        assertEquals(listOf("block"), actions.calls)
        compose.onNode(title).assertDoesNotExist()
    }

    @Test
    fun aSheetOpenedFromTheMatchProfileIsStillOverItWhenTheActivityIsMadeAgain() {
        val restoration = StateRestorationTester(compose)
        restoration.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(withProfile(), actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report this photo").onLast().performClick()
        compose.waitForIdle()
        restoration.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        // Both windows are made again in one go: the sheet's still comes after the profile's.
        val note = hasText("The team checks this photo with your report.")
        compose.onNode(note).performScrollTo().assertIsDisplayed()
        assertTrue("the photo's report sheet is over the profile", windowOf(note) > windowOf(profilePhotos))
        compose.onNodeWithText("Fake profile").performScrollTo().performClick()
        compose.onNodeWithText("Send report").performScrollTo().performClick()
        assertEquals(listOf("reportPhoto:9001:fake:true"), actions.calls)
    }

    @Test
    fun theBlockDialogOpenedFromTheMatchProfileOutlivesTheActivityBeingMadeAgain() {
        val restoration = StateRestorationTester(compose)
        restoration.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(withProfile(), actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Block").onLast().performClick()
        compose.waitForIdle()
        restoration.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        val title = hasText("Block \u2068Negar\u2069?")
        compose.onNode(title).assertIsDisplayed()
        assertTrue("the block dialog is over the profile", windowOf(title) > windowOf(profilePhotos))
    }

    @Test
    fun aProfileOpenWhenTheConversationEndsKeepsReportThePhotoAndBlock() {
        val live = withProfile()
        var state by mutableStateOf(live)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
        compose.onNode(profilePhotos).assertExists()
        // The other person unmatched while the profile was up.
        state = live.copy(conversation = conversation(state = ConversationState.Ended), ended = true)
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report \u2068Negar\u2069").onLast().assertIsDisplayed()
        compose.onAllNodesWithText("Report this photo").onLast().performClick()
        compose.onNodeWithText("Fake profile").performScrollTo().performClick()
        compose.onNodeWithText("Send report").performScrollTo().performClick()
        assertEquals(listOf("reportPhoto:9001:fake:true"), actions.calls)
    }

    @Test
    fun anEndedConversationsProfileOffersReportThePhotoAndBlock() {
        show(thread(listOf(row(1, mine = false, body = "Bye")), conversation = conversation(state = ConversationState.Ended)).copy(profile = ScreenTestData.negar))
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report \u2068Negar\u2069").onLast().assertIsDisplayed()
        compose.onAllNodesWithText("Report this photo").onLast().assertIsDisplayed()
        compose.onAllNodesWithText("Block").onLast().performClick()
        val title = hasText("Block \u2068Negar\u2069?")
        assertTrue("the block dialog is over the profile", windowOf(title) > windowOf(profilePhotos))
        compose.onAllNodesWithText("Block").onLast().performClick()
        assertEquals(listOf("block"), actions.calls)
    }

    @Test
    fun aGoneConversationsProfileOffersNoReportOrBlock() {
        val ended = conversation(state = ConversationState.Ended)
        show(ChatUiState(me = ME, conversation = ended, loading = false, gone = true, ended = true, profile = ScreenTestData.negar))
        compose.onNode(profilePhotos).assertExists()
        compose.onNodeWithContentDescription("More").assertDoesNotExist()
    }

    private companion object {
        const val CALLS_TAG = "test.calls"
    }
}
