package app.core.feature.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.cache.SendState
import app.core.feature.card.ScreenTestData
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.NEGAR
import app.core.feature.chat.ChatTestData.minutesAgo
import app.core.media.LocalRemoteImages
import app.core.model.Entitlements
import app.core.model.MessageRequest
import app.core.model.PeerPresence
import app.core.model.PeerSummary
import app.core.model.Quota
import app.core.model.Quotas
import app.core.model.ReportReason
import app.core.model.RequestStatus
import app.core.model.RequestText
import app.core.model.Wallet
import app.core.sync.ChatMessage
import app.core.sync.FirstTalk
import app.core.sync.OutgoingFirst
import app.core.sync.RequestSendResult
import app.core.sync.firstTalks
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** The thread of first messages: it looks like any conversation, says when they were last here, and keeps its own few rules. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class FirstChatTest {

    @get:Rule val compose = createComposeRule()

    private class Recorder : ChatActions {
        val calls = mutableListOf<String>()
        override fun back() = Unit
        override fun send(text: String): Boolean { calls += "send:$text"; return true }
        override fun typed() = Unit
        override fun retry(message: ChatMessage) = Unit
        override fun delete(message: ChatMessage) = Unit
        override fun sendAnyway(message: ChatMessage) = Unit
        override fun react(message: ChatMessage, emoji: String, current: String?) = Unit
        override fun unsend(message: ChatMessage) = Unit
        override fun copied() = Unit
        override fun nearTop(shownRows: Int) = Unit
        override fun retryOlder() = Unit
        override fun reload() = Unit
        override fun openProfile() = Unit
        override fun closeProfile() = Unit
        override fun setMuted(muted: Boolean) = Unit
        override fun unmatch() = Unit
        override fun block() = Unit
        override fun report(reason: ReportReason, details: String?, block: Boolean, message: ChatMessage?) = Unit
        override fun reportPhoto(photoId: String, reason: ReportReason, details: String?, block: Boolean) = Unit
        override fun noticeShown(id: Long) = Unit
        override fun acceptFirst() { calls += "accept" }
        override fun declineFirst() { calls += "decline" }
        override fun withdrawFirst() { calls += "withdraw" }
    }

    private val actions = Recorder()

    private fun request(id: String, body: String, minutes: Long, vararg texts: RequestText) =
        MessageRequest(id, PeerSummary(NEGAR, "Negar"), body, RequestStatus.Pending, minutesAgo(minutes), texts = texts.toList())

    private fun show(talk: FirstTalk, left: Int? = null, full: Boolean = false, presence: PeerPresence? = null) {
        val rows = firstRows(talk, emptyList(), emptyMap(), ME)
        val state = ChatUiState(
            me = ME,
            conversation = ChatTestData.conversation(),
            items = buildTranscript(rows, emptyList(), null, readReceipts = false, atTop = false, me = ME),
            loading = false,
            moreOlder = false,
            presence = presence,
            first = FirstContact(theirs = talk.received.isNotEmpty(), left = left, full = full),
        )
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog)
                }
            }
        }
    }

    private val theirs = firstTalks(listOf(request("1", "Hello", 9, RequestText("2", "Nice photos", at = minutesAgo(8)))), emptyList()).single()
    private val mine = firstTalks(emptyList(), listOf(request("3", "Hi Negar", 9))).single()

    @Test
    fun theirsReadsLikeAChatAndIsAnsweredThere() {
        show(theirs)
        compose.onNodeWithText("Hello").assertIsDisplayed()
        compose.onNodeWithText("Nice photos").assertIsDisplayed()
        compose.onNodeWithText("Accept").performClick()
        compose.onNodeWithText("Decline").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("Hi!")
        compose.onNodeWithContentDescription("Send").performClick()
        assertEquals(listOf("accept", "decline", "send:Hi!"), actions.calls)
    }

    @Test
    fun onesOwnSaysHowManyAreLeftAndCanBeTakenBack() {
        show(mine, left = 2)
        compose.onNodeWithText("Accept").assertDoesNotExist()
        compose.onNodeWithText("2 messages left").assertIsDisplayed()
        compose.onNodeWithContentDescription("More options").performClick()
        compose.onNodeWithText("Unmatch").assertDoesNotExist()
        compose.onNodeWithText("Mute notifications").assertDoesNotExist()
        compose.onNodeWithText("Take back").performClick()
        assertEquals(listOf("withdraw"), actions.calls)
    }

    @Test
    fun aFullRequestWaitsForTheirAnswer() {
        show(mine, full = true)
        compose.onNodeWithText("Wait for their answer to write more.").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
    }

    @Test
    fun theBarSaysWhenTheyWereLastHereOnlyWhileTheyShowIt() {
        show(theirs, presence = PeerPresence(lastSeenAt = Instant.now().minus(Duration.ofDays(2))))
        compose.onNode(hasText("last seen")).assertIsDisplayed()
        compose.onNodeWithText("Online").assertDoesNotExist()
    }

    @Test
    fun hiddenPresenceSaysNothing() {
        show(theirs, presence = PeerPresence())
        compose.onNode(hasText("last seen")).assertDoesNotExist()
        compose.onNodeWithText("Online").assertDoesNotExist()
    }

    private fun hasText(part: String) = androidx.compose.ui.test.hasText(part, substring = true)

    @Test
    fun whatIsOnItsWayIsNewestAndNeverTwice() {
        val out = listOf(
            OutgoingFirst("a", NEGAR, "on its way", minutesAgo(2)),
            OutgoingFirst("b", NEGAR, "not sent", minutesAgo(1), RequestSendResult.OutOfQuota(null, canBuy = true)),
        )
        val rows = firstRows(mine, out, emptyMap(), ME)
        assertEquals(listOf("b", "a", "r:3"), rows.map { it.localId })
        assertEquals(listOf(SendState.FAILED, SendState.PENDING, SendState.SENT), rows.map { it.state })
        // Its answer came and it has not left the list yet.
        assertEquals(listOf("a"), firstRows(mine, out.take(1), mapOf("3" to "a"), ME).map { it.localId })
    }

    @Test
    fun aTextThatWasNotSentStaysInItsDay() {
        val out = listOf(OutgoingFirst("a", NEGAR, "yesterday's", minutesAgo(26 * 60), RequestSendResult.Failed(offline = true)))
        val talk = firstTalks(emptyList(), listOf(request("3", "yesterday", 27 * 60, RequestText("4", "today", at = minutesAgo(1))))).single()
        val rows = firstRows(talk, out, emptyMap(), ME)
        assertEquals(listOf("r:4", "a", "r:3"), rows.map { it.localId })
        val keys = buildTranscript(rows, emptyList(), null, readReceipts = false, atTop = false, me = ME).map { it.key }
        assertEquals("no key twice", keys.distinct(), keys)
        // On its way with a clock behind the server's: still the newest.
        assertEquals("a", firstRows(talk, listOf(out.single().copy(failed = null)), emptyMap(), ME).first().localId)
    }

    @Test
    fun whatIsLeftIsTodaysAndThePacks() {
        fun of(limit: Int, used: Int, pack: Int) = messagesLeft(Entitlements(quotas = Quotas(dm = Quota(limit = limit, used = used)), wallet = Wallet(dm = pack)))
        assertEquals(12, of(3, 1, 10))
        assertEquals(0, of(3, 3, 0))
        assertNull(of(-1, 40, 0))
        assertNull(messagesLeft(null))
    }

    @Test
    fun theListsTimeIsTheHourThenTheDay() {
        val zone = ZoneId.systemDefault()
        val today = LocalDate.now(zone)
        var texts = emptyList<String>()
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val clock = rememberChatClock()
                texts = listOf(0L, 1L, 3L).map { chatTime(clock, today.minusDays(it).atTime(12, 5).atZone(zone).toInstant(), today) } +
                    clock.weekday(today.minusDays(3))
            }
        }
        compose.waitForIdle()
        assertEquals(true, texts[0].startsWith("12:05"))
        assertEquals("Yesterday", texts[1])
        assertEquals(texts[3], texts[2])
    }

    @Test
    fun lastSeenNamesTheDay() {
        val zone = ZoneId.systemDefault()
        val today = LocalDate.now(zone)
        var texts = emptyList<String>()
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val clock = rememberChatClock()
                texts = listOf(0L, 1L, 3L, 40L).map { lastSeenText(clock, today.minusDays(it).atTime(12, 5).atZone(zone).toInstant(), today) }
            }
        }
        compose.waitForIdle()
        assertEquals(true, texts[0].startsWith("last seen today at 12:05"))
        assertEquals(true, texts[1].startsWith("last seen yesterday at 12:05"))
        assertEquals(true, texts[2].contains(" at 12:05"))
        assertEquals(false, texts[3].contains("12:05"))
    }

    @Test
    fun aNarrowBarSaysItShorter() {
        val zone = ZoneId.systemDefault()
        val today = LocalDate.now(zone)
        var ways = emptyList<List<String>>()
        var time = ""
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                val clock = rememberChatClock()
                fun noonish(daysAgo: Long) = today.minusDays(daysAgo).atTime(12, 5).atZone(zone).toInstant()
                time = clock.time(noonish(0))
                ways = listOf(lastSeenWays(clock, noonish(0), today), lastSeenWays(clock, noonish(1), today))
            }
        }
        compose.waitForIdle()
        assertEquals(listOf("last seen today at $time", "last seen $time", "seen $time"), ways[0])
        assertEquals(listOf("last seen yesterday at $time", "last seen yesterday", "seen yesterday"), ways[1])
    }
}
