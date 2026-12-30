package app.core.places

import app.core.common.FakeClock
import app.core.feature.onboarding.CoarseFix
import app.core.model.AccountLocation
import app.core.model.City
import app.core.model.LocationResult
import app.core.model.LocationSource
import app.core.model.LocationUpdate
import app.core.model.Me
import app.core.model.Problem
import app.core.model.Travel
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.net.ServerApi
import app.core.storage.MemorySecretStore
import app.core.storage.Preferences
import app.core.testing.unsupportedApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.time.Instant

/** The home that goes where the phone is: when it is looked at, what is left alone, and what is said. */
class HomeFollowsTest {
    private val tehran = City(112931, "تهران")
    private val shiraz = City(115019, "شیراز")

    private inner class Api(var home: AccountLocation?) : ServerApi by unsupportedApi() {
        val told = mutableListOf<LocationUpdate>()
        var reads = 0
        var there: City? = shiraz
        var failure: ApiError? = null

        override suspend fun cachedMe(): Me? = null

        override suspend fun me(): Fetched<Me> {
            reads++
            return Fetched(Me(id = "aaaaaaaaaaaaa", location = home), true)
        }

        override suspend fun updateLocation(update: LocationUpdate): LocationResult {
            told += update
            failure?.let { throw it }
            home = home?.copy(city = there, source = update.source)
            return LocationResult(there, "IR")
        }
    }

    private inner class Rig(home: AccountLocation?) {
        val api = Api(home)
        val clock = FakeClock()
        val preferences = Preferences(MemorySecretStore())
        var permitted = true
        var every: Long? = HomeFollows.EVERY_MS
        var looks = 0
        var rebuilt = 0
        var fix: suspend () -> CoarseFix? = { CoarseFix(29.61, 52.53, 900, fromGps = false) }
        val follows = HomeFollows(api, preferences, { permitted }, { looks++; fix() }, clock, onMoved = { rebuilt++ }, every = { every })
    }

    private fun byPhone(city: City = tehran) = AccountLocation(city, "IR", LocationSource.Network)

    @Test
    fun somebodyWhoMovedIsShownThereAndItIsSaidOnce() = runTest {
        val r = Rig(byPhone())
        r.follows.check()
        assertEquals(listOf(LocationUpdate(29.61, 52.53, LocationSource.Network, 900)), r.api.told)
        assertEquals(shiraz, r.follows.moved.value)
        assertEquals("the deck is built for the new city", 1, r.rebuilt)
        r.follows.said()
        assertNull(r.follows.moved.value)
    }

    @Test
    fun aMoveInsideTheCityIsToldAndNotSaid() = runTest {
        val r = Rig(byPhone())
        r.api.there = tehran
        r.follows.check()
        assertEquals(1, r.api.told.size)
        assertNull(r.follows.moved.value)
        assertEquals(0, r.rebuilt)
    }

    @Test
    fun aCityPickedByHandStaysAndThePhoneIsNotEvenAsked() = runTest {
        for (home in listOf(AccountLocation(tehran, "IR", LocationSource.City), AccountLocation(), null)) {
            val r = Rig(home)
            r.follows.check()
            assertEquals(0, r.looks)
            assertTrue(r.api.told.isEmpty())
        }
    }

    @Test
    fun aCityPickedWhileThePhoneLooksStaysToo() = runTest {
        val r = Rig(byPhone())
        val found = CompletableDeferred<CoarseFix?>()
        r.fix = { found.await() }
        val job = launch { r.follows.check() }
        runCurrent()
        r.api.home = AccountLocation(tehran, "IR", LocationSource.City)
        found.complete(CoarseFix(29.61, 52.53, 900, false))
        job.join()
        assertTrue(r.api.told.isEmpty())
        assertNull(r.follows.moved.value)
    }

    @Test
    fun withoutThePermissionNothingHappensAndNothingIsAsked() = runTest {
        val r = Rig(byPhone())
        r.permitted = false
        r.follows.check()
        assertEquals(0, r.looks)
        assertEquals(0, r.api.reads)
        // Allowed later: at once, not hours later.
        r.permitted = true
        r.follows.check()
        assertEquals(1, r.api.told.size)
    }

    @Test
    fun onceInSixHoursAndNeverWhenItIsOff() = runTest {
        val r = Rig(byPhone())
        r.every = null
        r.follows.check()
        assertEquals(0, r.looks)
        r.every = HomeFollows.EVERY_MS

        r.follows.check()
        r.clock.advance(HomeFollows.EVERY_MS - 1)
        r.follows.check()
        assertEquals(1, r.looks)
        r.clock.advance(1)
        r.follows.check()
        assertEquals(2, r.looks)
        // A phone whose clock was set back a year is not held for a year.
        r.clock.advance(-365L * 24 * 3_600_000)
        r.follows.check()
        assertEquals(3, r.looks)
    }

    @Test
    fun aPhoneThatCannotTellIsAskedAgainAQuarterOfAnHourLater() = runTest {
        val r = Rig(byPhone())
        val here = r.fix
        r.fix = { null }
        r.follows.check()
        r.follows.check()
        assertEquals("not at every return to the app", 1, r.looks)
        r.fix = here
        r.clock.advance(HomeFollows.AGAIN_MS)
        r.follows.check()
        assertEquals(1, r.api.told.size)
    }

    @Test
    fun anUnreachedServerIsToldLaterAndARefusalIsNotRepeated() = runTest {
        val r = Rig(byPhone())
        r.api.failure = ApiError.Network(IOException("offline"))
        r.follows.check()
        assertNull(r.follows.moved.value)
        // Abroad: the server keeps the home it has, and is left alone for hours.
        r.api.failure = ApiError.Http(403, Problem.of(403, "country_not_supported"))
        r.clock.advance(HomeFollows.AGAIN_MS)
        r.follows.check()
        r.clock.advance(HomeFollows.AGAIN_MS)
        r.follows.check()
        assertEquals(2, r.api.told.size)
        assertEquals(0, r.rebuilt)
    }

    @Test
    fun onATripTheHomeMovesQuietly() = runTest {
        val r = Rig(byPhone().copy(travel = Travel(City(418863, "اصفهان"), Instant.EPOCH)))
        r.follows.check()
        assertEquals(1, r.api.told.size)
        assertNull(r.follows.moved.value)
        assertEquals(0, r.rebuilt)
    }

    @Test
    fun theNextAccountIsLookedAtOnItsOwn() = runTest {
        val r = Rig(byPhone())
        r.follows.check()
        r.follows.clear()
        assertNull("another person's move is not told to them", r.follows.moved.value)
        r.follows.check()
        assertEquals(2, r.looks)
    }
}
