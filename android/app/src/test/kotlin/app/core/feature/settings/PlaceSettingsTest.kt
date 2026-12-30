package app.core.feature.settings

import app.core.R
import app.core.brand.Market
import app.core.feature.onboarding.CoarseFix
import app.core.feature.paywall.PaywallEntry
import app.core.model.AccountLocation
import app.core.model.City
import app.core.model.LocationResult
import app.core.model.LocationSource
import app.core.model.LocationUpdate
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.Travel
import app.core.model.TravelUpdate
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.time.Instant

@OptIn(ExperimentalCoroutinesApi::class)
class PlaceSettingsTest {

    private val tehran = City(1, "Tehran", "IR")
    private val shiraz = City(2, "Shiraz", "IR")
    private val istanbul = City(3, "Istanbul", "TR")
    private val until = Instant.parse("2026-12-18T09:30:00Z")

    /** The location routes, in memory, with a request log and the next answer scripted. */
    private class PlaceApi : ServerApi by unsupportedApi() {
        val log = mutableListOf<Any>()
        var fail: Throwable? = null
        var gate: CompletableDeferred<Unit>? = null
        var place = AccountLocation()
        val cities = mutableListOf<City>()

        private suspend fun answer() {
            gate?.await()
            fail?.let { fail = null; throw it }
        }

        override suspend fun updateLocation(update: LocationUpdate): LocationResult {
            log += update
            answer()
            val city = cities.firstOrNull { it.id == update.cityId } ?: cities.first()
            return LocationResult(city, city.country)
        }

        override suspend fun startTravel(update: TravelUpdate): AccountLocation {
            log += update
            answer()
            val city = cities.first { it.id == update.cityId }
            return place.copy(travel = Travel(city, Instant.parse("2026-12-18T09:30:00Z")))
        }

        override suspend fun endTravel(): AccountLocation {
            log += "end"
            answer()
            return place.copy(travel = null)
        }

        override suspend fun cities(query: String, country: String?): List<City> {
            log += "cities:$query"
            answer()
            return cities.filter { it.name.startsWith(query, ignoreCase = true) }
        }
    }

    private class Harness(scope: TestScope, val api: PlaceApi = PlaceApi(), market: Market = Market()) {
        val events = mutableListOf<SettingsEvent>()
        var changed = 0
        val place = PlaceSettings(api, scope.backgroundScope, emit = { events += it }, onChanged = { changed++ }, market = market)
    }

    private fun http(status: Int, code: String, retryAfter: Long? = null) =
        ApiError.Http(status, Problem.of(status, code, "retryAfterSeconds" to retryAfter))

    @Test
    fun aCityPickedByHandBecomesTheHomeAndTheDeckIsBuiltAgain() = runTest {
        val h = Harness(this)
        h.api.cities += listOf(tehran, shiraz)
        h.place.read(AccountLocation(tehran, "IR", LocationSource.Gps))
        h.place.setHome(shiraz)
        runCurrent()
        assertEquals(listOf<Any>(LocationUpdate(source = LocationSource.City, cityId = 2)), h.api.log)
        val location = h.place.state.value.location!!
        assertEquals(shiraz, location.city)
        assertEquals(LocationSource.City, location.source)
        assertFalse(h.place.state.value.busy)
        assertEquals(1, h.changed)
        assertEquals(listOf<SettingsEvent>(SettingsEvent.PlaceSaved), h.events)
    }

    @Test
    fun theWeeklyLimitOnAHandPickedCitySaysSoAndKeepsTheHome() = runTest {
        val h = Harness(this)
        h.api.cities += listOf(tehran, shiraz)
        h.place.read(AccountLocation(tehran, "IR", LocationSource.City))
        h.api.fail = http(429, ProblemCodes.RATE_LIMITED, retryAfter = 6 * 86_400L)
        h.place.setHome(shiraz)
        runCurrent()
        assertEquals(tehran, h.place.state.value.location?.city)
        assertEquals(0, h.changed)
        assertEquals(listOf<SettingsEvent>(SettingsEvent.Notice(R.string.settings_location_weekly)), h.events)
        assertFalse(h.place.state.value.busy)
    }

