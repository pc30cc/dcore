package app.core.crash

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** What stands in the way of an exception nobody caught: it writes it down, and never keeps it from ending the app. */
class CrashHandlerTest {

    private val handedOn = Collections.synchronizedList(mutableListOf<Throwable>())
    private val android = Thread.UncaughtExceptionHandler { _, e -> handedOn += e }
    private val written = Collections.synchronizedList(mutableListOf<Throwable>())
    private var before: Thread.UncaughtExceptionHandler? = null

    @Before
    fun remember() {
        before = Thread.getDefaultUncaughtExceptionHandler()
    }

    @After
    fun putBack() = Thread.setDefaultUncaughtExceptionHandler(before)

    @Test
    fun aCrashIsWrittenDownAndHandedOn() {
        val error = IllegalStateException()
        CrashHandler(android) { written += it }.uncaughtException(Thread.currentThread(), error)
        assertSame(error, written.single())
        assertSame(error, handedOn.single())
    }

    @Test
    fun aCrashThatCannotBeWrittenDownStillEndsTheApp() {
        val error = IllegalStateException()
        for (trouble in listOf(IllegalArgumentException(), OutOfMemoryError(), StackOverflowError())) {
            handedOn.clear()
            CrashHandler(android) { throw trouble }.uncaughtException(Thread.currentThread(), error)
            assertSame("the first one, not the trouble of writing it down", error, handedOn.single())
        }
    }

    /** What writes a crash down crashes itself, and that one arrives here as well. */
    @Test
    fun theCrashOfACrashIsNotWrittenDownAgain() {
        lateinit var handler: CrashHandler
        val inside = IllegalArgumentException()
        handler = CrashHandler(android) {
            written += it
            handler.uncaughtException(Thread.currentThread(), inside)
            throw inside
        }
        val error = IllegalStateException()
        handler.uncaughtException(Thread.currentThread(), error)
        assertEquals(listOf<Throwable>(error), written)
        assertEquals(listOf<Throwable>(inside, error), handedOn)
    }

    @Test
    fun aSecondThreadWaitsForTheReportOfTheFirst() {
        val writing = CountDownLatch(1)
        val go = CountDownLatch(1)
        val handler = CrashHandler(android) {
            writing.countDown()
            go.await(5, TimeUnit.SECONDS)
            written += it
        }
        val first = IllegalStateException()
        val second = IllegalArgumentException()
        val one = thread { handler.uncaughtException(Thread.currentThread(), first) }
        assertTrue(writing.await(5, TimeUnit.SECONDS))
        val two = thread { handler.uncaughtException(Thread.currentThread(), second) }
        Thread.sleep(100)
        assertTrue("whoever ends the app first ends the writing too", handedOn.isEmpty())
        go.countDown()
        one.join(5_000)
        two.join(5_000)
        assertSame(first, written.single())
        assertEquals(setOf<Throwable>(first, second), handedOn.toSet())
    }

    @Test
    fun itStandsBeforeAndroidsOwnAndNeverBeforeItself() {
        Thread.setDefaultUncaughtExceptionHandler(android)
        CrashHandler.install { written += it }
        CrashHandler.install { written += it }
        val standing = Thread.getDefaultUncaughtExceptionHandler() as CrashHandler
        assertSame(android, standing.next)
        thread(name = "crash of a thread") { error("nobody catches this") }.join(5_000)
        assertEquals(1, written.size)
        assertEquals(1, handedOn.size)
    }
}
