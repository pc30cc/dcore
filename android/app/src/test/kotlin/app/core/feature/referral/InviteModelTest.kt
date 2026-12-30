package app.core.feature.referral

import androidx.lifecycle.viewModelScope
import app.core.common.Diag
import app.core.model.Problem
import app.core.model.ReferralInfo
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.storage.MemorySecretStore
import app.core.store.InstallReferrer
import app.core.testing.unsupportedApi
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The invitation's read: one that fails says whether it was the connection, and never takes a ticket that is there off the page. */
@OptIn(ExperimentalCoroutinesApi::class)
class InviteModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private class ReadApi : ServerApi by unsupportedApi() {
        var answer: () -> ReferralInfo = { ReferralInfo() }

        override suspend fun referral(): ReferralInfo = answer()
    }

    @Test
    fun aFailedReadSaysWhyAndLeavesTheTicket() = runTest(dispatcher) {
        val api = ReadApi()
        val model = InviteModel(Referrals(api, MemorySecretStore(), InstallReferrer.None, Diag.Silent))
        fun read(answer: () -> ReferralInfo): InviteState {
            api.answer = answer
            model.load()
            runCurrent()
            return model.state.value
        }

        val offline = read { throw ApiError.Network(IOException("down")) }
        assertTrue(offline.failed && offline.offline)
        val refused = read { throw ApiError.Http(503, Problem.of(503, "unavailable")) }
        assertTrue(refused.failed)
        assertFalse(refused.offline)

        val there = read { ReferralInfo(enabled = true, code = "K7M2Q9TX") }
        assertFalse(there.failed)
        assertEquals("K7M2Q9TX", there.info?.code)
        val later = read { throw ApiError.Network(IOException("down")) }
        assertFalse(later.failed)
        assertEquals("K7M2Q9TX", later.info?.code)
        model.viewModelScope.cancel()
    }
}
