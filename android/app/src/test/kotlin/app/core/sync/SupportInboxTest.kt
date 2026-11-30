package app.core.sync

import app.core.common.Diag
import app.core.storage.MemorySecretStore
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The support dot: raised by an answer heard over realtime or push (never by
 * one to the thread on screen), kept across restarts, cleared by the list or
 * by opening every request it stood for, and forgotten at sign-out.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SupportInboxTest {

    private val store = MemorySecretStore()

    private fun TestScope.inbox(): SupportInbox = SupportInbox(store, this, Diag.Silent).also { advanceUntilIdle() }

    @Test
    fun anAnswerRaisesTheDotAndIsKept() = runTest {
        val inbox = inbox()
        assertFalse(inbox.unread.value)
        val news = mutableListOf<String>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { inbox.news.collect { news += it } }

        assertFalse("not on screen", inbox.onReply("t1"))
        advanceUntilIdle()
        assertTrue(inbox.unread.value)
        assertEquals("1", store.read("support.unread"))
        assertEquals(listOf("t1"), news)

        // After a restart the stored dot is back, before anything is read.
        val again = inbox()
        assertTrue(again.unread.value)
    }

    @Test
    fun aListReadClearsTheDotOnlyWhenNoAnswerCameWhileItWasOnItsWay() = runTest {
        val inbox = inbox()
        inbox.onReply("t1")
        val since = inbox.mark()
        inbox.onReply("t2")
        inbox.seen(since)
        advanceUntilIdle()
        assertTrue("an answer heard after the read left keeps the dot", inbox.unread.value)
        inbox.seen(inbox.mark())
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
        // A page showing an unread answer lights it again (a request this process did not hear of).
        inbox.raise()
        advanceUntilIdle()
        assertTrue(inbox.unread.value)
        inbox.opened("t1")
        assertTrue("which request it stands for is not known: only the list clears it", inbox.unread.value)
    }

    @Test
    fun aStatusChangeAloneReadsOpenScreensAgainButLightsNoDot() = runTest {
        val inbox = inbox()
        val news = mutableListOf<String>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { inbox.news.collect { news += it } }
        val since = inbox.mark()
        inbox.changed("t1")
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
        assertNull(store.read("support.unread"))
        assertEquals(listOf("t1"), news)
        assertEquals("a close is no answer: a list read meanwhile may still clear the dot", since, inbox.mark())
    }

    @Test
    fun anAnswerToTheThreadOnScreenRaisesNothing() = runTest {
        val inbox = inbox()
        inbox.visibleTicket.value = "t1"
        assertTrue("its push is not drawn", inbox.onReply("t1"))
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
        assertNull(store.read("support.unread"))

        // Another request's answer still does.
        assertFalse(inbox.onReply("t2"))
        assertTrue(inbox.unread.value)
    }

    @Test
    fun openingEveryAnsweredRequestClearsTheDot() = runTest {
        val inbox = inbox()
        inbox.onReply("t1")
        inbox.onReply("t2")
        inbox.opened("t1")
        assertTrue("t2 is still unseen", inbox.unread.value)
        inbox.opened("t2")
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
        assertNull(store.read("support.unread"))
    }

    @Test
    fun aStoredDotIsClearedOnlyByTheList() = runTest {
        store.write("support.unread", "1")
        val inbox = inbox()
        assertTrue(inbox.unread.value)
        // Which request it stood for is not known here: opening one thread does not clear it.
        inbox.opened("t9")
        assertTrue(inbox.unread.value)
        inbox.seen()
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
        assertNull(store.read("support.unread"))
    }

    @Test
    fun signingOutForgetsIt() = runTest {
        val inbox = inbox()
        inbox.onReply("t1")
        advanceUntilIdle()
        inbox.clear()
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
        assertNull(store.read("support.unread"))
        assertFalse(inbox().unread.value)
    }

    @Test
    fun aChangeBeforeTheStoredValueIsReadWins() = runTest {
        store.write("support.unread", "1")
        val inbox = SupportInbox(store, this, Diag.Silent)
        // The list cleared it before the store answered.
        inbox.seen()
        advanceUntilIdle()
        assertFalse(inbox.unread.value)
        assertNull(store.read("support.unread"))
    }
}
