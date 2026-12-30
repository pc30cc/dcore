package app.core.feature.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.chat.ChatTestData.ELIF
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.NEGAR
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.minutesAgo
import app.core.feature.chat.ChatTestData.peer
import app.core.feature.chat.ChatTestData.wire
import app.core.media.LocalRemoteImages
import app.core.model.CallKind
import app.core.model.CallOutcome
import app.core.model.MessageKind
import app.core.realtime.RealtimeHealth
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Every state of the chat list: loading, empty, new matches, conversations, offline, no push. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ConversationsScreenTest {

    @get:Rule val compose = createComposeRule()

    private class Recorder : ConversationsActions {
        val calls = mutableListOf<String>()
        override fun open(conversationId: String) { calls += "open:$conversationId" }
        override fun openFirst(peer: String) { calls += "first:$peer" }
        override fun browse() { calls += "browse" }
        override fun refresh() { calls += "refresh" }
        override fun nearEnd() { calls += "end" }
        override fun dismissPushNotice() { calls += "dismissPush" }
        override fun openLikes() { calls += "likes" }
        override fun setMuted(conversation: app.core.model.Conversation, muted: Boolean) { calls += "muted:${conversation.id}:$muted" }
        override fun unmatch(conversation: app.core.model.Conversation) { calls += "unmatch:${conversation.id}" }
        override fun block(peer: String) { calls += "block:$peer" }
    }

    private val actions = Recorder()

    private fun show(state: ConversationsUiState, dark: Boolean = false) {
        compose.setContent {
            AppTheme(template = Templates.of(if (dark) Templates.NEON else Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ConversationsScreen(state, actions, today = LocalDate.now(ChatTestData.zone))
                }
            }
        }
    }

    private val newMatch = conversation(id = "2001", peer = peer(id = ELIF, name = "Elif", online = true))
    private val talking = conversation(
        id = "2002",
        peer = peer(),
        lastMessage = wire(5001, NEGAR, "Are you free on Friday?", at = minutesAgo(3)),
        unread = 3,
    )
    private val mineLast = conversation(
        id = "2003",
        peer = peer(id = "dsara77mq2kx9", name = "Sara", verified = false),
        lastMessage = wire(5002, ME, "See you there", at = minutesAgo(60 * 24)),
        muted = true,
    )

    private fun ready(vararg list: app.core.model.Conversation, typing: Set<String> = emptySet(), received: List<app.core.model.MessageRequest> = emptyList(), written: List<app.core.model.MessageRequest> = emptyList(), seen: Set<String> = emptySet()) =
        ConversationsUiState(
            me = ME,
            newMatches = list.filter { it.lastMessage == null },
            conversations = list.filter { it.lastMessage != null },
            typing = typing,
            firsts = app.core.sync.firstTalks(received, written),
            seenFirsts = seen,
            loading = false,
            connection = RealtimeHealth.CONNECTED,
        )

    @Test
    fun theFirstReadIsASkeletonWithALabel() {
        show(ConversationsUiState(loading = true))
        compose.onNodeWithContentDescription("Loading conversations").assertIsDisplayed()
    }

    @Test
    fun nothingYetSendsThePersonToDiscover() {
        show(ConversationsUiState(loading = false, me = ME))
        compose.onNodeWithText("No conversations yet").assertIsDisplayed()
        compose.onNodeWithText("Discover people").performClick()
        assertEquals(listOf("browse"), actions.calls)
        // No separate place for first messages: they are rows of the list.
        compose.onNodeWithContentDescription("Requests").assertDoesNotExist()
    }

    @Test
    fun aNewMatchWaitsInTheTrayOverTheChatsAndOpensItsThread() {
        show(ready(newMatch, talking))
        compose.onNodeWithText("New matches").assertIsDisplayed()
        // One place only: a match nobody has written to is not a row of the list too.
        compose.onAllNodes(hasContentDescription("Elif, Verified, Online, You matched", substring = true)).assertCountEquals(1)
        compose.onNode(hasContentDescription("Elif, Verified, Online, You matched", substring = true)).assertIsDisplayed().performClick()
        assertEquals("open:2001", actions.calls.last())
    }

    @Test
    fun withoutNewMatchesOrHiddenLikesThereIsNoTray() {
        show(ready(talking))
        compose.onNodeWithText("New matches").assertDoesNotExist()
    }

    @Test
    fun likesTheAccountCannotSeeOpenTheTrayAndLeadToLikes() {
        show(ready(newMatch, talking).copy(hiddenLikes = app.core.feature.likes.LikesTotal(7)))
        compose.onNode(hasContentDescription("7 people", substring = true)).assertIsDisplayed().performClick()
        assertEquals("likes", actions.calls.last())
    }

    @Test
    fun aConversationReadsItsNameUnreadCountPreviewAndTimeAsOneSentence() {
        show(ready(newMatch, talking, mineLast))
        compose.onNode(
            hasContentDescription("Negar, Verified, 3 unread, \u2068Are you free on Friday?\u2069", substring = true),
        ).assertIsDisplayed().performClick()
        assertEquals("open:2002", actions.calls.last())
        // The account's own last message, muted, read yesterday.
        compose.onNode(hasContentDescription("Sara, You: \u2068See you there\u2069, Yesterday, Muted")).assertIsDisplayed()
    }

    @Test
    fun aReadMessageFromThemSaysItIsTheViewersTurn() {
        show(ready(talking.copy(id = "2004", unread = 0), mineLast))
        // The row is one sentence for TalkBack (its pill is drawn, not a node of its own): the turn comes last.
        compose.onNode(
            hasContentDescription("Negar, Verified, \u2068Are you free on Friday?\u2069, ", substring = true) and
                hasContentDescription(", Your turn", substring = true),
        ).assertIsDisplayed()
        // The account's own last word: no turn.
        compose.onNode(hasContentDescription("Sara, You: \u2068See you there\u2069, Yesterday, Muted")).assertIsDisplayed()
    }

    @Test
    fun anUnreadMessageShowsItsCountNotTheTurn() {
        show(ready(talking, mineLast))
        compose.onNode(hasContentDescription("3 unread", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription("Your turn", substring = true)).assertDoesNotExist()
    }

    @Test
    fun whileTheyTypeTheTurnWaits() {
        val read = talking.copy(id = "2004", unread = 0)
        show(ready(read, typing = setOf(read.id)))
        compose.onNode(hasContentDescription("Negar", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription("Your turn", substring = true)).assertDoesNotExist()
    }

    @Test
    fun theirOwnLastMessageShowsHowFarItGot() {
        val last = wire(5002, ME, "See you there", at = minutesAgo(5))
        fun ticks(delivered: String?, read: String?) = ticksOf(conversation(id = "2003", peer = peer(), lastMessage = last).copy(peerDeliveredId = delivered, peerReadId = read), ME)
        assertEquals(app.core.ui.components.RowTicks.Sent, ticks(null, null))
        assertEquals(app.core.ui.components.RowTicks.Sent, ticks("5001", null))
        assertEquals(app.core.ui.components.RowTicks.Delivered, ticks("5002", "5001"))
        assertEquals(app.core.ui.components.RowTicks.Read, ticks("5002", "5002"))
        // Theirs carries none.
        assertEquals(null, ticksOf(talking, ME))
    }

    @Test
    fun theUnreadFilterKeepsOnlyWhatIsWaiting() {
        show(ready(talking, mineLast, written = listOf(first("9", "Dana", 1))))
        compose.onNode(hasText("Unread", substring = true)).performClick()
        compose.onNode(hasContentDescription("Negar, ", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription("Sara, ", substring = true)).assertDoesNotExist()
        compose.onNode(hasContentDescription("Dana, ", substring = true)).assertDoesNotExist()
        compose.onNode(hasText("All")).performClick()
        compose.onNode(hasContentDescription("Sara, ", substring = true)).assertIsDisplayed()
    }

    @Test
    fun theTurnFilterKeepsOnlyWhoWaitsForAnAnswer() {
        val answered = talking.copy(id = "2004", unread = 0)
        show(ready(answered, mineLast))
        compose.onNode(hasText("Your turn", substring = true)).performClick()
        compose.onNode(hasContentDescription("Negar, ", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription("Sara, ", substring = true)).assertDoesNotExist()
    }

    @Test
    fun aLongPressOffersWhatCanBeDoneWithAConversation() {
        show(ready(talking, mineLast))
        compose.onNode(hasContentDescription("Negar, ", substring = true)).performTouchInput { longClick() }
        compose.onNodeWithText("Report").assertIsDisplayed()
        compose.onNodeWithText("Block").assertIsDisplayed()
        compose.onNodeWithText("Unmatch").assertIsDisplayed()
        compose.onNodeWithText("Mute notifications").performClick()
        compose.waitForIdle()
        assertEquals("muted:2002:true", actions.calls.last())
        compose.onNodeWithText("Unmatch").assertDoesNotExist()
    }

    @Test
    fun theEndOfAMatchIsAskedBeforeItHappens() {
        show(ready(talking, mineLast))
        compose.onNode(hasContentDescription("Sara, ", substring = true)).performTouchInput { longClick() }
        // Sara's sounds are off already.
        compose.onNodeWithText("Unmute notifications").assertIsDisplayed()
        compose.onNodeWithText("Unmatch").performClick()
        compose.waitForIdle()
        assertTrue("asked first: ${actions.calls}", actions.calls.none { it.startsWith("unmatch") })
        compose.onNodeWithText("Unmatch?").assertIsDisplayed()
        compose.onNodeWithText("Unmatch").performClick()
        compose.waitForIdle()
        assertEquals("unmatch:2003", actions.calls.last())
    }

    @Test
    fun nothingUnreadSaysSo() {
        show(ready(mineLast))
        compose.onNode(hasText("Unread", substring = true)).performClick()
        compose.onNodeWithText("No unread messages").assertIsDisplayed()
    }

    @Test
    fun aCallAsTheLastLineReadsLikeTheThreadsCallLine() {
        fun call(id: String, caller: String, outcome: CallOutcome, seconds: Long) = app.core.model.Message(
            id = id, conversationId = id, senderId = caller, kind = MessageKind.Call, body = null, at = minutesAgo(5),
            call = ChatTestData.callLine(id.toLong(), caller, outcome, seconds),
        )
        show(
            ready(
                conversation(id = "2005", peer = peer(), lastMessage = call("2005", ME, CallOutcome.Completed, 125)),
                conversation(id = "2006", peer = peer(id = ELIF, name = "Elif"), lastMessage = call("2006", ELIF, CallOutcome.Missed, 0)),
                conversation(id = "2007", peer = peer(id = "emaximil7a2pq", name = "Maximilian"), lastMessage = call("2007", ME, CallOutcome.Declined, 0)),
            ),
        )
        // The same titles as the line in the thread, the length's units spelt out for TalkBack
        // (not "2 min, 5 sec" with a middle dot read out); no "You:" before a call.
        compose.onNode(hasContentDescription("Negar, Verified, Voice call, 2 minutes, 5 seconds, ", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription("Elif, Verified, Missed voice call, ", substring = true)).assertIsDisplayed()
        // "Declined" alone would not say a call happened.
        compose.onNode(hasContentDescription("Maximilian, Verified, Voice call, Declined, ", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription(" · ", substring = true)).assertDoesNotExist()
    }

    @Test
    fun aCallsPreviewNamesItsKindAndItsLengthInShortUnits() {
        fun call(outcome: CallOutcome, caller: String, seconds: Long, kind: CallKind = CallKind.Audio) = app.core.model.Message(
            id = "1", conversationId = "1", senderId = caller, kind = MessageKind.Call, body = null, at = minutesAgo(5),
            call = ChatTestData.callLine(1, caller, outcome, seconds, kind),
        )
        val shown = mutableMapOf<String, String?>()
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                shown["declined"] = previewText(call(CallOutcome.Declined, ME, 0), ME)
                shown["noAnswer"] = previewText(call(CallOutcome.Missed, ME, 0, CallKind.Video), ME)
                shown["failed"] = previewText(call(CallOutcome.Failed, NEGAR, 0), ME)
                shown["long"] = previewText(call(CallOutcome.Completed, ME, 754, CallKind.Video), ME)
                shown["longSpoken"] = previewText(call(CallOutcome.Completed, ME, 754, CallKind.Video), ME, spoken = true)
                shown["declinedSpoken"] = previewText(call(CallOutcome.Declined, ME, 0), ME, spoken = true)
            }
        }
        compose.waitForIdle()
        assertEquals("Voice call, Declined", shown["declined"])
        assertEquals("Video call, No answer", shown["noAnswer"])
        assertEquals("Voice call, Failed", shown["failed"])
        assertEquals("Video call, 12 min, 34 sec", shown["long"])
        assertEquals("Video call, 12 minutes, 34 seconds", shown["longSpoken"])
        assertEquals("Voice call, Declined", shown["declinedSpoken"])
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun aPersianCallsPreviewNamesItsKindToo() {
        val declined = app.core.model.Message(
            id = "1", conversationId = "1", senderId = ME, kind = MessageKind.Call, body = null, at = minutesAgo(5),
            call = ChatTestData.callLine(1, ME, CallOutcome.Declined, 0),
        )
        var shown: String? = null
        var spoken: String? = null
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                shown = previewText(declined, ME)
                spoken = previewText(declined, ME, spoken = true)
            }
        }
        compose.waitForIdle()
        assertEquals("تماس صوتی، رد شد", shown)
        assertEquals("تماس صوتی، رد شد", spoken)
    }

    @Test
    fun presenceShowsOnlyWhenTheServerSentIt() {
        // Elif shows she is online; Negar does not (the server leaves it out).
        show(ready(talking, conversation(id = "2004", peer = peer(id = ELIF, name = "Elif", online = true), lastMessage = wire(5003, ELIF, "Hi", at = minutesAgo(1)))))
        compose.onNode(hasContentDescription("Elif, Verified, Online", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription("Negar, Verified, 3 unread", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription("Negar, Verified, Online", substring = true)).assertDoesNotExist()
    }

    @Test
    fun halfAMessageOfTheirOwnWaitsInItsRow() {
        val state = ready(talking, mineLast).copy(drafts = mapOf("2002" to "Friday is", "2003" to "Shall we say\nsix?"))
        show(state)
        compose.onNode(hasContentDescription("Sara, Draft: \u2068Shall we say\u2069, ", substring = true)).assertIsDisplayed()
        compose.onNodeWithText("Draft:", useUnmergedTree = true).assertExists()
        // What she wrote since comes before what was not said yet.
        compose.onNode(hasContentDescription("Negar, Verified, 3 unread, \u2068Are you free on Friday?\u2069", substring = true)).assertIsDisplayed()
    }

    @Test
    fun typingReplacesThePreview() {
        show(ready(talking, typing = setOf("2002")))
        compose.onNode(hasContentDescription("Negar, Verified, 3 unread, typing…", substring = true)).assertIsDisplayed()
    }

    private fun first(id: String, name: String, minutes: Long) =
        app.core.model.MessageRequest(id, app.core.model.PeerSummary(id = "p$id", name = name), "Hello from $name", app.core.model.RequestStatus.Pending, minutesAgo(minutes))

    @Test
    fun firstMessagesAreRowsAmongTheChatsNewestFirst() {
        val state = ready(newMatch, talking, mineLast, received = listOf(first("1", "Lena", 1)), written = listOf(first("2", "Dana", 10)))
        // The new match is the tray's; the search finds it all the same.
        assertEquals(listOf("first:p1", "2002", "first:p2", "2003"), chatRows(state, "", ChatFilter.All).map { it.key })
        assertEquals(listOf("first:p1", "2002"), chatRows(state, "", ChatFilter.Unread).map { it.key })
        assertEquals(listOf("first:p2"), chatRows(state, "dan", ChatFilter.All).map { it.key })
        assertEquals(listOf("2001"), chatRows(state, "eli", ChatFilter.All, newMatches = true).map { it.key })
        show(state)
        // Theirs is unread; the account's own reads "You:".
        compose.onNode(hasContentDescription("Lena, 1 unread, \u2068Hello from Lena\u2069", substring = true)).assertIsDisplayed().performClick()
        assertEquals("first:p1", actions.calls.last())
        compose.onNode(hasContentDescription("Dana, You: \u2068Hello from Dana\u2069", substring = true)).assertIsDisplayed().performClick()
        assertEquals("first:p2", actions.calls.last())
    }

    @Test
    fun aPersonsFirstMessagesAreOneRowThatStopsCountingOnceSeen() {
        val lena = first("1", "Lena", 9).let { it.copy(texts = listOf(app.core.model.RequestText("11", "Are you there?", at = minutesAgo(2)))) }
        val one = ready(received = listOf(lena))
        assertEquals(listOf("first:p1"), chatRows(one, "", ChatFilter.Unread).map { it.key })
        val seen = setOf(app.core.sync.firstSeenKey("1"), app.core.sync.firstSeenKey("11"))
        assertTrue(chatRows(ready(received = listOf(lena), seen = seen), "", ChatFilter.Unread).isEmpty())
        show(one)
        compose.onNode(hasContentDescription("Lena, 2 unread, \u2068Are you there?\u2069", substring = true)).assertIsDisplayed()
    }

    @Test
    fun searchKeepsOnlyTheNamesThatMatch() {
        show(ready(talking, mineLast))
        compose.onNodeWithContentDescription("Search").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("sar")
        compose.onNode(hasContentDescription("Sara, ", substring = true)).assertIsDisplayed()
        compose.onNode(hasContentDescription("Negar, ", substring = true)).assertDoesNotExist()
    }

    @Test
    fun backClosesTheSearchFirstAndANameNobodyHasSaysSo() {
        var dispatcher: androidx.activity.OnBackPressedDispatcher? = null
        compose.setContent {
            dispatcher = androidx.activity.compose.LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ConversationsScreen(ready(talking, mineLast), actions, today = LocalDate.now(ChatTestData.zone))
                }
            }
        }
        assertEquals("nothing to close: Back is the tabs'", false, dispatcher!!.hasEnabledCallbacks())
        compose.onNodeWithContentDescription("Search").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("zzz")
        compose.onNodeWithText("No one by that name").assertIsDisplayed()
        compose.runOnUiThread { dispatcher!!.onBackPressed() }
        compose.waitForIdle()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNode(hasContentDescription("Negar, ", substring = true)).assertIsDisplayed()
        assertEquals(false, dispatcher!!.hasEnabledCallbacks())
    }

    @Test
    fun aNameNotReadYetKeepsThePagesComing() {
        show(ready(talking, mineLast))
        compose.onNodeWithContentDescription("Search").performClick()
        compose.waitForIdle()
        actions.calls.clear()
        // Nobody loaded by that name: the next page is asked for, not only "No one by that name".
        compose.onNode(hasSetTextAction()).performTextInput("zeynep")
        compose.waitForIdle()
        compose.onNodeWithText("No one by that name").assertIsDisplayed()
        assertTrue("the next page is read: ${actions.calls}", "end" in actions.calls)
    }

    @Test
    fun aTurkishNameIsFoundWhicheverIItIsTypedWith() {
        assertTrue(nameMatches("İrem", "irem"))
        assertTrue(nameMatches("İrem", "İrem"))
        assertTrue(nameMatches("İrem", "İR"))
        assertTrue(nameMatches("Işıl", "ışıl"))
        assertTrue(nameMatches("Işıl", "Işıl"))
        assertTrue(nameMatches("Işıl", "isil"))
        assertTrue(nameMatches("José", "jose"))
        assertTrue(nameMatches("Negar", "neg"))
        assertTrue(!nameMatches("Irem", "arem"))
    }

    @Test
    fun aPersianNameIsFoundWithAnyKeyboardAndWithoutItsHalfSpace() {
        assertTrue("an Arabic yeh", nameMatches("علی", "\u0639\u0644\u064a"))
        assertTrue("an Arabic kaf", nameMatches("کیانا", "\u0643\u06cc\u0627"))
        assertTrue(nameMatches("گل\u200cنار", "گلنار"))
        assertTrue(!nameMatches("علی", "مینا"))
    }

    @Test
    fun offlineAndReconnectingAreAQuietLineOverWhatThePhoneHas() {
        show(ready(talking).copy(offline = true, connection = RealtimeHealth.DEGRADED))
        compose.onNodeWithText("You’re offline.").assertIsDisplayed()
        compose.onNode(hasContentDescription("Negar, Verified, 3 unread", substring = true)).assertIsDisplayed()
    }

    @Test
    fun connectingIsSaidWhileTheSocketOpens() {
        show(ready(talking).copy(connection = RealtimeHealth.CONNECTING))
        compose.onNodeWithText("Connecting…").assertIsDisplayed()
    }

    @Test
    fun aPhoneWithoutPushIsToldOnceAndCanDismissIt() {
        show(ready(talking).copy(pushUnavailable = true))
        compose.onNodeWithText("Notifications can’t reach this phone").assertIsDisplayed()
        compose.onNodeWithContentDescription("Close").performClick()
        assertEquals("dismissPush", actions.calls.last())
    }

    @Test
    fun darkThemeDrawsTheSameList() {
        show(ready(newMatch, talking), dark = true)
        compose.onNode(hasContentDescription("Negar, Verified, 3 unread", substring = true)).assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun persianCountsInPersianDigits() {
        show(ready(talking))
        compose.onNodeWithText("گفتگوها").assertExists()
        compose.onNode(hasContentDescription("Negar، تأییدشده، ۳ پیام نخونده", substring = true)).assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun aLatinNameIsTypedBesideTheGlassInPersian() {
        show(ready(talking))
        compose.onNodeWithContentDescription("جستجو").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("ne")
        val lines = mutableListOf<TextLayoutResult>()
        compose.onNode(hasSetTextAction()).performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(lines) }
        val line = lines.single()
        assertEquals("the field is the whole line", compose.onNode(hasSetTextAction()).fetchSemanticsNode().size.width.toFloat(), line.size.width.toFloat(), 1f)
        assertEquals("the words begin at its right end", line.size.width.toFloat(), line.getLineRight(0), 1f)
    }

    @Test
    fun aLikeNoteOnYourAnswerOrPhotoSaysWhatWasLiked() {
        val own = app.core.model.OwnProfile(
            id = ME,
            photos = listOf(app.core.model.OwnPhoto(id = "7001", position = 0, url = "https://media.test/p/7001/1/320.webp")),
            prompts = listOf(app.core.model.OwnPrompt(promptId = 12, answer = "Sunday hikes")),
        )
        val onAnswer = conversation(
            id = "3001",
            lastMessage = wire(3101, NEGAR, "Love this", kind = MessageKind.LikeNote, conversation = "3001").copy(refId = "12"),
        )
        val onPhoto = conversation(
            id = "3002",
            peer = peer(ELIF, "Elif"),
            lastMessage = wire(3102, ELIF, "", kind = MessageKind.LikeNote, conversation = "3002").copy(body = null, refId = "7001"),
        )
        show(ready(onAnswer, onPhoto).copy(own = own))
        compose.onNodeWithText("Liked your answer: \u201c\u2068Love this\u2069\u201d", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Liked your photo", useUnmergedTree = true).assertIsDisplayed()
        compose.onNode(hasContentDescription("Liked your answer: \u201c\u2068Love this\u2069\u201d", substring = true)).assertIsDisplayed()
    }

    @Test
    fun yourOwnLikeNoteSaysYouLikedThem() {
        val mineWithWords = conversation(
            id = "3003",
            lastMessage = wire(3103, ME, "See you Sunday", kind = MessageKind.LikeNote, conversation = "3003").copy(refId = "12"),
        )
        val mineWithout = conversation(
            id = "3004",
            peer = peer(ELIF, "Elif"),
            lastMessage = wire(3104, ME, "", kind = MessageKind.LikeNote, conversation = "3004").copy(body = null, refId = "12"),
        )
        show(ready(mineWithWords, mineWithout))
        compose.onNodeWithText("You liked them: \u201c\u2068See you Sunday\u2069\u201d", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("You liked their profile", useUnmergedTree = true).assertIsDisplayed()
        compose.onAllNodes(hasContentDescription("You: ", substring = true)).assertCountEquals(0)
    }
}