    /** Somebody who reads the app abroad: the home stays, no country is spoken of, and the list of cities comes with a word about it. */
    @Test
    fun aPhoneOutsideTheOneCountryKeepsTheHomeAndOffersItsCities() = runTest {
        val h = Harness(this, market = Market(listOf("IR")))
        h.api.cities += tehran
        h.place.read(AccountLocation(tehran, "IR", LocationSource.City))
        h.api.fail = http(403, ProblemCodes.COUNTRY_NOT_SUPPORTED)
        h.place.locate { CoarseFix(41.0, 29.0, 900, fromGps = true) }
        runCurrent()
        val now = h.place.state.value
        assertEquals(tehran, now.location?.city)
        assertTrue(now.outside)
        assertFalse(now.busy)
        assertEquals(listOf<SettingsEvent>(SettingsEvent.PickCity), h.events)
        assertEquals(0, h.changed)
        // A city that is kept ends it.
        h.place.setHome(tehran)
        runCurrent()
        assertFalse(h.place.state.value.outside)
        assertEquals(1, h.changed)
        // An app for several countries says it did not save, as before.
        val many = Harness(this)
        many.api.cities += tehran
        many.api.fail = http(403, ProblemCodes.COUNTRY_NOT_SUPPORTED)
        many.place.locate { CoarseFix(41.0, 29.0, 900, fromGps = true) }
        runCurrent()
        assertEquals(listOf<SettingsEvent>(SettingsEvent.Notice(R.string.settings_save_failed)), many.events)
        assertFalse(many.place.state.value.outside)
    }

    @Test
    fun failuresSayWhatHappened() {
        assertEquals(R.string.settings_location_wait, PlaceSettings.homeFailure(http(429, ProblemCodes.RATE_LIMITED, 30), LocationSource.City))
        assertEquals(R.string.settings_location_wait, PlaceSettings.homeFailure(http(429, ProblemCodes.RATE_LIMITED, 6 * 86_400L), LocationSource.Gps))
        assertEquals(R.string.error_offline, PlaceSettings.homeFailure(ApiError.Network(IOException("down")), LocationSource.Gps))
        assertEquals(R.string.settings_save_failed, PlaceSettings.homeFailure(http(422, ProblemCodes.FIELD_INVALID), LocationSource.City))

        assertEquals(R.string.settings_location_wait, PlaceSettings.travelFailure(http(429, ProblemCodes.RATE_LIMITED, 40)))
        assertEquals(R.string.settings_travel_daily, PlaceSettings.travelFailure(http(429, ProblemCodes.RATE_LIMITED, 20_000)))
        assertEquals(R.string.settings_travel_closed, PlaceSettings.travelFailure(http(403, ProblemCodes.COUNTRY_NOT_SUPPORTED)))
        assertEquals(R.string.settings_travel_home_first, PlaceSettings.travelFailure(http(403, ProblemCodes.LOCATION_REQUIRED)))
        assertEquals(R.string.error_offline, PlaceSettings.travelFailure(ApiError.Network(IOException("down"))))
    }

    @Test
    fun theFixTellsTheServerWhetherItCameFromGps() = runTest {
        val h = Harness(this)
        h.api.cities += tehran
        h.place.read(AccountLocation())
        h.place.locate { CoarseFix(35.7, 51.4, 900, fromGps = false) }
        runCurrent()
        assertEquals(listOf<Any>(LocationUpdate(lat = 35.7, lng = 51.4, accuracyM = 900, source = LocationSource.Network)), h.api.log)
        assertEquals(LocationSource.Network, h.place.state.value.location?.source)
        assertFalse(h.place.state.value.locating)
    }

    @Test
    fun aPhoneThatCannotTellOpensTheCityListSayingSo() = runTest {
        val h = Harness(this)
        h.place.locate { null }
        assertTrue(h.place.state.value.unavailable)
        assertFalse(h.place.state.value.locating)
        assertEquals(listOf<SettingsEvent>(SettingsEvent.PickCity), h.events)
        assertTrue(h.api.log.isEmpty())
    }

