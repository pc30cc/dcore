package app.core.net

import app.core.common.Clock
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.i18n.TextOverrides
import app.core.model.Config
import app.core.model.Controls
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.random.Random

/**
 * The server's `GET /v1/config`, in the app's language.
 *
 * The stored copy is shown at once; then one conditional request
 * (`If-None-Match`) refreshes it. An unchanged document costs the server a 304
 * and nothing more. A failed refresh keeps the stored copy (or, on a first
 * launch offline, the build's defaults): nothing on screen waits for it.
 * Until there is a copy, the app is arranged and worded as the panel had it
 * on the day of the build ([arranged], [builtControls]).
 *
 * The copy follows the language: a switch recreates the activity, whose
 * [start] then reads the document of the new language (its stored copy
 * first). A copy is asked again when the app comes back to the front and the
 * last answer is older than an hour ([refreshIfStale]), and when the
 * realtime `config` event names a newer version ([refreshIfNewer]), so the
 * panel's changes (catalogue, texts, maintenance, minimum version) reach a
 * running app without a restart.
 */
class ConfigRepository(
    private val api: ServerApi,
    private val scope: CoroutineScope,
    private val diag: Diag,
    private val clock: Clock = Clock.System,
    private val arranged: () -> Arranged? = { null },
    private val locale: () -> String,
) {
    private val _config = MutableStateFlow<Config?>(null)

    /** Null until a stored or fresh copy exists. */
    val config: StateFlow<Config?> = _config.asStateFlow()

    private val _fresh = MutableStateFlow<Config?>(null)

    /** The last copy the server itself sent in this process; null until one arrived (never the stored copy). */
    val fresh: StateFlow<Config?> = _fresh.asStateFlow()

    private val _overrides = MutableStateFlow(TextOverrides.Empty)

    private val _builtControls = MutableStateFlow(Controls.Own)

    /** What the control centre said on the day of the build, for a phone without a copy; the app's own while it is not needed. */
    val builtControls: StateFlow<Controls> = _builtControls.asStateFlow()

    /** The panel's text overrides of the copy in [config], in that copy's language (before there is one, those of the day of the build); empty until some are named. */
    val overrides: StateFlow<TextOverrides> = _overrides.asStateFlow()

    private val started = AtomicBoolean(false)

    private val first = CompletableDeferred<Unit>()

    /**
     * Waits for what the first screen is drawn from: the stored copy, which
     * is there within milliseconds, or, on a phone that has none yet (the
     * very first start), the server's first answer. Never longer than
     * [FIRST_ANSWER_MS]: then the app starts as it is built.
     */
    suspend fun awaitFirst() {
        withTimeoutOrNull(FIRST_ANSWER_MS) { first.await() }
    }

    /** The language the last [start] asked for. */
    @Volatile private var requested: String? = null

    /** When the server last answered (a 304 included); null until it has. */
    @Volatile private var answeredAt: Long? = null

    @Volatile private var loading: Job? = null

    /** Asks again now (a "try again" on the maintenance screen): the fresh copy, or null when it could not be read. */
    suspend fun refresh(): Config? {
        val language = locale()
        return runCatchingUnlessCancelled { api.config(language).value }.getOrNull()?.also { adopt(it, language, fresh = true) }
    }

    /**
     * Once per process, and again whenever the app's language is no longer
     * the one the copy was asked in (the activity is created again after a
     * switch).
     */
    fun start() {
        val language = locale()
        if (started.compareAndSet(false, true) || language != requested) load(language)
    }

    /**
     * Back in front: reads the document again when the server's last answer
     * is older than [maxAgeMs] (or none came yet), unless a read is running.
     */
    fun refreshIfStale(maxAgeMs: Long = STALE_AFTER_MS) {
        if (!started.get()) return
        val language = locale()
        if (language != requested) {
            load(language)
            return
        }
        val at = answeredAt
        if (at != null && clock.nowMillis() - at < maxAgeMs) return
        if (loading?.isActive == true) return
        loading = scope.launch { fetch(language) }
    }

    /** The read a `config` event asked for, waiting out its spread; later events fold into it. */
    @Volatile private var announced: Job? = null

    /** The newest version a `config` event named. */
    private val announcedVersion = AtomicLong(-1)

    private fun held(): Long = _config.value?.v ?: -1

    /**
     * The server says the document is now at [version] (the realtime `config`
     * event): read it again when the copy in hand is older, after a random
     * wait of up to [spreadMs], so the phones that heard it do not all ask in
     * the same second. Events that arrive meanwhile fold into it. A read that
     * still comes back older than the newest version named (an edge copy not
     * yet replaced) is tried once more after another wait, and no more: the
     * next event, return to the front or reconnection asks again.
     */
    fun refreshIfNewer(version: Long, spreadMs: Long = ANNOUNCED_SPREAD_MS, random: Random = Random.Default) {
        if (!started.get()) return
        announcedVersion.accumulateAndGet(version, ::maxOf)
        if (held() >= version) return
        if (announced?.isActive == true) return
        announced = scope.launch {
            repeat(ANNOUNCED_READS) {
                if (spreadMs > 0) delay(random.nextLong(spreadMs + 1))
                if (held() >= announcedVersion.get()) return@launch
                val language = locale()
                if (language != requested) return@launch
                fetch(language)
            }
        }
    }

    private fun load(language: String) {
        requested = language
        // The last answer was in the language before: until this one's answer comes, the copy counts as stale.
        answeredAt = null
        loading?.cancel()
        loading = scope.launch {
            val stored = runCatchingUnlessCancelled { api.cachedConfig(language) }.getOrNull()
            if (stored != null) {
                adopt(stored, language, fresh = false)
                first.complete(Unit)
            } else {
                beginAsBuilt(language)
            }
            fetch(language)
            first.complete(Unit)
        }
    }

    private suspend fun fetch(language: String) {
        runCatchingUnlessCancelled { api.config(language) }
            .onSuccess { adopt(it.value, language, fresh = true) }
            .onFailure {
                val kept = if (_config.value == null) "the build's defaults" else "the stored copy"
                diag.info("Config", "refresh failed (${it.javaClass.simpleName}); keeping $kept")
            }
    }

    /** The day of the build speaks until the server does: for a phone's first start, and for a language it has no copy of. */
    private fun beginAsBuilt(language: String) {
        val built = arranged() ?: return
        if (language != locale()) return
        _builtControls.value = built.controls
        say(TextOverrides(language, built.strings[language].orEmpty(), _config.value?.appName))
    }

    /** [config], read in [language]; a copy of a language no longer on screen is dropped (a newer read is on its way). */
    private fun adopt(config: Config, language: String, fresh: Boolean) {
        if (language != locale()) return
        _config.value = config
        say(TextOverrides(language, config.strings, config.appName))
        if (fresh) {
            _fresh.value = config
            answeredAt = clock.nowMillis()
        }
    }

    private fun say(texts: TextOverrides) {
        TextOverrides.current = texts
        _overrides.value = texts
    }

    companion object {
        /** How old the server's last answer may be when the app comes back to the front. */
        const val STALE_AFTER_MS: Long = 3_600_000L

        /** How long the very first start waits for the server's first answer. */
        const val FIRST_ANSWER_MS: Long = 1_000L

        /** How long a `config` event's read may be put off, at random, to spread the phones' reads. */
        const val ANNOUNCED_SPREAD_MS: Long = 120_000L

        /** Reads one `config` event may cost at most. */
        const val ANNOUNCED_READS: Int = 2

        /**
         * How old the server's last answer may be when the realtime socket
         * connects again: a `config` event published while it was down is not
         * kept for it.
         */
        const val RECONNECTED_STALE_MS: Long = 15 * 60_000L
    }
}
