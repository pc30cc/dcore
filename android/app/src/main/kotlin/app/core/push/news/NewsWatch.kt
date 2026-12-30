package app.core.push.news

import app.core.common.Diag
import app.core.model.NewsConfig
import app.core.model.NewsMode
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** What works for the news while nobody looks at the app; a fake in tests. */
interface NewsRunners {
    /** Asks every [seconds] from now on, with the app closed too. */
    fun checkEvery(seconds: Long)

    fun stopChecking()

    /** Keeps the quiet connection from now on: the service that holds it is started. */
    fun connect()

    fun disconnect()
}

/** How news reaches this phone beside Google, as Settings says it. */
data class NewsState(
    /** The panel's switch: the phone may ask for its news itself. */
    val enabled: Boolean = false,
    val mode: NewsMode = NewsMode.None,
    /** The minutes between two questions. */
    val everyMinutes: Int = NewsConfig().checkMinutes,
    /** The person asked to hear at once («همیشه خبرم کن»). */
    val always: Boolean = false,
    /** That can be chosen: this build can stay connected, and the panel lets it. */
    val alwaysOffered: Boolean = false,
)

/**
 * News without Google. Where the panel allows it, every phone asks the server
 * for its pushes itself: now and then from a background job, or at once over a
 * quiet connection when the person chose «همیشه خبرم کن». With Google's pushes
 * and without them: what comes both ways is shown once.
 *
 * This decides which of the two it is now ([mode]) and keeps what runs in
 * step with it. While somebody looks at the app nothing of it runs: the app
 * hears everything over its own connection. It asks once ([catchUp]), only so
 * that what waited is not shown afterwards.
 */
