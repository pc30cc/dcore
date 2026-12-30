package app.core.crash

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.SystemClock
import androidx.annotation.RequiresApi
import app.core.BuildConfig
import app.core.brand.AppBrand
import app.core.model.CrashKind
import app.core.model.CrashReport
import java.time.Instant

/**
 * What a report says beside the place in the code: the build, the phone's
 * make and its Android, how much memory was free, how long the app had been
 * open and on which screen. Nothing about the person, and nothing that tells
 * one phone of a kind from another.
 */
internal class CrashFacts(private val context: Context) {

    private val startedAt = SystemClock.elapsedRealtime()

    /** The app's own name of the screen that is open, one Latin word; null before there is one. */
    @Volatile var screen: String? = null

    /** How long this process has been going on. */
    fun openMillis(): Long = SystemClock.elapsedRealtime() - startedAt

    /** A report of what happens now. */
    fun report(kind: CrashKind, stack: String): CrashReport {
        val memory = runCatching {
            ActivityManager.MemoryInfo().also { context.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
        }.getOrNull()
        return CrashReport(
            kind = kind,
            build = BuildConfig.VERSION_CODE,
            buildName = BuildConfig.VERSION_NAME,
            store = AppBrand.store.id,
            osVersion = Build.VERSION.RELEASE,
            maker = Build.MANUFACTURER,
            model = Build.MODEL,
            freeMemoryMb = memory?.let { (it.availMem / BYTES_PER_MB).toInt() },
            lowMemory = memory?.lowMemory,
            openSeconds = openMillis() / 1_000,
            screen = screen,
            at = Instant.now(),
            stack = stack,
        )
    }

    // MARK: - Endings without an exception (Android 11 and later remember them)

    /**
     * What Android is to remember with this process, for the start after its
     * end: the build, since when it runs and which screen is open.
     */
    fun leaveForNextStart() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        val since = (System.currentTimeMillis() - openMillis()) / 1_000
        val note = Note(BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME, since, screen)
        runCatching { context.getSystemService(ActivityManager::class.java).setProcessStateSummary(note.bytes()) }
    }

    /**
     * How the app's processes ended after [since], where it was not by an
     * exception (those were written down as they happened): it stopped
     * answering, native code crashed, or the phone ran out of memory with the
     * app on the screen. One put away in the background is no ending anybody saw.
     */
    fun endingsAfter(since: Long): List<Ending> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return emptyList()
        val endings = runCatching {
            context.getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(context.packageName, 0, MAX_ENDINGS)
        }.getOrNull().orEmpty()
        return endings.filter { it.timestamp > since }.sortedBy { it.timestamp }.mapNotNull { info -> reportOf(info)?.let { Ending(info.timestamp, it) } }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun reportOf(info: ApplicationExitInfo): CrashReport? {
        val kind = when (info.reason) {
            ApplicationExitInfo.REASON_ANR -> CrashKind.Anr
            ApplicationExitInfo.REASON_CRASH_NATIVE -> CrashKind.Native
            ApplicationExitInfo.REASON_LOW_MEMORY ->
                if (info.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE) CrashKind.Memory else return null
            else -> return null
        }
        // Without its own note it is of this build only if that was installed by then.
        val note = Note.of(info.processStateSummary)
        if (note == null && installedAt() > info.timestamp) return null
        return CrashReport(
            kind = kind,
            build = note?.build ?: BuildConfig.VERSION_CODE,
            buildName = if (note == null) BuildConfig.VERSION_NAME else note.buildName,
            store = AppBrand.store.id,
            osVersion = Build.VERSION.RELEASE,
            maker = Build.MANUFACTURER,
            model = Build.MODEL,
            openSeconds = note?.let { (info.timestamp / 1_000 - it.since).coerceAtLeast(0) },
            screen = note?.screen,
            at = Instant.ofEpochMilli(info.timestamp),
            stack = stackOf(kind, info),
        )
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun stackOf(kind: CrashKind, info: ApplicationExitInfo): String = runCatching {
        when (kind) {
            CrashKind.Anr -> info.traceInputStream?.bufferedReader()?.useLines { CrashStack.ofMainThread(it.take(MAX_TRACE_LINES)) }
            CrashKind.Native -> info.traceInputStream?.use { CrashStack.lines(Tombstone.frames(it.readBytes()).asSequence()) }
            else -> null
        }
    }.getOrNull().orEmpty()

    private fun installedAt(): Long =
        runCatching { context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime }.getOrDefault(Long.MAX_VALUE)

    /** One of the app's processes that ended at [at] by a fault. */
    class Ending(val at: Long, val report: CrashReport)

    /** What this process tells the next one about itself, through Android: at most 128 bytes, no word about anybody. */
    internal data class Note(val build: Int, val buildName: String, val since: Long, val screen: String?) {
        fun bytes(): ByteArray = "$build|${buildName.take(32)}|$since|${screen.orEmpty().take(40)}".toByteArray()

        companion object {
            fun of(bytes: ByteArray?): Note? {
                val parts = bytes?.toString(Charsets.UTF_8)?.split('|')?.takeIf { it.size == 4 } ?: return null
                return Note(parts[0].toIntOrNull() ?: return null, parts[1], parts[2].toLongOrNull() ?: return null, parts[3].ifEmpty { null })
            }
        }
    }

    private companion object {
        const val BYTES_PER_MB = 1_048_576L
        const val MAX_ENDINGS = 16
        const val MAX_TRACE_LINES = 20_000
    }
}
