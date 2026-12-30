package app.core.crash

import app.core.common.FakeClock
import app.core.model.CrashKind
import app.core.model.CrashReport
import app.core.model.CrashReportsConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** What waits to be sent, how much of it, and what is known between two starts. */
class CrashShelfTest {

    @get:Rule
    val folder = TemporaryFolder()

    private val clock = FakeClock()
    private val dir by lazy { File(folder.root, "crash") }

    /** As each start reads it: nothing is kept in memory. */
    private val shelf get() = CrashShelf(dir, clock)

    private fun report(build: Int = 1) = CrashReport(CrashKind.Crash, build = build, store = "bazaar", stack = "java.lang.IllegalStateException")

    @Test
    fun aReportIsOneSmallFileUntilItIsDeleted() {
        assertTrue(shelf.put(report()))
        val kept = shelf.waiting().single()
        assertEquals(clock.millis, kept.at)
        assertEquals(report(), kept.read())
        assertTrue(kept.file.length() < 1_000)
        kept.delete()
        assertTrue(shelf.waiting().isEmpty())
    }

    @Test
    fun aPhoneThatNeverCrashedHasNothingOfIt() {
        assertTrue(shelf.waiting().isEmpty())
        assertEquals(0, shelf.early)
        assertEquals(5, shelf.roomToday())
        shelf.lived()
        shelf.said(CrashReportsConfig(enabled = true, perDay = 5))
        assertFalse("not even a folder", dir.exists())
    }

    @Test
    fun asManyWaitAsMayGoInADayAndTheFirstOnesStay() {
        shelf.said(CrashReportsConfig(enabled = true, perDay = 2))
        for (build in 1..4) {
            clock.advance(1_000)
            assertEquals(build <= 2, shelf.put(report(build)))
        }
        assertEquals(listOf(1, 2), shelf.waiting().map { it.read()?.build })
    }

    @Test
    fun switchedOffNothingIsKeptAndWhatWaitedIsGone() {
        shelf.put(report())
        shelf.said(CrashReportsConfig(enabled = false))
        assertTrue(shelf.waiting().isEmpty())
        assertFalse(shelf.put(report()))
        assertTrue(shelf.waiting().isEmpty())
        // And on again.
        shelf.said(CrashReportsConfig(enabled = true))
        assertTrue(shelf.put(report()))
    }

    @Test
    fun whatWentOutTodayIsCounted() {
        shelf.said(CrashReportsConfig(enabled = true, perDay = 3))
        repeat(2) { shelf.countSent() }
        assertEquals(1, shelf.roomToday())
        shelf.countSent()
        shelf.countSent()
        assertEquals(0, shelf.roomToday())
        clock.advance(24L * 60 * 60 * 1000)
        assertEquals(3, shelf.roomToday())
    }

    @Test
    fun threeStartsInARowThatDieAreALoopOnce() {
        repeat(2) { shelf.diedEarly() }
        assertFalse(shelf.mayClear())
        shelf.diedEarly()
        assertTrue(shelf.mayClear())
        // The next one that dies as well: clearing did not help, and helps no more now.
        shelf.diedEarly()
        assertFalse(shelf.mayClear())
        // One start lived: another loop, later, is another matter.
        shelf.lived()
        assertEquals(0, shelf.early)
        repeat(3) { shelf.diedEarly() }
        assertTrue(shelf.mayClear())
    }

    @Test
    fun aBrokenFileIsNoReportAndNoTrouble() {
        dir.mkdirs()
        File(dir, "${clock.millis}-1.json").writeText("{\"kind\":\"crash\",\"bui")
        File(dir, "state").writeBytes(ByteArray(40) { -1 })
        assertNull(shelf.waiting().single().read())
        assertEquals(0, shelf.early)
        shelf.diedEarly()
        assertEquals(1, shelf.early)
    }
}
