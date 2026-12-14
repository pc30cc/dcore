package app.core.feature.safety

import androidx.lifecycle.viewModelScope
import app.core.common.FakeClock
import app.core.model.AccountStatus
import app.core.model.AppealStatus
import app.core.model.ModerationHistory
import app.core.model.ModerationKind
import app.core.net.ApiError
import app.core.net.SampleApi
import app.core.net.ServerApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

/**
 * The account's status against the sample backend: what stands and what is
 * over in one list, the newest first; an appeal shows on its action at once;
 * one that can no longer be filed reads the list again; a failed appeal
 * says whether it was the network.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class StandingModelTest {

    private val clock = FakeClock()
    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private class Flaky(val sample: SampleApi) : ServerApi by sample {
        var offline = false

        override suspend fun moderation(): ModerationHistory = if (offline) throw ApiError.Network(IOException("down")) else sample.moderation()

        override suspend fun appeal(actionId: String, body: String) =
            if (offline) throw ApiError.Network(IOException("down")) else sample.appeal(actionId, body)
    }

    @Test
    fun theNewestComesFirstAndAnAppealShowsOnItsAction() = runTest(dispatcher) {
        val api = Flaky(SampleApi(clock = clock))
        api.sample.setAccountStatus(AccountStatus.Suspended)
        val model = StandingModel(api)
        model.refresh()
        advanceUntilIdle()
        val items = model.state.value.items
        assertEquals(listOf(ModerationKind.Suspension, ModerationKind.Warning), items.map { it.kind })

        val warning = items.last()
        model.appeal(warning.id, "  It was a joke between friends.  ")
        assertTrue(model.state.value.sending)
        advanceUntilIdle()
        val after = model.state.value
        assertEquals(warning.id, after.sent)
        assertEquals(AppealStatus.Open, after.items.last().appeal?.status)
        model.sentShown()
        assertNull(model.state.value.sent)
        // The server has it too.
        assertEquals(AppealStatus.Open, api.moderation().history.single { it.id == warning.id }.appeal?.status)
        model.viewModelScope.cancel()
    }

    @Test
    fun anAppealThatCanNoLongerBeFiledReadsTheListAgain() = runTest(dispatcher) {
        val api = Flaky(SampleApi(clock = clock))
        val model = StandingModel(api)
        model.refresh()
        advanceUntilIdle()
        val warning = model.state.value.items.single()
        // Filed meanwhile from another phone.
        api.appeal(warning.id, "From the other phone.")
        model.appeal(warning.id, "Again.")
        advanceUntilIdle()
        val after = model.state.value
        assertNull(after.appealFailed)
        assertEquals(warning.id, after.sent)
        assertEquals(AppealStatus.Open, after.items.single().appeal?.status)
        model.viewModelScope.cancel()
    }

    @Test
    fun aFailedReadOrAppealSaysItWasTheNetwork() = runTest(dispatcher) {
        val api = Flaky(SampleApi(clock = clock))
        val model = StandingModel(api)
        api.offline = true
        model.refresh()
        advanceUntilIdle()
        assertTrue(model.state.value.failed)
        assertTrue(model.state.value.offline)

        api.offline = false
        model.refresh()
        advanceUntilIdle()
        assertTrue(model.state.value.loaded)
        val warning = model.state.value.items.single()

        api.offline = true
        model.appeal(warning.id, "Please look again.")
        advanceUntilIdle()
        assertEquals(AppealFailure.Offline, model.state.value.appealFailed)
        assertNull(model.state.value.items.single().appeal)
        model.viewModelScope.cancel()
    }

    @Test
    fun aWarningJoinsTheHistory() = runTest(dispatcher) {
        val api = Flaky(SampleApi(clock = clock))
        clock.advance(60_000)
        val action = api.sample.warn("Don't share other people's numbers.")
        val model = StandingModel(api)
        model.refresh()
        advanceUntilIdle()
        assertEquals(action.id, model.state.value.items.first().id)
        assertEquals("Don't share other people's numbers.", model.state.value.items.first().reasonText)
        model.viewModelScope.cancel()
    }
}
