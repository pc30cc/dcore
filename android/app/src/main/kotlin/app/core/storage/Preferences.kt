package app.core.storage

import java.util.UUID

/**
 * The choices and markers that must survive a restart. Plain values, not
 * credentials. The language and the theme are not here: they must be known
 * before the first frame (see `AppLocales` and `TemplateStore`).
 *
 * Key names are fixed neutral constants, never derived from the brand.
 */
class Preferences(private val store: SecretStore) {
    private companion object {
        const val INSTALL_ID = "prefs.installId"
        const val PENDING_SIGN_OUT = "session.pendingSignOut"
        const val SIGNED_IN_AS = "session.signedInAs"
        const val PHONE = "session.phone"
        const val UNITS = "prefs.units"
        const val INTRO_SEEN = "prefs.introSeen"
        const val POEM_OPENED = "prefs.poemOpened"
        const val PLACE_TOLD = "prefs.placeTold"
    }

    /** The person's units choice (`auto`, `metric`, `imperial`); null until one was made here. */
    suspend fun units(): String? = store.read(UNITS)

    suspend fun setUnits(key: String) {
        store.write(UNITS, key)
    }

    /** Whether someone on this phone has gone past the welcome's first-run pages. */
    suspend fun introSeen(): Boolean = store.read(INTRO_SEEN) == "1"

    suspend fun setIntroSeen() {
        store.write(INTRO_SEEN, "1")
    }

    /** The day (since the epoch) whose ghazal was opened last; null when none was. */
    suspend fun poemOpened(): Long? = store.read(POEM_OPENED)?.toLongOrNull()

    suspend fun setPoemOpened(day: Long) {
        store.write(POEM_OPENED, day.toString())
    }

    /** When (epoch ms) the phone's place was last told to the server on its own; never the place. */
    suspend fun placeTold(): Long? = store.read(PLACE_TOLD)?.toLongOrNull()

    suspend fun setPlaceTold(at: Long?) {
        if (at == null) store.remove(PLACE_TOLD) else store.write(PLACE_TOLD, at.toString())
    }

    /**
     * A random id for this install, made on first use and sent at sign-in.
     * Not derived from the hardware and not backed up: a reinstall or a new
     * phone is a new install.
     */
    suspend fun installId(): String {
        store.read(INSTALL_ID)?.takeIf { it.isNotBlank() }?.let { return it }
        val fresh = UUID.randomUUID().toString()
        store.write(INSTALL_ID, fresh)
        return fresh
    }

    /**
     * A sign-out whose clean-up has not finished: written before the clean-up
     * starts and removed when it is done, so a process that ends half-way
     * finishes at the next launch instead of leaving notifications and the
     * push token behind.
     */
    suspend fun pendingSignOut(): Boolean = store.read(PENDING_SIGN_OUT) == "1"

    suspend fun setPendingSignOut(pending: Boolean) {
        if (pending) store.write(PENDING_SIGN_OUT, "1") else store.remove(PENDING_SIGN_OUT)
    }

    /**
     * What the account was signed in with on this phone (the number in E.164,
     * or the Google account's address), for Settings to show; sealed with the
     * session's key, never sent anywhere, forgotten at sign-out. Null when
     * this phone did not see the sign-in (an older install).
     */
    suspend fun signedInAs(): String? {
        if (signedInKnown) return signedIn
        return store.readSecret(SIGNED_IN_AS)?.takeIf { it.isNotBlank() }.also {
            signedIn = it
            signedInKnown = true
        }
    }

    /**
     * Kept in memory as well: a phone whose key store refuses the write still
     * shows it until the app restarts. A number is the account's number too
     * ([phone]); a Google sign-in leaves that unknown, null forgets both.
     */
    suspend fun rememberSignIn(identity: String?) {
        val value = identity?.takeIf { it.isNotBlank() }
        signedIn = value
        signedInKnown = true
        store.writeSecret(SIGNED_IN_AS, value)
        rememberNumber(value?.takeIf(::isNumber))
    }

    /**
     * The account's phone number (E.164) as this phone last saw it: the one
     * signed in with, or the one a number change in Settings kept. Sealed
     * like [signedInAs] and forgotten with it. An install that kept only the
     * sign-in reads that, when it was a number.
     */
    suspend fun phone(): String? {
        if (numberKnown) return number
        val stored = store.readSecret(PHONE)?.takeIf { it.isNotBlank() } ?: signedInAs()?.takeIf(::isNumber)
        number = stored
        numberKnown = true
        return stored
    }

    /** A number change was kept: the account's number, and what it signs in with when that was the old number. */
    suspend fun rememberPhone(e164: String) {
        if (signedInAs()?.let(::isNumber) == true) {
            signedIn = e164
            store.writeSecret(SIGNED_IN_AS, e164)
        }
        rememberNumber(e164)
    }

    private suspend fun rememberNumber(e164: String?) {
        number = e164
        numberKnown = true
        store.writeSecret(PHONE, e164)
    }

    private fun isNumber(identity: String): Boolean = identity.startsWith("+")

    @Volatile private var signedIn: String? = null

    @Volatile private var signedInKnown = false

    @Volatile private var number: String? = null

    @Volatile private var numberKnown = false
}
