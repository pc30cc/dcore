package app.core.crash

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** What a crash report says of what went wrong, and above all what it never does. */
class CrashStackTest {

    private val written = "Salam, write to somebody@example.org or call 0912 345 6789"

    /** An error that says so when its words are read. */
    private class Sealed(cause: Throwable? = null) : RuntimeException(null, cause) {
        override val message: String get() = throw AssertionError("the message was read")
        override fun getLocalizedMessage(): String = throw AssertionError("the message was read")
        override fun toString(): String = throw AssertionError("the words of it were read")
    }

    private fun line(s: String) = ERROR.matches(s) || FRAME.matches(s) || MORE.matches(s)

    @Test
    fun whatAnErrorSaysIsNowhereInIt() {
        val inner = IllegalArgumentException(written)
        val middle = NumberFormatException(written).apply { initCause(inner) }
        val stack = CrashStack.of(IllegalStateException(written, middle))
        for (part in listOf("Salam", "somebody", "example", "@", "0912", "345", "6789")) assertFalse(part, part in stack)
        assertTrue(stack.startsWith("java.lang.IllegalStateException\n\tat "))
        assertTrue("Caused by: java.lang.NumberFormatException\n" in stack)
        assertTrue("Caused by: java.lang.IllegalArgumentException\n" in stack)
        assertTrue(stack, stack.lines().all(::line))
    }

    @Test
    fun itsWordsAreNotEvenRead() {
        val stack = CrashStack.of(Sealed(cause = Sealed()))
        assertTrue(stack.startsWith(Sealed::class.java.name))
        assertTrue("Caused by: ${Sealed::class.java.name}" in stack)
    }

    /** An error without words prints as this does: the same frames, the same count of those it shares with its cause. */
    @Test
    fun withoutWordsItReadsAsThePlatformsOwn() {
        class Quiet(cause: Throwable? = null) : Exception(null, cause)

        fun deep(n: Int): Nothing = if (n == 0) throw Quiet() else deep(n - 1)
        fun outer(): Nothing = try {
            deep(4)
        } catch (e: Quiet) {
            throw Quiet(e)
        }
        try {
            outer()
            fail()
        } catch (e: Quiet) {
            // A desktop's own names of the place a class came from («java.base/», «app//») are not a phone's.
            val platform = e.stackTraceToString().trim().replace(Regex("at (?:[\\w.@-]*/)+"), "at ")
            assertEquals(platform, CrashStack.of(e))
        }
    }

    @Test
    fun aChainThatClosesOnItselfEnds() {
        val a = IllegalStateException(written)
        val b = IllegalArgumentException(written, a)
        a.initCause(b)
        val stack = CrashStack.of(a)
        assertEquals(1, stack.lines().count { it.startsWith("Caused by: ") })
        assertFalse(written in stack)
    }

    @Test
    fun aLongOneLosesTheOutermostFramesAndKeepsTheCause() {
        fun frames(of: String, n: Int) = Array(n) { StackTraceElement("app.core.$of.Some${it}Class", "method$it", "SourceFile", it) }
        val cause = IllegalArgumentException(written).apply { stackTrace = frames("inner", 40) }
        val error = IllegalStateException(written, cause).apply { stackTrace = frames("outer", 2_000) }
        val stack = CrashStack.of(error)
        val lines = stack.lines()
        assertTrue("${stack.length}", stack.length in 15_000..16_384)
        assertTrue(lines.all(::line))
        // What went wrong first is whole.
        assertEquals(40, lines.count { "app.core.inner." in it })
        assertEquals("\tat app.core.inner.Some39Class.method39(SourceFile:39)", lines.last())
        // Of the error around it the nearest frames are there, and the rest is counted.
        val kept = lines.count { "app.core.outer." in it }
        assertEquals("\tat app.core.outer.Some0Class.method0(SourceFile:0)", lines[1])
        assertEquals("\t... ${2_000 - kept} more", lines[kept + 1])
        assertEquals("Caused by: java.lang.IllegalArgumentException", lines[kept + 2])
    }

    @Test
    fun evenACauseTooLongFitsInWholeLines() {
        val frames = Array(3_000) { StackTraceElement("app.core.deep.Some${it}Class", "method$it", "SourceFile", it) }
        val stack = CrashStack.of(IllegalStateException(written, StackOverflowError().apply { stackTrace = frames }))
        assertTrue(stack.length <= 16_384)
        assertTrue(stack.lines().all(::line))
        assertTrue("Caused by: java.lang.StackOverflowError" in stack)
    }

    @Test
    fun anErrorWithoutFramesIsItsName() {
        assertEquals("java.lang.OutOfMemoryError", CrashStack.of(OutOfMemoryError(written).apply { stackTrace = emptyArray() }))
    }

    @Test
    fun ofAnAppThatStoppedAnsweringOnlyTheDrawingThreadIsRead() {
        val trace = """
            ----- pid 21458 at 2026-12-30 09:14:03.120000000+0330 -----
            Cmd line: app.core
            "Signal Catcher" daemon prio=10 tid=2 Runnable
              at a.b.other(SourceFile:9)

            "main" prio=5 tid=1 Blocked
              | group="main" sCount=1 ucsCount=0 flags=1 obj=0x72f05968 self=0xb400007d5c3e3c00
              | held mutexes=
              at app.core.sync.ChatStore.read(SourceFile:120)
              - waiting to lock <0x0d1fa8b3> (a java.lang.Object) held by thread 31
              at android.os.Handler.dispatchMessage(Handler.java:106)
              native: #00 pc 000000000004d1a0  /apex/com.android.runtime/lib64/bionic/libc.so (syscall+32)
              at java.lang.reflect.Method.invoke(Native Method)

            "somebody@example.org 0912 345 6789" prio=5 tid=31 Waiting
              at a.b.c(SourceFile:12)
        """.trimIndent()
        assertEquals(
            "\tat app.core.sync.ChatStore.read(SourceFile:120)\n" +
                "\tat android.os.Handler.dispatchMessage(Handler.java:106)\n" +
                "\tat java.lang.reflect.Method.invoke(Native Method)",
            CrashStack.ofMainThread(trace.lineSequence()),
        )
    }

    private companion object {
        val ERROR = Regex("(?:Caused by: )?[\\w$.]+")
        val FRAME = Regex("\\tat [\\w$.<>]+\\((?:Native Method|Unknown Source|[\\w$]+(?:\\.\\w+)?(?::\\d+)?)\\)")
        val MORE = Regex("\\t\\.\\.\\. \\d+ more")
    }
}
