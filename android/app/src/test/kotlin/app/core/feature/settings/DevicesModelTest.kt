package app.core.feature.settings

import app.core.model.Id
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.SignedInDevice
import app.core.model.SignedInDevices
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.time.Instant

/** «دستگاه‌ها»: this phone first and never signed out here; another only after the question. */
@OptIn(ExperimentalCoroutinesApi::class)
class DevicesModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val at: Instant = Instant.parse("2026-12-28T10:00:00Z")
    private val other = SignedInDevice("2", "samsung SM-A546E", at, at)
    private val here = SignedInDevice("1", "Google Pixel 9", at, at, current = true)

    private inner class Api : ServerApi by unsupportedApi() {
        var error: ApiError? = null
        val ended = mutableListOf<Id>()

        override suspend fun signedInDevices(): SignedInDevices {
            error?.let { throw it }
            return SignedInDevices(listOf(other, here))
        }

        override suspend fun signOutDevice(id: Id) {
            ended += id
            error?.let { throw it }
        }
    }

    private val api = Api()
    private val model by lazy { DevicesModel(api) }

    @Test
    fun thisPhoneIsFirstAndIsNotAskedAbout() = runTest(dispatcher) {
        model.read()
        advanceUntilIdle()
        assertEquals(listOf(here, other), model.state.value.devices)
        model.ask(here)
        assertNull(model.state.value.asking)
    }

    @Test
    fun anotherIsSignedOutOnlyAfterTheQuestion() = runTest(dispatcher) {
        model.read()
        advanceUntilIdle()
        model.ask(other)
        assertEquals(emptyList<Id>(), api.ended)
        model.signOut()
        advanceUntilIdle()
        assertEquals(listOf("2"), api.ended)
        assertEquals(listOf(here), model.state.value.devices)
    }

    @Test
    fun aFailureKeepsTheDeviceAndSaysSoButOneAlreadyGoneLeaves() = runTest(dispatcher) {
        model.read()
        advanceUntilIdle()
        api.error = ApiError.Network(IOException("down"))
        model.ask(other)
        model.signOut()
        advanceUntilIdle()
        assertEquals(DevicesProblem.Offline, model.state.value.problem)
        assertEquals(listOf(here, other), model.state.value.devices)

        api.error = ApiError.Http(404, Problem.of(404, ProblemCodes.NOT_FOUND))
        model.ask(other)
        model.signOut()
        advanceUntilIdle()
        assertNull(model.state.value.problem)
        assertEquals(listOf(here), model.state.value.devices)
    }
}
