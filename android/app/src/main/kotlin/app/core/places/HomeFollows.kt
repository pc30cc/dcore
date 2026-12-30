package app.core.places

import app.core.common.Clock
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.onboarding.CoarseFix
import app.core.model.AccountLocation
import app.core.model.City
import app.core.model.LocationSource
import app.core.model.LocationUpdate
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.storage.Preferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex

/**
 * Somebody who moves to another city is shown there without opening
 * «موقعیت»: while the app is in front, now and then, the phone's coarse
 * position goes to the server as it did in sign-up.
 *
 * Nothing is asked for it: without the permission given then, nothing
 * happens. A city picked by hand stays where the person put it
 * ([AccountLocation.source]), and so does the home of somebody who is outside
 * the countries the app is for. A move to another city is said once
 * ([moved]) and builds the deck again; a move inside it is not.
 */
class HomeFollows(
    private val api: ServerApi,
    private val preferences: Preferences,
    private val permitted: () -> Boolean,
    /** The phone's position as it is now, or null when it cannot tell. */
    private val find: suspend () -> CoarseFix?,
    private val clock: Clock,
    /** The deck no longer fits: the person is in another city. */
    private val onMoved: () -> Unit,
    /** How long one look at the place holds; null: never look. */
    private val every: () -> Long? = { EVERY_MS },
    private val diag: Diag = Diag.Silent,
) {
    private val lock = Mutex()
    private val _moved = MutableStateFlow<City?>(null)

    /** The city the home moved to by itself, until it was said ([said]). */
    val moved: StateFlow<City?> = _moved.asStateFlow()

    /** Not before (epoch ms), after a try that brought nothing. */
    private var notBefore = 0L

    /** The main screens came to the front. Cancelled when they leave it; the next time tries again. */
    suspend fun check() {
        if (!lock.tryLock()) return
        try {
            runCatchingUnlessCancelled { look() }.onFailure { e ->
                notBefore = clock.nowMillis() + AGAIN_MS
                diag.info(AREA, "place not told (${(e as? ApiError.Http)?.code ?: e.javaClass.simpleName})")
            }
        } finally {
            lock.unlock()
        }
    }

    private suspend fun look() {
        val hold = every() ?: return
        val now = clock.nowMillis()
        // A clock set back holds neither of them for ever.
        if (notBefore - now in 1..AGAIN_MS) return
        if (preferences.placeTold()?.let { now - it in 0 until hold } == true) return
        if (!permitted()) return
        if (!(api.cachedMe() ?: api.me().value).location.follows()) return preferences.setPlaceTold(now)
        val fix = find()
        if (fix == null) {
            notBefore = now + AGAIN_MS
            return
        }
        // Asked again: a city may have been picked by hand while the phone was looking.
        val home = api.me().value.location?.takeIf { it.follows() } ?: return preferences.setPlaceTold(now)
        val source = if (fix.fromGps) LocationSource.Gps else LocationSource.Network
        val result = try {
            api.updateLocation(LocationUpdate(lat = fix.lat, lng = fix.lng, source = source, accuracyM = fix.accuracyM))
        } catch (e: ApiError.Http) {
            // Abroad, or told a moment ago: as good as told.
            if (e.status in 400..499) preferences.setPlaceTold(now)
            throw e
        }
        preferences.setPlaceTold(now)
        val city = result.city ?: return
        // On a trip the person is shown, and sees people, somewhere else anyway.
        if (city.id == home.city?.id || home.travel != null) return
        _moved.value = city
        onMoved()
    }

    /** [moved] was shown. */
    fun said() {
        _moved.value = null
    }

    /** Signed out: the next account on this phone is looked at on its own. */
    suspend fun clear() {
        _moved.value = null
        notBefore = 0
        preferences.setPlaceTold(null)
    }

    private fun AccountLocation?.follows(): Boolean = this?.source == LocationSource.Gps || this?.source == LocationSource.Network

    companion object {
        const val EVERY_MS = 6L * 60 * 60 * 1000

        /** After a try that brought nothing (no position indoors, no network). */
        const val AGAIN_MS = 15L * 60 * 1000

        /** How long the phone may look for itself: nobody waits for it. */
        const val FIND_MS = 10_000L

        private const val AREA = "Place"
    }
}
