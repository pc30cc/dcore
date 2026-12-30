package app.core.crash

import app.core.model.CrashReport

/**
 * What a crash report says of what went wrong: the names of the errors'
 * classes and the places in the code, and nothing else.
 *
 * An error's message can hold anything (what somebody wrote, a number, an
 * address, a token), so it is never read, and neither is anything that has it
 * inside: `toString`, the printed stack trace. The form is the platform's own
 * without the messages:
 *
 *     java.lang.RuntimeException
 *         at a.b.c(SourceFile:12)
 *     Caused by: java.lang.IllegalStateException
 *         at a.b.d(SourceFile:48)
 *         ... 9 more
 */
internal object CrashStack {

    /**
     * [error] and its causes. Longer than [max] characters, it loses the
     * outermost frames of [error] itself, whole lines, and says how many: the
     * cause at the bottom is what went wrong.
     */
    fun of(error: Throwable, max: Int = CrashReport.STACK_MAX): String {
        val parts = causes(error).let { errors ->
            errors.mapIndexed { i, e ->
                val frames = frames(e)
                val shared = if (i == 0) 0 else sharedWith(frames(errors[i - 1]), frames)
                Part(
                    name = (if (i == 0) "" else "Caused by: ") + e.javaClass.name,
                    frames = frames.dropLast(shared),
                    left = shared,
                )
            }
        }
        return fit(parts, max)
    }

    /**
     * The frames of the thread that draws the app, out of the trace Android
     * keeps of an app that stopped answering. Its other threads, and what it
     * was waiting for, are not read.
     */
    fun ofMainThread(trace: Sequence<String>, max: Int = CrashReport.STACK_MAX): String = lines(
        trace.dropWhile { !it.startsWith("\"main\"") }.drop(1).takeWhile { it.isNotBlank() }
            .map { it.trim() }.filter { it.startsWith("at ") }.map { "\t$it" },
        max,
    )

    /** [lines] as one text of at most [max] characters: the first ones, whole. */
    fun lines(lines: Sequence<String>, max: Int = CrashReport.STACK_MAX): String {
        var size = -1
        return lines.takeWhile { line -> size += line.length + 1; size <= max }.joinToString("\n")
    }

    /** One error of the chain: its name as it is printed, its own frames, and how many it shares with the one around it. */
    private class Part(val name: String, val frames: List<String>, val left: Int) {
        fun lines(keep: Int = frames.size): List<String> = buildList {
            add(name)
            addAll(frames.take(keep))
            val more = left + frames.size - keep
            if (more > 0) add("\t... $more more")
        }
    }

    private fun fit(parts: List<Part>, max: Int): String {
        val whole = parts.flatMap { it.lines() }.joinToString("\n")
        if (whole.length <= max) return whole
        val causes = parts.drop(1).flatMap { it.lines() }
        val top = parts.first()
        // The least that may be said of the error itself, then as many of its frames as there is room for.
        var room = max - causes.sumOf { it.length + 1 } - top.lines(keep = 0).joinToString("\n").length - MORE_GROWS
        val keep = top.frames.takeWhile { frame -> room -= frame.length + 1; room >= 0 }.size
        return lines((top.lines(keep) + causes).asSequence(), max)
    }

    /** [error] and what it was caused by, each once: a chain that closes on itself ends there. */
    private fun causes(error: Throwable): List<Throwable> {
        val chain = mutableListOf(error)
        while (chain.size < MAX_CAUSES) {
            val cause = runCatching { chain.last().cause }.getOrNull() ?: break
            if (chain.any { it === cause }) break
            chain += cause
        }
        return chain
    }

    private fun frames(error: Throwable): List<String> =
        runCatching { error.stackTrace }.getOrNull().orEmpty().map { "\tat ${it.className}.${it.methodName}(${placeOf(it)})" }

    /** As the platform prints it; written here, so that nothing a newer one adds comes along. */
    private fun placeOf(frame: StackTraceElement): String {
        val file = frame.fileName ?: "Unknown Source"
        return when {
            frame.isNativeMethod -> "Native Method"
            frame.lineNumber >= 0 -> "$file:${frame.lineNumber}"
            else -> file
        }
    }

    /** How many frames at the end of [inner] are those of the error [around] it. */
    private fun sharedWith(around: List<String>, inner: List<String>): Int =
        around.asReversed().zip(inner.asReversed()).takeWhile { (a, b) -> a == b }.size

    private const val MAX_CAUSES = 12

    /** The room the line that counts the frames left out may take. */
    private const val MORE_GROWS = 16
}
