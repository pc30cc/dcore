package app.core.push

import app.core.common.Clock
import app.core.common.Diag
import app.core.model.DeviceUpdate
import app.core.model.NewsMode
import app.core.model.PublicUid
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.storage.SecretStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import java.io.IOException
import java.security.MessageDigest

/**
 * The last registration the server accepted: a digest of it, when it was
 * sent, and, when it named a token, how it said this phone asks for its news.
 */
data class LastRegistration(val fingerprint: String, val at: Long, val asksBesideToken: NewsMode? = null)

/** What the registrar keeps between launches: plain values, never the token itself. */
interface PushState {
    suspend fun lastRegistration(): LastRegistration?
    suspend fun setLastRegistration(last: LastRegistration?)

    /** Since when Google has given this phone no token, though its services are there; null while it gives one. */
    suspend fun tokenlessSince(): Long?
    suspend fun setTokenlessSince(at: Long?)

    /** Whether the server still has to hear what this phone last had to tell it. */
    suspend fun owed(): Boolean
    suspend fun setOwed(owed: Boolean)

    /** Who the phone is registered for, so a background token rotation can register again without the UI. */
    suspend fun account(): PublicUid?
    suspend fun setAccount(account: PublicUid?)
}

/** [PushState] in the app's key-value store, under fixed neutral names. */
class StoredPushState(private val store: SecretStore) : PushState {
    override suspend fun lastRegistration(): LastRegistration? {
        val kept = store.read(LAST)?.split('@') ?: return null
        val fingerprint = kept[0].takeIf { it.isNotEmpty() } ?: return null
        val at = kept.getOrNull(1)?.toLongOrNull() ?: return null
        return LastRegistration(fingerprint, at, kept.getOrNull(2)?.let { asks -> NewsMode.entries.firstOrNull { it.wire == asks } })
    }

    override suspend fun setLastRegistration(last: LastRegistration?) {
        if (last == null) return store.remove(LAST)
        store.write(LAST, listOfNotNull(last.fingerprint, last.at.toString(), last.asksBesideToken?.wire).joinToString("@"))
    }

    override suspend fun tokenlessSince(): Long? = store.read(TOKENLESS)?.toLongOrNull()

    override suspend fun setTokenlessSince(at: Long?) {
        if (at == null) store.remove(TOKENLESS) else store.write(TOKENLESS, at.toString())
    }

    override suspend fun owed(): Boolean = store.read(OWED) != null

    override suspend fun setOwed(owed: Boolean) {
        if (owed) store.write(OWED, "1") else store.remove(OWED)
    }

    override suspend fun account(): PublicUid? = store.read(ACCOUNT)?.takeIf { it.isNotBlank() }

    override suspend fun setAccount(account: PublicUid?) {
        if (account == null) store.remove(ACCOUNT) else store.write(ACCOUNT, account)
    }

    private companion object {
        const val LAST = "push.lastRegistration"
        const val TOKENLESS = "push.tokenlessSince"
        const val OWED = "push.owed"
        const val ACCOUNT = "push.account"
    }
}

/** What a registration found; for the log and the tests. */
enum class PushResult { REGISTERED, UNCHANGED, SIGNED_OUT, RETRY_LATER }

/**
 * This phone's push registration (`PUT /v1/devices/current`), kept true and
 * sent only when it changes.
 *
 * The registration is the token (null on a phone without Google Play
 * services: the server then knows not to try), whether the person allows
 * notifications, the app version, the language the server writes push texts
 * in, and how the phone asks for its news itself (push/news). Its SHA-256
 * fingerprint, with the account, is what "changed" is measured against: the
 * same registration is sent again only after [REFRESH_MS] (weekly), which
 * keeps the server's row fresh and costs nothing in between. Calling [sync]
 * on every return to the front is therefore free.
 *
 * Play services being there does not mean that Google gives a token: where
 * its servers are out of reach none ever comes. A phone that asks for its
 * news registers without one then, or the server would put nothing by for
 * it; the token is still asked for, and registered when it comes. Nobody
 * waits for Google longer than [GOOGLE_WAIT_MS], a sign-out least of all.
 *
 * Sign-out clears the token on the server while the session still exists,
 * then deletes it here, so one person's notifications cannot reach the next
 * person on the same phone.
 */
