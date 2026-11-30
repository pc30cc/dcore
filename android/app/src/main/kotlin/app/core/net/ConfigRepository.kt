package app.core.net

import app.core.common.Clock
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.i18n.TextOverrides
import app.core.model.Config
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The server's `GET /v1/config`, in the app's language.
 *
 * The stored copy is shown at once; then one conditional request
 * (`If-None-Match`) refreshes it. An unchanged document costs the server a 304
 * and nothing more. A failed refresh keeps the stored copy (or, on a first
 * launch offline, the build's defaults): nothing on screen waits for it.
 *
 * The copy follows the language: a switch recreates the activity, whose
 * [start] then reads the document of the new language (its stored copy
 * first). A copy is asked again when the app comes back to the front and the
 * last answer is older than an hour ([refreshIfStale]), so the panel's
 * changes (catalogue, texts, maintenance, minimum version) reach a running
 * app without a restart.
 */
class ConfigRepository(
    private val api: ServerApi,
    private val scope: CoroutineScope,
    private val diag: Diag,
    private val clock: Clock = Clock.System,
    private val locale: () -> String,
) {
    private val _config = MutableStateFlow<Config?>(null)

    /** Null until a stored or fresh copy exists. */
    val config: StateFlow<Config?> = _config.asStateFlow()

    private val _fresh = MutableStateFlow<Config?>(null)

    /** The last copy the server itself sent in this process; null until one arrived (never the stored copy). */
    val fresh: StateFlow<Config?> = _fresh.asStateFlow()

    private val _overrides = MutableStateFlow(TextOverrides.Empty)

    /** The panel's text overrides of the copy in [config], in that copy's language; empty until a copy names some. */
    val overrides: StateFlow<TextOverrides> = _overrides.asStateFlow()

    private val started = AtomicBoolean(false)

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

    private fun load(language: String) {
        requested = language
        // The last answer was in the language before: until this one's answer comes, the copy counts as stale.
        answeredAt = null
        loading?.cancel()
        loading = scope.launch {
            runCatchingUnlessCancelled { api.cachedConfig(language) }.getOrNull()?.let { adopt(it, language, fresh = false) }
            fetch(language)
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

    /** [config], read in [language]; a copy of a language no longer on screen is dropped (a newer read is on its way). */
    private fun adopt(config: Config, language: String, fresh: Boolean) {
        if (language != locale()) return
        _config.value = config
        val texts = TextOverrides(language, config.strings, config.appName)
        TextOverrides.current = texts
        _overrides.value = texts
        if (fresh) {
            _fresh.value = config
            answeredAt = clock.nowMillis()
        }
    }

    companion object {
        /** How old the server's last answer may be when the app comes back to the front. */
        const val STALE_AFTER_MS: Long = 3_600_000L
    }
}
