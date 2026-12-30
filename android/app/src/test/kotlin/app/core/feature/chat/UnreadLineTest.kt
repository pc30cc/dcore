package app.core.feature.chat

import app.core.cache.SendState
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.row
import app.core.feature.chat.ChatTestData.zone
import app.core.sync.ChatMessage
import org.junit.Assert.assertEquals
import org.junit.Test

/** Where the line over what waited unread stands, and when there is none. */
class UnreadLineTest {

    private fun keys(rows: List<ChatMessage>, unread: UnreadAtOpen?): List<String> =
        withUnread(buildTranscript(rows, emptyList(), conversation(), readReceipts = false, atTop = false, me = ME, zone = zone), unread, zone)
            .filter { it !is ChatItem.Day }
            .map { it.key }

    @Test
    fun itStandsOverTheOldestOfThem() {
        val rows = listOf(row(4, mine = false), row(3, mine = false), row(2, mine = false), row(1, mine = true))
        assertEquals(listOf("local-4", "local-3", "unread", "local-2", "local-1"), keys(rows, UnreadAtOpen(2, after = 2)))
        assertEquals("nothing was ever read: over the first of theirs", listOf("local-2", "unread"), keys(rows.subList(2, 3), UnreadAtOpen(1, after = 0)))
    }

    @Test
    fun whatComesLaterStaysUnderIt() {
        val rows = listOf(row(5, mine = false), row(4, mine = false), row(3, mine = false))
        assertEquals(listOf("local-5", "local-4", "unread", "local-3"), keys(rows, UnreadAtOpen(1, after = 3)))
    }

    @Test
    fun itGoesOnceTheAccountAnswered() {
        val rows = listOf(row(4, mine = true), row(3, mine = false), row(2, mine = false))
        assertEquals(listOf("local-4", "local-3", "local-2"), keys(rows, UnreadAtOpen(1, after = 2)))
        val onItsWay = row(4, mine = true, state = SendState.PENDING)
        assertEquals(listOf("local-4", "local-3", "local-2"), keys(listOf(onItsWay) + rows.drop(1), UnreadAtOpen(1, after = 2)))
    }

    @Test
    fun nothingWaitedNothingIsSaid() {
        val rows = listOf(row(2, mine = false), row(1, mine = true))
        assertEquals(listOf("local-2", "local-1"), keys(rows, null))
        assertEquals("not loaded yet: the line waits for what it stands over", listOf("local-2", "local-1"), keys(rows, UnreadAtOpen(1, after = 2)))
    }
}