class PushRegistrar(
    private val api: ServerApi,
    private val transport: PushTransport,
    private val state: PushState,
    private val notificationsEnabled: () -> Boolean,
    private val appVersion: String,
    private val locale: () -> String,
    private val clock: Clock = Clock.System,
    private val diag: Diag = Diag.Android,
    /** How this phone asks for its news itself, beside Google's pushes. */
    private val news: () -> NewsMode = { NewsMode.None },
    /** Hands a failed registration to WorkManager, to try again once there is a network. */
    private val scheduleRetry: () -> Unit = {},
) {
    private val lock = Mutex()

    /** Signed in (or the account changed): register for it. Null when nobody is. */
    suspend fun bind(account: PublicUid?, reason: String): PushResult {
        if (state.account() != account) {
            state.setAccount(account)
            state.setLastRegistration(null)
        }
        return sync(reason)
    }

    /**
     * Brings the server's view of this device in line with the phone's.
     * Safe to call as often as anything may have changed.
     */
    suspend fun sync(reason: String): PushResult = lock.withLock {
        val account = state.account() ?: return@withLock PushResult.SIGNED_OUT
        val availability = transport.availability()
        val asks = news()
        val last = state.lastRegistration()?.takeIf { clock.nowMillis() - it.at < REFRESH_MS }
        var tokenless = false
        val token = if (availability == PushAvailability.AVAILABLE) {
            try {
                google { transport.token() }.also { if (state.tokenlessSince() != null) state.setTokenlessSince(null) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                diag.warn(AREA, "no push token yet: ${e.javaClass.simpleName}")
                if (state.tokenlessSince() == null) state.setTokenlessSince(clock.nowMillis())
                scheduleRetry()
                // Google was the only way, or the server knows this phone by an earlier token and by how it asks: that stands.
                if (asks == NewsMode.None || last?.asksBesideToken == asks) return@withLock settled(PushResult.RETRY_LATER)
                tokenless = true
                null
            }
        } else {
            null
        }
        val update = DeviceUpdate(
            pushToken = token,
            notificationsEnabled = notificationsEnabled(),
            appVersion = appVersion,
            locale = locale(),
            news = asks,
        )
        val fingerprint = fingerprint(account, update)
        if (last?.fingerprint == fingerprint) return@withLock settled(if (tokenless) PushResult.RETRY_LATER else PushResult.UNCHANGED)
        // Until the server has said that it got it, whatever ends this on the way.
        state.setOwed(true)
        try {
            api.updateDevice(update)
            state.setLastRegistration(LastRegistration(fingerprint, clock.nowMillis(), asks.takeIf { token != null }))
            // The token is never logged; its digest's first characters tell
            // two registrations apart in a field report.
            diag.info(AREA, "registered ($reason, ${availability.name.lowercase()}, news ${asks.wire}), #${fingerprint.take(6)}")
            settled(if (tokenless) PushResult.RETRY_LATER else PushResult.REGISTERED)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError.Unauthorized) {
            PushResult.SIGNED_OUT
        } catch (e: ApiError) {
            diag.warn(AREA, "registration failed ($reason): ${e.code ?: e.javaClass.simpleName}")
            scheduleRetry()
            // A refusal is an answer: the same again with every question would only hear it again.
            if (e is ApiError.Http && e.status < 500) settled(PushResult.RETRY_LATER) else PushResult.RETRY_LATER
        }
    }

    private suspend fun settled(result: PushResult): PushResult {
        if (state.owed()) state.setOwed(false)
        return result
    }

    /**
     * Tells the server what it did not get before; free while there is no
     * such thing. For whoever is about to ask it something: the worker that
     * repeats a failed registration waits for a network over which Google has
     * answered. Where none is, nobody else would ever tell the server that
     * this phone asks for its news, and it puts nothing by for one that did
     * not say so.
     */
    suspend fun tellOwed() {
        if (state.owed()) sync("owed")
    }

    /** FCM handed out a new token: the next sync registers it. */
    suspend fun onNewToken(): PushResult = sync("token rotated")

    /**
     * Before the session is revoked: the server forgets this device's token.
     * Best effort: a phone offline at sign-out still deletes the token
     * afterwards ([afterSignOut]), which is what actually stops delivery.
     */
    suspend fun beforeSignOut() {
        lock.withLock {
            if (state.account() == null) return@withLock
            val cleared = try {
                api.updateDevice(DeviceUpdate(pushToken = null, notificationsEnabled = false, appVersion = appVersion, locale = locale(), news = NewsMode.None))
                true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                false
            }
            // Forgotten now, not only after: if the sign-out then fails, the
            // person is still signed in and the next sync must register again.
            state.setLastRegistration(null)
            diag.info(AREA, "sign-out: token ${if (cleared) "cleared on the server" else "not cleared on the server"}")
        }
    }

    /** After the session is gone: forget who this phone was registered for, and the token. */
    suspend fun afterSignOut() {
        lock.withLock {
            state.setAccount(null)
            state.setLastRegistration(null)
            state.setOwed(false)
        }
        try {
            google { transport.deleteToken() }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            diag.warn(AREA, "sign-out: the token is not deleted yet: ${e.javaClass.simpleName}")
        }
    }

    /**
     * What Google's services answer to [ask], for as long as somebody can be
     * kept waiting. Where Google's servers are out of reach they take half a
     * minute to say so. What was asked of them goes on without us: a token
     * that comes after all is told to the messaging service ([onNewToken]),
     * and one on its way out still goes.
     */
    private suspend fun <T> google(ask: suspend () -> T): T {
        val answer = withTimeoutOrNull(GOOGLE_WAIT_MS) { Answer(ask()) } ?: throw IOException("no answer")
        return answer.value
    }

    private class Answer<T>(val value: T)

    private fun fingerprint(account: PublicUid, update: DeviceUpdate): String {
        val text = listOf(account, update.pushToken ?: "-", update.notificationsEnabled.toString(), update.appVersion, update.locale, update.news?.wire.orEmpty())
            .joinToString("|")
        return MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }
    }

    companion object {
        private const val AREA = "Push"

        /** How long an unchanged registration stands before it is sent again. */
        const val REFRESH_MS = 7L * 24 * 60 * 60 * 1000

        /** How long Google's services are waited for: long enough for a token on a slow network. */
        const val GOOGLE_WAIT_MS = 5_000L
    }
}
