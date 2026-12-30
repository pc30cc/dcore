package app.core.feature.chat

import app.core.cache.SendState
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.row
import app.core.model.ConversationState
import app.core.model.MessageKind
import app.core.model.ProblemCodes
import app.core.sync.ChatErrors
import app.core.sync.ChatMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a message's menu offers: only what can be done to it now. */
class MessageActsTest {

    private fun state(message: ChatMessage, ended: Boolean = false, first: FirstContact? = null): ChatUiState {
        val with = conversation(state = if (ended) ConversationState.Ended else ConversationState.Active)
        return ChatUiState(
            me = ME,
            conversation = with,
            items = buildTranscript(listOf(message), emptyList(), with, readReceipts = true, atTop = true, me = ME, zone = ChatTestData.zone),
            loading = false,
            ended = ended,
            first = first,
        )
    }

    private fun acts(message: ChatMessage, ended: Boolean = false, first: FirstContact? = null): List<MessageAct> {
        val state = state(message, ended, first)
        return messageActs(state.items.first { it is ChatItem.Bubble } as ChatItem.Bubble, state)
    }

    @Test
    fun oneThatWentOutIsCopiedOrTakenBack() = assertEquals(listOf(MessageAct.Copy, MessageAct.Unsend), acts(row(1, mine = true)))

    @Test
    fun theirsIsCopiedOrReported() = assertEquals(listOf(MessageAct.Copy, MessageAct.Report), acts(row(1, mine = false)))

    @Test
    fun aVoiceHasNoWordsToCopy() = assertEquals(listOf(MessageAct.Report), acts(row(1, mine = false, body = null, kind = MessageKind.Voice)))

    @Test
    fun anEndedTalkIsStillReportedButNothingIsTakenBack() {
        assertEquals(listOf(MessageAct.Copy, MessageAct.Report), acts(row(1, mine = false), ended = true))
        assertEquals(listOf(MessageAct.Copy), acts(row(1, mine = true), ended = true))
    }

    @Test
    fun aFirstMessageIsTakenBackFromTheBarNotFromItsMenu() =
        assertEquals(listOf(MessageAct.Copy), acts(row(1, mine = true), first = FirstContact(theirs = false)))

    @Test
    fun oneOnItsWayIsStopped() = assertTrue(MessageAct.CancelSend in acts(row(1, mine = true, state = SendState.PENDING)))

    @Test
    fun aFailedOneIsTriedAgainUnlessThatCannotHelp() {
        fun failed(code: String?) = acts(row(1, mine = true, state = SendState.FAILED, errorCode = code))
        assertEquals(listOf(MessageAct.Retry, MessageAct.Edit, MessageAct.Delete, MessageAct.Copy), failed(ChatErrors.NETWORK))
        assertFalse(MessageAct.Retry in failed(ProblemCodes.MESSAGE_REFUSED))
        assertTrue("its words can be put right", MessageAct.Edit in failed(ProblemCodes.MESSAGE_REFUSED))
    }

    @Test
    fun aReactionNeedsAMatchThatIsStillThere() {
        val message = row(1, mine = false)
        fun can(state: ChatUiState) = canReact(state.items.first { it is ChatItem.Bubble } as ChatItem.Bubble, state)
        assertTrue(can(state(message)))
        assertFalse(can(state(message, ended = true)))
        assertFalse(can(state(message, first = FirstContact(theirs = true))))
    }
}
