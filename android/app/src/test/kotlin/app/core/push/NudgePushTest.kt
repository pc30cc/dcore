package app.core.push

import app.core.model.PushData
import app.core.model.PushTypes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The reminder of a quiet conversation: it opens the thread, and replaces
 * that conversation's own notification (a turn the message one, a new match
 * the match one) on the same channel; an unknown kind reads as a turn.
 */
class NudgePushTest {

    private fun parse(vararg pairs: Pair<String, String>) = PushData.parse(mapOf("type" to PushTypes.NUDGE, *pairs))

    @Test
    fun aTurnOpensTheThreadInPlaceOfItsMessage() {
        val push = parse("conversationId" to "1287390234923400001", "kind" to "turn") as PushData.Nudge
        assertEquals(OpenTarget.Thread("1287390234923400001"), OpenTargets.of(push))
        assertEquals("c:1287390234923400001", NotificationTags.of(push))
        assertEquals(PushChannels.MESSAGES, NotificationTags.channel(push))
        assertEquals(push, PushData.parse(OpenTargets.extras(push)))
    }

    @Test
    fun aMatchGoesWhereTheMatchWent() {
        val push = parse("conversationId" to "42", "kind" to "match") as PushData.Nudge
        assertEquals("m:42", NotificationTags.of(push))
        assertEquals(PushChannels.MATCHES, NotificationTags.channel(push))
        assertEquals(OpenTarget.Thread("42"), OpenTargets.of(push))
    }

    @Test
    fun anUnknownKindIsATurnAndNoIdIsNoPush() {
        assertEquals(PushData.Nudge.KIND_TURN, (parse("conversationId" to "42", "kind" to "later") as PushData.Nudge).kind)
        assertEquals(PushData.Nudge.KIND_TURN, (parse("conversationId" to "42") as PushData.Nudge).kind)
        assertNull(parse("kind" to "turn"))
        assertNull(parse("conversationId" to "0x2", "kind" to "turn"))
    }
}
