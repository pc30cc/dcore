package app.core.crash

import app.core.common.Clock
import app.core.model.CrashReport
import app.core.model.CrashReportsConfig
import app.core.model.Wire
import java.io.File
import java.util.Properties

/**
 * The crash reports that wait to be sent, one small file each, and what is
 * known about them between two starts: what the panel says, how many went out
 * today, how often in a row the app died while it was starting.
 *
 * Plain files in one folder outside every backup. A phone the app never
 * crashed on has none of it, which one look at the folder tells. Written while
 * a process is dying and read before anything else of the app works, so it
 * stands on nothing of the app's own.
 */
internal class CrashShelf(private val dir: File, private val clock: Clock = Clock.System) {

    /** A report that waits. */
    class Kept(val file: File, val at: Long) {
        fun read(): CrashReport? = runCatching { Wire.json.decodeFromString(CrashReport.serializer(), file.readText()) }.getOrNull()
        fun delete() {
            file.delete()
        }
    }

    // MARK: - The reports

    /** Keeps [report], unless the panel wants none or as many wait already as may go in a day: the first ones say it. */
    @Synchronized
    fun put(report: CrashReport): Boolean {
        val state = read()
        if (state[SAID] == OFF || waiting().size >= perDay(state)) return false
        dir.mkdirs()
        // Whole or not at all: the process may end in the middle of this line.
        val half = File(dir, HALF)
        half.writeText(Wire.json.encodeToString(CrashReport.serializer(), report))
        return half.renameTo(File(dir, "${clock.nowMillis()}-${System.nanoTime() and 0xffff}$REPORT"))
    }

    /** What waits, the oldest first. */
    @Synchronized
    fun waiting(): List<Kept> = dir.listFiles().orEmpty()
        .filter { it.name.endsWith(REPORT) }
        .map { Kept(it, it.name.substringBefore('-').toLongOrNull() ?: 0) }
        .sortedBy { it.at }

    // MARK: - What the panel says

    /** What the configuration says now. Off: what waited is nobody's business any more. */
    @Synchronized
    fun said(config: CrashReportsConfig) {
        if (!config.enabled) waiting().forEach { it.delete() }
        val state = read()
        // What is taken for granted before it was said is not written down.
        if ((state[SAID] != OFF) == config.enabled && perDay(state) == config.perDay) return
        change {
            this[PER_DAY] = config.perDay.toString()
            if (config.enabled) remove(SAID) else this[SAID] = OFF
        }
    }

    /** How many more may be sent today, by the phone's own day. */
    @Synchronized
    fun roomToday(): Int {
        val state = read()
        val sent = if (state[DAY] == today()) state[SENT]?.toIntOrNull() ?: 0 else 0
        return (perDay(state) - sent).coerceAtLeast(0)
    }

    @Synchronized
    fun countSent() {
        val state = read()
        val sent = if (state[DAY] == today()) state[SENT]?.toIntOrNull() ?: 0 else 0
        change { this[DAY] = today(); this[SENT] = (sent + 1).toString() }
    }

    private fun perDay(state: Map<String, String>): Int = state[PER_DAY]?.toIntOrNull()?.coerceAtLeast(1) ?: CrashReportsConfig().perDay
    private fun today(): String = (clock.nowMillis() / DAY_MS).toString()

    // MARK: - The endings Android itself remembers

    /** The newest fault among them that was written down; what is older is known. */
    @get:Synchronized
    @set:Synchronized
    var lookedAt: Long
        get() = read()[LOOKED]?.toLongOrNull() ?: 0
        set(value) = change { this[LOOKED] = value.toString() }

    // MARK: - Starts that die

    /** How many starts in a row ended while they were starting. */
    @get:Synchronized
    val early: Int get() = read()[EARLY]?.toIntOrNull() ?: 0

    @Synchronized
    fun diedEarly() = change { this[EARLY] = (early + 1).toString() }

    /** A start that lived: whatever was wrong before is over. */
    @Synchronized
    fun lived() {
        val state = read()
        if (EARLY in state || CLEARED in state) change { remove(EARLY); remove(CLEARED) }
    }

    /** Whether the caches are to be emptied now: after [LOOP] such starts, and once until one lives. */
    @Synchronized
    fun mayClear(): Boolean {
        val state = read()
        if ((state[EARLY]?.toIntOrNull() ?: 0) < LOOP || CLEARED in state) return false
        change { this[CLEARED] = "1" }
        return true
    }

    // MARK: - The file behind it

    private fun read(): Map<String, String> {
        val file = File(dir, STATE)
        if (!file.isFile) return emptyMap()
        val kept = Properties()
        runCatching { file.inputStream().use(kept::load) }
        return kept.entries.associate { it.key.toString() to it.value.toString() }
    }

    private fun change(edit: MutableMap<String, String>.() -> Unit) {
        val next = read().toMutableMap().apply(edit)
        runCatching {
            dir.mkdirs()
            val half = File(dir, "$STATE$HALF")
            half.outputStream().use { out -> Properties().apply { putAll(next) }.store(out, null) }
            half.renameTo(File(dir, STATE))
        }
    }

    companion object {
        /** A fixed neutral name: never derived from the brand. */
        const val FOLDER = "crash"

        /** This many starts in a row that die while starting are a loop. */
        const val LOOP = 3

        private const val REPORT = ".json"
        private const val STATE = "state"
        private const val HALF = ".half"

        private const val SAID = "said"
        private const val OFF = "off"
        private const val PER_DAY = "perDay"
        private const val DAY = "day"
        private const val SENT = "sent"
        private const val LOOKED = "looked"
        private const val EARLY = "early"
        private const val CLEARED = "cleared"
        private const val DAY_MS = 24L * 60 * 60 * 1000
    }
}
