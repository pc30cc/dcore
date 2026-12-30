package app.core.feature.likes

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import app.core.model.Id
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * How many likes there were when the list was last looked at, one small value
 * on the phone: what came since is «جدید», also after the app was closed. The
 * server says no time for a like, so this is all there is to tell by. Only
 * the account in use is kept.
 */
internal class LikesSeen(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /** The count [account] saw last; null when it never looked (nothing is new then: everything is). */
    fun total(account: Id): Int? = prefs.getInt(account, NEVER).takeIf { it != NEVER }

    /** [total] now and after each look: another tab hears that the list was seen. */
    fun totals(account: Id): Flow<Int?> = callbackFlow {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> trySend(total(account)) }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        trySend(total(account))
        awaitClose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }.distinctUntilChanged()

    fun looked(account: Id, total: Int) {
        if (total(account) == total) return
        prefs.edit {
            clear()
            putInt(account, total)
        }
    }

    private companion object {
        const val FILE = "likes.seen"
        const val NEVER = -1
    }
}
