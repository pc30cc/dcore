package app.core.feature.chat

import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Half a message waits in its own thread, for the account that wrote it, until it is sent or taken out. */
class DraftsTest {
    private val drafts = Drafts()

    @Test
    fun itWaitsInItsOwnThreadForItsOwnAccount() = runTest {
        drafts.keep("me", "1", "I was going to")
        assertEquals("I was going to", drafts.of("me", "1"))
        assertEquals("", drafts.of("me", "2"))
        assertEquals(mapOf("1" to "I was going to"), drafts.of("me").first())
        assertEquals("another account on this phone", "", drafts.of("other", "1"))
        assertTrue(drafts.of("other").first().isEmpty())
    }

    @Test
    fun withoutWordsNothingWaits() = runTest {
        drafts.keep("me", "1", "Hi")
        drafts.keep("me", "1", "  ")
        assertEquals("", drafts.of("me", "1"))
        assertTrue(drafts.of("me").first().isEmpty())
    }
}
