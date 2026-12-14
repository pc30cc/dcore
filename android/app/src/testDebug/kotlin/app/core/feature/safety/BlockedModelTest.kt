package app.core.feature.safety

import androidx.lifecycle.viewModelScope
import app.core.common.FakeClock
import app.core.model.BlockList
import app.core.model.PublicUid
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
 * The blocked list against the sample backend: the last blocked first, an
 * unblock takes the row away once answered, a failed one keeps it and says
 * why, and a failed read keeps the list it had.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class BlockedModelTest {

    private val clock = FakeClock()
    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private class Flaky(val sample: SampleApi) : ServerApi by sample {
        var offline = false

        override suspend fun unblock(target: PublicUid) {
            if (offline) throw ApiError.Network(IOException("down"))
            sample.unblock(target)
        }

        override suspend fun blocks(): BlockList = if (offline) throw ApiError.Network(IOException("down")) else sample.blocks()
    }

    @Test
    fun theLastBlockedComesFirstAndAnUnblockTakesTheRowAway() = runTest(dispatcher) {
        val api = Flaky(SampleApi(clock = clock))
        api.block("bnegar2kq7xm4")
        clock.advance(60_000)
        api.block("byasaman2kq7a")
        val model = BlockedModel(api)
        model.refresh()
        advanceUntilIdle()
        assertTrue(model.state.value.loaded)
        assertEquals(listOf("byasaman2kq7a", "bnegar2kq7xm4"), model.state.value.items.map { it.user.id })

        model.unblock("byasaman2kq7a")
        assertTrue("busy while it is out", "byasaman2kq7a" in model.state.value.unblocking)
        advanceUntilIdle()
        assertEquals(listOf("bnegar2kq7xm4"), model.state.value.items.map { it.user.id })
        assertTrue(model.state.value.unblocking.isEmpty())
        // The server agrees.
        assertEquals(listOf("bnegar2kq7xm4"), api.blocks().items.map { it.user.id })
        model.viewModelScope.cancel()
    }

    @Test
    fun aFailedUnblockKeepsTheRowAndAFailedReadKeepsTheList() = runTest(dispatcher) {
        val api = Flaky(SampleApi(clock = clock))
        api.block("bnegar2kq7xm4")
        val model = BlockedModel(api)
        model.refresh()
        advanceUntilIdle()

        api.offline = true
        model.unblock("bnegar2kq7xm4")
        advanceUntilIdle()
        assertEquals(UnblockFailure.Offline, model.state.value.unblockFailed)
        assertEquals(listOf("bnegar2kq7xm4"), model.state.value.items.map { it.user.id })
        model.failureShown()
        assertNull(model.state.value.unblockFailed)

        model.refresh()
        advanceUntilIdle()
        assertTrue(model.state.value.failed && model.state.value.offline)
        assertTrue("the list stays on screen", model.state.value.loaded)
        assertEquals(1, model.state.value.items.size)
        model.viewModelScope.cancel()
    }
}
