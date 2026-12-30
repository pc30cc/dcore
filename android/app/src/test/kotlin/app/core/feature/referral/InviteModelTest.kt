package app.core.feature.referral

import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.Diag
import app.core.model.Problem
import app.core.model.ReferralInfo
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.storage.MemorySecretStore
import app.core.store.InstallReferrer
import app.core.testing.unsupportedApi
import java.io.IOException
import java.time.Instant
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The invitation's read: one that fails says whether it was the connection,
 * and never takes a ticket that is there off the page; the ticket is made
 * out in the account's own name, its QR code away from the main thread; and
 * a code given somewhere else is known here too.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(AndroidJUnit4::class)
class InviteModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private class ReadApi : ServerApi by unsupportedApi() {
        var answer: () -> ReferralInfo = { ReferralInfo() }

        override suspend fun referral(): ReferralInfo = answer()

        override suspend fun claimReferral(code: String) = Unit
    }

    private fun referrals(api: ServerApi) = Referrals(api, MemorySecretStore(), InstallReferrer.None, Diag.Silent)

    @Test
    fun aFailedReadSaysWhyAndLeavesTheTicket() = runTest(dispatcher) {
        val api = ReadApi()
        val model = InviteModel(referrals(api), ownName = { null }, work = dispatcher)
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

    @Test
    fun theTicketIsMadeOutInTheAccountsNameWithItsCodeForACamera() = runTest(dispatcher) {
        val api = ReadApi()
        api.answer = { ReferralInfo(enabled = true, code = "K7M2Q9TX", link = "https://link.example.com/i/K7M2Q9TX") }
        val work = StandardTestDispatcher(testScheduler, name = "work")
        var worked = false
        val counting = object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) {
                worked = true
                work.dispatch(context, block)
            }
        }
        val model = InviteModel(referrals(api), ownName = { " Sara " }, work = counting)
        model.load()
        runCurrent()
        val state = model.state.value
        assertEquals("Sara", state.name)
        assertEquals("K7M2Q9TX", state.info?.code)
        assertNotNull(state.qr)
        assertTrue(worked)
        // Another read of the same link keeps the picture it has.
        model.load()
        runCurrent()
        assertSame(state.qr, model.state.value.qr)
        model.viewModelScope.cancel()
    }

    @Test
    fun aNameThatCannotBeReadLeavesTheTicketWithoutOne() = runTest(dispatcher) {
        val api = ReadApi()
        api.answer = { ReferralInfo(enabled = true, code = "K7M2Q9TX", link = "https://link.example.com/i/K7M2Q9TX") }
        val model = InviteModel(referrals(api), ownName = { throw IOException("down") }, work = dispatcher)
        model.load()
        runCurrent()
        assertNull(model.state.value.name)
        assertEquals("K7M2Q9TX", model.state.value.info?.code)
        model.viewModelScope.cancel()
    }

    @Test
    fun aCodeGivenElsewhereIsNotAskedForHere() = runTest(dispatcher) {
        val api = ReadApi()
        api.answer = { ReferralInfo(enabled = true, code = "K7M2Q9TX", claimUntil = Instant.parse("2026-01-08T00:00:00Z")) }
        val referrals = referrals(api)
        val model = InviteModel(referrals, ownName = { null }, work = dispatcher)
        model.load()
        runCurrent()
        assertNotNull(model.state.value.info?.claimUntil)
        referrals.claim("H4WJ8NRB")
        runCurrent()
        assertNull(model.state.value.info?.claimUntil)
        model.viewModelScope.cancel()
    }

    @Test
    fun aNameThatCouldNotBeReadIsAskedForAgainWithTheTicket() = runTest(dispatcher) {
        val api = ReadApi()
        var down = true
        api.answer = { if (down) throw ApiError.Network(IOException("down")) else ReferralInfo(enabled = true, code = "K7M2Q9TX", link = "https://link.example.com/i/K7M2Q9TX") }
        val model = InviteModel(referrals(api), ownName = { if (down) throw IOException("down") else "Sara" }, work = dispatcher)
        model.load()
        runCurrent()
        assertTrue(model.state.value.offline)
        down = false
        model.load()
        runCurrent()
        assertEquals("K7M2Q9TX", model.state.value.info?.code)
        assertEquals("Sara", model.state.value.name)
        model.viewModelScope.cancel()
    }
}
