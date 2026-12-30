package app.core.feature.settings

import androidx.annotation.StringRes
import app.core.R
import app.core.brand.Market
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.onboarding.CoarseFix
import app.core.feature.paywall.PaywallEntry
import app.core.model.AccountLocation
import app.core.model.City
import app.core.model.LocationSource
import app.core.model.LocationUpdate
import app.core.model.ProblemCodes
import app.core.model.TravelUpdate
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the «موقعیت» sheets draw. */
data class PlaceUi(
    /** The home city and any stay elsewhere, as the server last said; null until the account is read. */
    val location: AccountLocation? = null,
    /** A write is out (the home or a trip): the rows that write wait for it. */
    val busy: Boolean = false,
    /** The phone's position is being asked. */
    val locating: Boolean = false,
    /** The phone could not tell where it is: the city list says so. */
    val unavailable: Boolean = false,
    /** The phone is outside the one country the app is for: the city list says so. */
    val outside: Boolean = false,
    val query: String = "",
    val results: List<City> = emptyList(),
    val searching: Boolean = false,
    /** Why the last search found nothing to show (offline, or it failed). */
    @param:StringRes val searchError: Int? = null,
)

/**
 * Settings' «موقعیت»: where the account is, after sign-up. The home is the
 * phone's coarse position (`PUT /v1/me/location`, source gps or network) or
 * a city picked by hand (source city, which the server lets change once a
 * week); a trip (`PUT /v1/me/travel`, the plan's travel mode) shows the
 * person in another city for 1-14 days, until it ends or they end it
 * (`DELETE /v1/me/travel`). Each write answers with the place; the deck is
 * built again for it ([onChanged]). One write at a time.
 */