class NewsWatch(
    private val memory: NewsMemory,
    private val reader: NewsReader,
    private val runners: NewsRunners,
    /** This build may stay connected while the app is closed. */
    private val canStayConnected: Boolean,
    /** Whether the phone lets the app's notifications through. */
    private val allowed: () -> Boolean,
    private val inFront: () -> Boolean,
    private val online: suspend () -> Boolean,
    private val uptime: () -> Uptime,
    /** Reads the server's configuration again: what it says of the news, or null when it could not be read. */
    private val readConfig: suspend () -> NewsConfig?,
    /** Tells the server how this phone wants its news from now on. */
    private val register: suspend (reason: String) -> Unit,
    /** Tells the server once more what it did not hear. */
    private val tellOwed: suspend () -> Unit = {},
    private val diag: Diag = Diag.Android,
) {
    private val settling = Mutex()

    /** The mode what runs was last brought in step with; null before the first time in this process. */
    private var settled: NewsMode? = null

    /** The app, in front since it was last opened, has had an answer: it has everything that was sent until then. */
    @Volatile private var upToDate = false
    private val catchingUp = Mutex()

    /** By the phone's own uptime: until then the server wants to be left alone, as it said when it refused. */
    @Volatile private var notBefore = 0L

    /** From the first moment what the phone knew last: a sheet that comes back after the process was gone finds it as it was. */
    private val _state = MutableStateFlow(now())
    val state: StateFlow<NewsState> = _state.asStateFlow()

    /** How this phone gets its news, from what is known now. */
    fun mode(): NewsMode {
        val config = memory.config
        return when {
            !memory.signedIn || memory.halted || !config.enabled || !allowed() -> NewsMode.None
            memory.always && config.live && canStayConnected -> NewsMode.Live
            else -> NewsMode.Checks
        }
    }

    /**
     * Whose app this is now: somebody signed in who may be told things
     * ([may]), or nobody, or an account that is held or being deleted. The
     * choice stays with the person until they sign out ([signedOut]). Once the
     * server knows whose phone this is, [catchUp].
     */
    suspend fun accountIs(may: Boolean) {
        memory.signedIn = may
        memory.halted = false
        settle("account")
    }

    suspend fun signedOut() {
        memory.signedOut()
        upToDate = false
        settle("signed out")
    }

    /** What the server's configuration says now. */
    suspend fun configured(config: NewsConfig) {
        if (config != memory.config) memory.config = config
        settle("configured")
        catchUp()
    }

    /** «همیشه خبرم کن» was turned on or off. */
    suspend fun choose(always: Boolean) {
        memory.always = always
        settle(if (always) "always on" else "always off")
    }

    suspend fun cameToFront() {
        memory.cameToFront()
        memory.halted = false
        upToDate = false
        // The person may come from the phone's own page, where the notifications were turned on or off.
        settle("in front")
        catchUp()
    }

    /** The phone lets the app's notifications through from now on, and the app has been in front all the while. */
    suspend fun allowedNow() {
        settle("allowed")
        catchUp()
    }

    /**
     * One question while somebody looks at the app: when it is opened, and
     * where the news begins only then (they signed in, let the notifications
     * through, the panel turned it on). What they see in the app from there on
     * is no news once they have left it. Free when it was asked already.
     */
    suspend fun catchUp() {
        if (!behind() || !catchingUp.tryLock()) return
        try {
            askHere()
        } finally {
            catchingUp.unlock()
        }
    }

    /**
     * The app's own connection is up: from here on it hears everything itself.
     * A question that got no answer before (opened without a network, or on
     * one that led nowhere) is asked now, or what the person goes on to see in
     * the app would be told to them again once they have left it.
     */
    suspend fun connected() {
        if (behind()) catchingUp.withLock { if (behind()) askHere() }
    }

    /** Somebody looks at the app, what waited for this phone has not been answered for yet, and the server may be asked for it. */
    private fun behind(): Boolean = !upToDate && inFront() && mode() != NewsMode.None && uptime().millis >= notBefore

    private suspend fun askHere() {
        val answer = ask()
        upToDate = answer is NewsAnswer.Asked
        notBefore = if (answer is NewsAnswer.Later) uptime().millis + (answer.seconds ?: 0) * 1_000 else 0
    }

    suspend fun leftFront() {
        val at = uptime()
        // Cut off, the app does not have what was sent meanwhile: told twice is better than never.
        if (upToDate && online()) memory.leftFront(at)
    }

    /** The background job's work: one question, and the quiet connection again where the phone has ended it. */
    suspend fun check(): NewsAnswer {
        // Nobody is here: the server hears of a change when the app is opened.
        settle("check", tell = false)
        // Without a network there is nobody to ask, and the next turn is soon enough.
        if (mode() == NewsMode.None || inFront() || !online()) return NewsAnswer.Asked(pace())
        return ask()
    }

    /** One question, and what its answer means for the ones after it. */
    suspend fun ask(): NewsAnswer {
        // First, so that what comes from now on is put by for this phone, and told to it at once if it listens.
        tellOwed()
        val answer = reader.read()
        when (answer) {
            is NewsAnswer.Asked -> if (answer.nextSeconds != memory.pace) {
                memory.pace = answer.nextSeconds
                settle("pace")
            }
            NewsAnswer.Off -> switchedOff()
            NewsAnswer.Over -> halt()
            is NewsAnswer.Later -> Unit
        }
        return answer
    }

    /**
     * The service's work: stays connected ([line]: over which network, null
     * for not now) until the person, the panel or the session ends it. That
     * end stops the service, and with it whatever runs in it: what follows
     * from it, the word to the server above all, outlives both.
     */
    suspend fun stayConnected(connection: QuietConnection, line: Flow<Long?>) {
        if (mode() != NewsMode.Live) return
        val end = connection.keep(line)
        withContext(NonCancellable) {
            when (end) {
                QuietEnd.SignedOut -> halt()
                QuietEnd.NewsOff -> switchedOff()
                QuietEnd.LiveOff -> configured(memory.config.copy(live = false))
            }
        }
    }

    private suspend fun halt() {
        memory.halted = true
        settle("halted", tell = false)
    }

    /**
     * The panel turned the news off, and its other switches may have moved
     * too. The server knows this already: with the app closed it is told
     * nothing, and hears it when the app is opened.
     */
    private suspend fun switchedOff() {
        memory.config = readConfig() ?: memory.config.copy(enabled = false, live = false)
        settle("switched off", tell = inFront())
    }

    private fun pace(): Long =
        (memory.pace.takeIf { it > 0 } ?: (memory.config.checkMinutes * 60L)).coerceIn(MIN_PACE_SECONDS, MAX_PACE_SECONDS)

    private fun now(): NewsState {
        val config = memory.config
        return NewsState(
            enabled = config.enabled,
            mode = mode(),
            everyMinutes = (pace() / 60).toInt(),
            always = memory.always,
            alwaysOffered = config.enabled && config.live && canStayConnected,
        )
    }

    /** Brings what runs and what Settings says in step with [mode], and with [tell] what the server knows. */
    private suspend fun settle(reason: String, tell: Boolean = true) {
        val changed = settling.withLock {
            val now = now()
            val mode = now.mode
            _state.value = now
            if (mode == NewsMode.None) runners.stopChecking() else runners.checkEvery(pace())
            if (mode == NewsMode.Live) runners.connect() else runners.disconnect()
            val before = settled
            settled = mode
            if (mode != before) diag.info(AREA, "news: ${mode.wire} ($reason)")
            // The first time in a process is not a change: the registration is gone over then on its own.
            before != null && mode != before
        }
        if (changed && tell && memory.signedIn) register("news")
    }

    companion object {
        private const val AREA = "News"

        /** The phone's scheduler runs nothing more often. */
        const val MIN_PACE_SECONDS = 15 * 60L
        const val MAX_PACE_SECONDS = 24 * 3_600L
    }
}
