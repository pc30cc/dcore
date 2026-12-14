package app.core.feature.chat

import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.NEGAR
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.wire
import app.core.model.ConversationState
import app.core.model.MessageKind
import org.junit.Assert.assertEquals
import org.junit.Test

/** «نوبت توئه»: their word last, read, the conversation still open; never after a call line, a reaction or an unsend. */
class TurnRuleTest {

    private fun turn(from: String, kind: MessageKind = MessageKind.Text, unread: Int = 0, state: ConversationState = ConversationState.Active) =
        isMyTurn(conversation(lastMessage = wire(1, from, "Hi", kind = kind), unread = unread, state = state))

    @Test
    fun theirReadWordIsTheViewersTurn() {
        for (kind in listOf(MessageKind.Text, MessageKind.Image, MessageKind.Voice, MessageKind.Gif, MessageKind.LikeNote)) {
            assertEquals(kind.name, true, turn(NEGAR, kind))
        }
    }

    @Test
    fun otherwiseItIsNot() {
        assertEquals("the viewer wrote last", false, turn(ME))
        assertEquals("unread: the count says it", false, turn(NEGAR, unread = 1))
        assertEquals("ended", false, turn(NEGAR, state = ConversationState.Ended))
        for (kind in listOf(MessageKind.Call, MessageKind.Reaction, MessageKind.Unsend, MessageKind.Unknown)) {
            assertEquals(kind.name, false, turn(NEGAR, kind))
        }
        assertEquals("a new match nobody wrote in", false, isMyTurn(conversation()))
    }
}
