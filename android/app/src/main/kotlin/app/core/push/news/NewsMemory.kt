package app.core.push.news

import android.content.Context
import android.content.SharedPreferences
import android.os.SystemClock
import android.provider.Settings
import androidx.core.content.edit
import app.core.model.Id
import app.core.model.NewsConfig

/** A moment no clock setting moves: [millis] since the phone's [boot]th start. */
data class Uptime(val boot: Int, val millis: Long) {
    companion object {
        fun now(context: Context): Uptime = Uptime(
            boot = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, 0),
            millis = SystemClock.elapsedRealtime(),
        )
    }
}

/**
 * What this phone remembers of its news: the pushes it dealt with, how far it
 * got in the server's list, what the person and the panel chose, and when the
 * app was last in front.
 *
 * In a small file of its own that is read at once: a push, a background
 * question and the phone's start each begin with nothing of the app running,
 * and all three look here first. Ids, switches and times, never a text.
 */
class NewsMemory(private val kept: SharedPreferences) {

    private val dealtWith: ArrayDeque<Id> by lazy {
        ArrayDeque(kept.getString(IDS, null).orEmpty().split(',').filter { it.isNotEmpty() })
    }

    /** Whether the push [id] was not dealt with here before, by whichever way it came; from now on it was. */
    @Synchronized
    fun firstTime(id: Id): Boolean {
        if (id in dealtWith) return false
        dealtWith.addLast(id)
        while (dealtWith.size > MAX_IDS) dealtWith.removeFirst()
        kept.edit { putString(IDS, dealtWith.joinToString(",")) }
        return true
    }

    @Synchronized
    fun knows(id: Id): Boolean = id in dealtWith

    /** The last push of the server's list that reached this phone: the next question names it, and the server lets it and those before it go. */
    var after: Id?
        get() = kept.getString(AFTER, null)
        set(value) = kept.edit { putString(AFTER, value) }

    /** What the server's configuration said last: a question from the background has no other to go by. */
    var config: NewsConfig
        get() = NewsConfig(
            enabled = kept.getBoolean(ENABLED, false),
            checkMinutes = kept.getInt(MINUTES, NewsConfig().checkMinutes),
            live = kept.getBoolean(LIVE, false),
        )
        set(value) = kept.edit {
            // The minutes changed: the pace the server gave with its last answer is over.
            if (value.checkMinutes != kept.getInt(MINUTES, value.checkMinutes)) remove(PACE)
            putBoolean(ENABLED, value.enabled)
            putInt(MINUTES, value.checkMinutes)
            putBoolean(LIVE, value.live)
        }

    /** Seconds until the next question, as the server's last answer said; 0 before there was one. */
    var pace: Long
        get() = kept.getLong(PACE, 0)
        set(value) = kept.edit { putLong(PACE, value) }

    /** «همیشه خبرم کن»: the person's choice. It stays while the panel's switch for it is off, and holds again when that is back. */
    var always: Boolean
        get() = kept.getBoolean(ALWAYS, false)
        set(value) = kept.edit { putBoolean(ALWAYS, value) }

    /** Somebody is signed in on this phone. */
    var signedIn: Boolean
        get() = kept.getBoolean(SIGNED_IN, false)
        set(value) = kept.edit { putBoolean(SIGNED_IN, value) }

    /** The server said there is nobody to ask for (signed out elsewhere, restricted): nothing is asked until the app is opened again. */
    var halted: Boolean
        get() = kept.getBoolean(HALTED, false)
        set(value) = kept.edit { putBoolean(HALTED, value) }

    /** How often, in seconds, the phone's scheduler was told to ask; 0: it was not. */
    var scheduled: Long
        get() = kept.getLong(SCHEDULED, 0)
        set(value) = kept.edit { putLong(SCHEDULED, value) }

    /** The app is in front: how long it has been away is not a question until it leaves. */
    fun cameToFront() = kept.edit { remove(LEFT_BOOT).remove(LEFT_AT) }

    /** The app left the front at [at], having heard everything until then. */
    fun leftFront(at: Uptime) = kept.edit { putInt(LEFT_BOOT, at.boot).putLong(LEFT_AT, at.millis) }

    /**
     * How long the app has been away by [now], or null when that cannot be
     * said: the phone started anew since, the app ended while it was in front,
     * or it was cut off from the server when it was left.
     */
    fun awayMillis(now: Uptime): Long? {
        val at = kept.getLong(LEFT_AT, -1)
        if (at < 0 || kept.getInt(LEFT_BOOT, -1) != now.boot || at > now.millis) return null
        return now.millis - at
    }

    /** Signed out: only what the panel says stays, which is nobody's. */
    @Synchronized
    fun signedOut() {
        dealtWith.clear()
        kept.edit { listOf(IDS, AFTER, PACE, ALWAYS, SIGNED_IN, HALTED, LEFT_BOOT, LEFT_AT).forEach(::remove) }
    }

    companion object {
        /** A fixed neutral name: never derived from the brand. */
        private const val FILE = "push.news"

        fun of(context: Context): NewsMemory = NewsMemory(context.getSharedPreferences(FILE, Context.MODE_PRIVATE))

        /** How many pushes are remembered: more than can wait for a phone at once. */
        const val MAX_IDS = 100

        private const val IDS = "ids"
        private const val AFTER = "after"
        private const val ENABLED = "enabled"
        private const val MINUTES = "minutes"
        private const val LIVE = "live"
        private const val PACE = "pace"
        private const val ALWAYS = "always"
        private const val SIGNED_IN = "signedIn"
        private const val HALTED = "halted"
        private const val SCHEDULED = "scheduled"
        private const val LEFT_BOOT = "leftBoot"
        private const val LEFT_AT = "leftAt"
    }
}
