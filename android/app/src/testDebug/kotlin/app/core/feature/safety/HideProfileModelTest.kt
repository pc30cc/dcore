package app.core.feature.safety

import app.core.common.FakeClock
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.net.ApiError
import app.core.net.SampleApi
import app.core.net.ServerApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

/**
 * Hiding the profile from the threatened page, against the sample backend:
 * one touch hides it for everyone and says so once the server agreed; a
 * profile already hidden reads so from the start; a change that did not go
 * leaves the profile as it was and says that.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class HideProfileModelTest {

    private val dispatcher = StandardTestDispatcher()
    private var changes = 0

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private class Flaky(val sample: SampleApi) : ServerApi by sample {
        var offline = false

        override suspend fun updateSettings(patch: SettingsPatch): Settings =
            if (offline) throw ApiError.Network(IOException("down")) else sample.updateSettings(patch)
    }

    private fun api() = Flaky(SampleApi(clock = FakeClock()))

    private suspend fun ServerApi.snoozed() = me().value.profile!!.settings.snoozed

    @Test
    fun oneTouchHidesTheProfileAndAnotherShowsItAgain() = runTest(dispatcher) {
        val api = api()
        val model = HideProfileModel(api) { changes++ }
        advanceUntilIdle()
        assertEquals(HideProfile(), model.state.value)

        model.set(true)
        assertTrue("busy while it is out", model.state.value.saving)
        advanceUntilIdle()
        assertEquals(HideProfile(hidden = true), model.state.value)
        assertTrue(api.snoozed())
        assertEquals("the deck is asked again", 1, changes)

        model.set(false)
        advanceUntilIdle()
        assertEquals(HideProfile(), model.state.value)
        assertFalse(api.snoozed())
    }

    @Test
    fun aProfileAlreadyHiddenReadsSo() = runTest(dispatcher) {
        val api = api()
        api.updateSettings(SettingsPatch(snoozed = true))
        val model = HideProfileModel(api) { changes++ }
        advanceUntilIdle()
        assertEquals(HideProfile(hidden = true), model.state.value)
        assertEquals(0, changes)
    }

    @Test
    fun aChangeThatDidNotGoLeavesTheProfileAsItWasAndSaysSo() = runTest(dispatcher) {
        val api = api()
        val model = HideProfileModel(api) { changes++ }
        advanceUntilIdle()
        api.offline = true
        model.set(true)
        advanceUntilIdle()
        assertEquals(HideProfile(failed = true), model.state.value)
        api.offline = false
        model.set(true)
        assertFalse("trying again clears the failure", model.state.value.failed)
        advanceUntilIdle()

        api.offline = true
        model.set(false)
        advanceUntilIdle()
        assertEquals("still hidden", HideProfile(hidden = true, failed = true), model.state.value)
        assertEquals(1, changes)
    }
}