class PlaceSettings(
    private val api: ServerApi,
    private val scope: CoroutineScope,
    private val emit: (SettingsEvent) -> Unit,
    private val onChanged: () -> Unit,
    private val market: Market = Market.ofBuild,
) {
    private val _state = MutableStateFlow(PlaceUi())
    val state: StateFlow<PlaceUi> = _state.asStateFlow()

    private var search: Job? = null

    /** A write answered: an account read that left before it must not put the old place back. */
    private var written = false

    /** The screen came to the front, about to read the account: what that read says counts again, unless a write is on its way. */
    fun opened() {
        if (!_state.value.busy) written = false
    }

    /** The account was read. */
    fun read(location: AccountLocation?) {
        if (written) return
        _state.update { it.copy(location = location ?: AccountLocation()) }
    }

    /**
     * The phone's position from [find], asked by the screen and run in its
     * scope; leaving the screen before an answer gives the row back.
     */
    suspend fun locate(find: suspend () -> CoarseFix?) {
        if (_state.value.busy || _state.value.locating) return
        _state.update { it.copy(locating = true, unavailable = false, outside = false) }
        val fix = try {
            find()
        } catch (e: CancellationException) {
            _state.update { it.copy(locating = false) }
            throw e
        } catch (e: Exception) {
            null
        }
        _state.update { it.copy(locating = false) }
        if (fix == null) {
            couldNotLocate()
        } else {
            saveHome(LocationUpdate(lat = fix.lat, lng = fix.lng, accuracyM = fix.accuracyM, source = if (fix.fromGps) LocationSource.Gps else LocationSource.Network))
        }
    }

    /** The permission was refused, or the phone has no position: the city list, saying why. */
    fun couldNotLocate() {
        _state.update { it.copy(unavailable = true) }
        emit(SettingsEvent.PickCity)
    }

    /** A city picked by hand as the home. */
    fun setHome(city: City) = saveHome(LocationUpdate(source = LocationSource.City, cityId = city.id))

    private fun saveHome(update: LocationUpdate) {
        if (!start()) return
        scope.launch {
            runCatchingUnlessCancelled { api.updateLocation(update) }
                .onSuccess { result ->
                    finish { (it ?: AccountLocation()).copy(city = result.city, country = result.country, source = update.source) }
                }
                .onFailure { e ->
                    if (market.only != null && (e as? ApiError.Http)?.code == ProblemCodes.COUNTRY_NOT_SUPPORTED) {
                        // Somebody abroad: the home stays as it was, and its cities are offered.
                        _state.update { it.copy(busy = false, outside = true) }
                        emit(SettingsEvent.PickCity)
                    } else {
                        failed(homeFailure(e, update.source))
                    }
                }
        }
    }

    /** A trip to [city] for [days] (the plan's travel mode). */
    fun startTravel(city: City, days: Int) {
        if (!start()) return
        scope.launch {
            runCatchingUnlessCancelled { api.startTravel(TravelUpdate(cityId = city.id, days = days.coerceIn(1, TravelUpdate.MAX_DAYS))) }
                .onSuccess { place -> finish { place } }
                .onFailure { e ->
                    if ((e as? ApiError.Http)?.code == ProblemCodes.ENTITLEMENT_REQUIRED) {
                        _state.update { it.copy(busy = false) }
                        emit(SettingsEvent.NeedsPlan(PaywallEntry.TRAVEL))
                    } else {
                        failed(travelFailure(e))
                    }
                }
        }
    }

    /** Home again: the trip ends now. */
    fun endTravel() {
        if (_state.value.location?.travel == null || !start()) return
        scope.launch {
            runCatchingUnlessCancelled { api.endTravel() }
                .onSuccess { place -> finish(saved = false) { place } }
                .onFailure { e -> failed(if (e is ApiError.Network) R.string.error_offline else R.string.settings_save_failed) }
        }
    }

    /** The city list's field: cities from two letters on, a moment after the last key. */
    fun search(query: String) {
        _state.update { it.copy(query = query, searchError = null) }
        search?.cancel()
        val q = query.trim()
        if (q.length < SEARCH_MIN) {
            _state.update { it.copy(results = emptyList(), searching = false) }
            return
        }
        search = scope.launch {
            delay(SEARCH_DEBOUNCE_MS)
            _state.update { it.copy(searching = true) }
            runCatchingUnlessCancelled { api.cities(q) }
                .onSuccess { cities -> _state.update { it.copy(results = cities.take(SEARCH_RESULTS), searching = false) } }
                .onFailure { e ->
                    val why = if (e is ApiError.Network) R.string.error_offline else R.string.error_generic
                    _state.update { it.copy(results = emptyList(), searching = false, searchError = why) }
                }
        }
    }

    /** A city list opening: empty, nothing searched yet. */
    fun clearSearch() {
        search?.cancel()
        _state.update { it.copy(query = "", results = emptyList(), searching = false, searchError = null) }
    }

    private fun start(): Boolean {
        if (_state.value.busy) return false
        _state.update { it.copy(busy = true) }
        return true
    }

    private fun finish(saved: Boolean = true, place: (AccountLocation?) -> AccountLocation) {
        written = true
        _state.update { it.copy(location = place(it.location), busy = false, unavailable = false, outside = false, query = "", results = emptyList()) }
        onChanged()
        if (saved) emit(SettingsEvent.PlaceSaved)
    }

    private fun failed(@StringRes text: Int) {
        _state.update { it.copy(busy = false) }
        emit(SettingsEvent.Notice(text))
    }

    companion object {
        /** The trip lengths offered, in days; [TravelUpdate.DEFAULT_DAYS] is chosen first. */
        val TRIP_DAYS = listOf(1, 3, TravelUpdate.DEFAULT_DAYS, TravelUpdate.MAX_DAYS)

        private const val SEARCH_MIN = 2
        private const val SEARCH_DEBOUNCE_MS = 300L
        private const val SEARCH_RESULTS = 20

        /** A wait longer than this is the daily or weekly limit, not the minute's. */
        private const val SHORT_WAIT_S = 120L

        @StringRes
        internal fun homeFailure(e: Throwable, source: LocationSource): Int {
            if (e is ApiError.Network) return R.string.error_offline
            val http = e as? ApiError.Http ?: return R.string.settings_save_failed
            return when {
                http.code == ProblemCodes.RATE_LIMITED && source == LocationSource.City && (http.problem.retryAfterSeconds ?: 0) > SHORT_WAIT_S ->
                    R.string.settings_location_weekly
                http.code == ProblemCodes.RATE_LIMITED -> R.string.settings_location_wait
                else -> R.string.settings_save_failed
            }
        }

        @StringRes
        internal fun travelFailure(e: Throwable): Int {
            if (e is ApiError.Network) return R.string.error_offline
            val http = e as? ApiError.Http ?: return R.string.settings_save_failed
            return when (http.code) {
                ProblemCodes.RATE_LIMITED ->
                    if ((http.problem.retryAfterSeconds ?: 0) > SHORT_WAIT_S) R.string.settings_travel_daily else R.string.settings_location_wait
                ProblemCodes.COUNTRY_NOT_SUPPORTED -> R.string.settings_travel_closed
                ProblemCodes.LOCATION_REQUIRED -> R.string.settings_travel_home_first
                else -> R.string.settings_save_failed
            }
        }
    }
}