    @Test
    fun aTripShowsItsCityAndEndingItGoesHome() = runTest {
        val h = Harness(this)
        h.api.cities += istanbul
        h.api.place = AccountLocation(tehran, "IR", LocationSource.Gps)
        h.place.read(h.api.place)
        h.place.startTravel(istanbul, 3)
        runCurrent()
        assertEquals(listOf<Any>(TravelUpdate(cityId = 3, days = 3)), h.api.log)
        assertEquals(Travel(istanbul, until), h.place.state.value.location?.travel)
        assertEquals(tehran, h.place.state.value.location?.city)
        assertEquals(listOf<SettingsEvent>(SettingsEvent.PlaceSaved), h.events)

        h.place.endTravel()
        runCurrent()
        assertEquals("end", h.api.log.last())
        assertNull(h.place.state.value.location?.travel)
        assertEquals(2, h.changed)
        // Ending a trip leaves the sheet where it is: nothing to go back from.
        assertEquals(1, h.events.size)
    }

    @Test
    fun aTripPastThePlansFeatureOpensThePlansForTravel() = runTest {
        val h = Harness(this)
        h.api.cities += istanbul
        h.place.read(AccountLocation(tehran, "IR"))
        h.api.fail = http(403, ProblemCodes.ENTITLEMENT_REQUIRED)
        h.place.startTravel(istanbul, TravelUpdate.DEFAULT_DAYS)
        runCurrent()
        assertEquals(listOf<SettingsEvent>(SettingsEvent.NeedsPlan(PaywallEntry.TRAVEL)), h.events)
        assertNull(h.place.state.value.location?.travel)
        assertFalse(h.place.state.value.busy)
        assertEquals(0, h.changed)
    }

    @Test
    fun oneWriteAtATimeAndNoEndWithoutATrip() = runTest {
        val h = Harness(this)
        h.api.cities += listOf(tehran, shiraz, istanbul)
        h.place.read(AccountLocation(tehran, "IR"))
        h.place.endTravel()
        runCurrent()
        assertTrue("no trip, nothing sent", h.api.log.isEmpty())

        h.api.gate = CompletableDeferred()
        h.place.setHome(shiraz)
        runCurrent()
        assertTrue(h.place.state.value.busy)
        h.place.startTravel(istanbul, 7)
        h.place.setHome(tehran)
        runCurrent()
        assertEquals(1, h.api.log.size)
        h.api.gate!!.complete(Unit)
        runCurrent()
        assertFalse(h.place.state.value.busy)
        assertEquals(shiraz, h.place.state.value.location?.city)
    }

    @Test
    fun anAccountReadThatLeftBeforeAWriteDoesNotPutTheOldPlaceBack() = runTest {
        val h = Harness(this)
        h.api.cities += listOf(tehran, shiraz)
        h.place.setHome(shiraz)
        runCurrent()
        h.place.read(AccountLocation(tehran, "IR"))
        assertEquals(shiraz, h.place.state.value.location?.city)
    }

    @Test
    fun theCityListSearchesFromTwoLettersAMomentAfterTheLastKey() = runTest {
        val h = Harness(this)
        h.api.cities += listOf(tehran, shiraz, istanbul)
        // The place's work runs in the background scope, which advanceUntilIdle leaves alone: time is moved by hand.
        h.place.search("T")
        advanceTimeBy(1_000)
        runCurrent()
        assertTrue(h.api.log.isEmpty())
        h.place.search("Te")
        advanceTimeBy(100)
        h.place.search("Teh")
        advanceTimeBy(250)
        runCurrent()
        assertTrue("still typing", h.api.log.isEmpty())
        advanceTimeBy(60)
        runCurrent()
        assertEquals(listOf<Any>("cities:Teh"), h.api.log)
        assertEquals(listOf(tehran), h.place.state.value.results)

        h.api.fail = ApiError.Network(IOException("down"))
        h.place.search("Shi")
        advanceTimeBy(301)
        runCurrent()
        assertEquals(R.string.error_offline, h.place.state.value.searchError)
        assertTrue(h.place.state.value.results.isEmpty())

        h.place.clearSearch()
        assertEquals("", h.place.state.value.query)
        assertNull(h.place.state.value.searchError)
    }

    @Test
    fun leavingWhileThePhoneLooksGivesTheRowBack() = runTest {
        val h = Harness(this)
        val never = CompletableDeferred<CoarseFix?>()
        val job = launch { h.place.locate { never.await() } }
        runCurrent()
        assertTrue(h.place.state.value.locating)
        job.cancel()
        runCurrent()
        assertFalse(h.place.state.value.locating)
        assertTrue(h.api.log.isEmpty())
    }
}
