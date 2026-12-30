package app.core.crash

import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock

/**
 * Stands in the way of every exception nobody caught, writes it down
 * ([write]), and hands it on to whoever stood there before ([next]: Android's
 * own, which ends the app). It is handed on whatever happens here: a crash
 * that cannot be written down ends the app as it would have without this.
 */
internal class CrashHandler(
    val next: Thread.UncaughtExceptionHandler?,
    internal val write: (Throwable) -> Unit,
) : Thread.UncaughtExceptionHandler {

    /** Given back in the moment of the crash: an app that ran out of memory has some to write with. */
    private var reserve: ByteArray? = ByteArray(RESERVE_BYTES)

    private val writing = ReentrantLock()
    private var written = false

    override fun uncaughtException(thread: Thread, error: Throwable) {
        reserve = null
        try {
            // Two threads at once: the second waits for the first one's report, for the end of either ends the app.
            // The same thread again: writing itself failed, and there is nothing more to say.
            if (!writing.isHeldByCurrentThread && writing.tryLock(PATIENCE_MS, TimeUnit.MILLISECONDS)) {
                try {
                    if (!written) {
                        written = true
                        write(error)
                    }
                } finally {
                    writing.unlock()
                }
            }
        } catch (_: Throwable) {
            // Whatever this was, the first crash is the one that counts.
        } finally {
            next?.uncaughtException(thread, error)
        }
    }

    companion object {
        private const val RESERVE_BYTES = 64 * 1024
        private const val PATIENCE_MS = 2_000L

        /** Puts itself first for every thread. One of its kind that stands there already gives its place up. */
        fun install(write: (Throwable) -> Unit) {
            val before = Thread.getDefaultUncaughtExceptionHandler()
            Thread.setDefaultUncaughtExceptionHandler(CrashHandler(if (before is CrashHandler) before.next else before, write))
        }
    }
}
