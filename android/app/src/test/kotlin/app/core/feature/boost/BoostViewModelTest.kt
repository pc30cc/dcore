package app.core.feature.boost

import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallLauncher
import app.core.feature.paywall.PaywallRequest
import app.core.model.BoostKind
import app.core.model.BoostStarted
import app.core.model.Entitlements
import app.core.model.Problem
import app.core.model.Quota
import app.core.model.Quotas
import app.core.model.Wallet
import app.core.model.WalletItem
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.sync.EntitlementRepository
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** A boost from the likes or the profile: asked about before it is spent, and never a dead end when none is left. */
@OptIn(ExperimentalCoroutinesApi::class)
class BoostViewModelTest {
    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val now = Instant.parse("2026-11-09T08:00:00Z")
    private val end = now.plusSeconds(1800)
    private val sent = mutableListOf<BoostKind>()
    private val opened = mutableListOf<PaywallRequest>()
    private var answer: (BoostKind) -> BoostStarted = { BoostStarted(end, it) }

    private fun model(e: Entitlements) = EntitlementRepository(fetch = { Fetched(e, changed = true) }).let { repo ->
        repo.apply(e)
        BoostViewModel(repo, { sent += it; answer(it) }, PaywallLauncher { opened += it }, { now })
    }

    private fun spent(canBuy: Boolean): (BoostKind) -> BoostStarted =
        { throw ApiError.Http(429, Problem.of(429, "quota_exceeded", "feature" to "boosts", "canBuy" to canBuy)) }

    @Test
    fun aBoostIsAskedAboutBeforeItIsSpent() = runTest(dispatcher) {
        val vm = model(Entitlements(wallet = Wallet(boost = 1)))
        vm.ask()
        advanceUntilIdle()
        assertEquals(BoostAsk.Confirm, vm.state.value.ask)
        assertEquals(emptyList<BoostKind>(), sent)
        vm.start(BoostKind.Boost)
        advanceUntilIdle()
        assertNull(vm.state.value.ask)
        assertEquals(listOf(BoostKind.Boost), sent)
        assertEquals(BoostNews.Started(end, BoostKind.Boost), vm.state.value.news)
    }

    @Test
    fun theSheetStaysWhileItStartsThenShowsItsClockAndGoesWithIt() = runTest(dispatcher) {
        val repo = EntitlementRepository(fetch = { Fetched(Entitlements(wallet = Wallet(boost = 1)), changed = true) })
        val gate = CompletableDeferred<BoostStarted>()
        val vm = BoostViewModel(repo, { gate.await() }, PaywallLauncher { opened += it }, { now })
        vm.ask()
        advanceUntilIdle()
        vm.start(BoostKind.Boost)
        advanceUntilIdle()
        assertEquals(BoostUiState(ask = BoostAsk.Confirm, starting = BoostKind.Boost), vm.state.value)
        assertTrue(vm.state.value.sheet)
        gate.complete(BoostStarted(end, BoostKind.Boost))
        advanceUntilIdle()
        assertEquals(BoostUiState(news = BoostNews.Started(end, BoostKind.Boost), launched = true), vm.state.value)
        assertTrue(vm.state.value.sheet)
        vm.dismiss()
        assertEquals(BoostUiState(), vm.state.value)
    }

    @Test
    fun aStartThatCannotBeSentTakesTheSheetDownAndSaysSo() = runTest(dispatcher) {
        val vm = model(Entitlements(wallet = Wallet(boost = 1)))
        answer = { throw ApiError.Network(IOException("offline")) }
        vm.ask()
        advanceUntilIdle()
        vm.start(BoostKind.Boost)
        advanceUntilIdle()
        assertEquals(BoostUiState(news = BoostNews.Offline), vm.state.value)
        assertFalse(vm.state.value.sheet)
    }

    @Test
    fun spotlightsInTheWalletAskWhichOfTheTwo() = runTest(dispatcher) {
        val vm = model(Entitlements(quotas = Quotas(boosts = Quota(limit = 1)), wallet = Wallet(spotlight = 1)))
        vm.ask()
        advanceUntilIdle()
        assertEquals(BoostAsk.Choice, vm.state.value.ask)
    }

    @Test
    fun aRunningOneSaysItsEndAndSpendsNothing() = runTest(dispatcher) {
        val vm = model(Entitlements(wallet = Wallet(boost = 3), boostEndsAt = end))
        vm.ask()
        advanceUntilIdle()
        assertEquals(BoostNews.Started(end, BoostKind.Boost), vm.state.value.news)
        assertEquals(emptyList<BoostKind>(), sent)
    }

    @Test
    fun anOldZeroIsReadAgainAndTheNewMonthsBoostIsStillAskedAbout() = runTest(dispatcher) {
        val repo = EntitlementRepository(fetch = { Fetched(Entitlements(plan = "plus", quotas = Quotas(boosts = Quota(limit = 1))), changed = true) })
        repo.apply(Entitlements(plan = "plus", quotas = Quotas(boosts = Quota(limit = 1, used = 1))))
        val vm = BoostViewModel(repo, { sent += it; answer(it) }, PaywallLauncher { opened += it }, { now })
        vm.ask()
        advanceUntilIdle()
        assertEquals(BoostAsk.Confirm, vm.state.value.ask)
        assertEquals(emptyList<BoostKind>(), sent)
    }

    @Test
    fun noneLeftOpensThePacksWhenTheyAreSoldElseThePlans() = runTest(dispatcher) {
        val vm = model(Entitlements())
        answer = spent(canBuy = true)
        vm.ask()
        advanceUntilIdle()
        answer = spent(canBuy = false)
        vm.ask()
        advanceUntilIdle()
        assertEquals(listOf(PaywallRequest.Packs(WalletItem.Boost, PaywallEntry.BOOSTS), PaywallRequest.Plans(PaywallEntry.BOOSTS)), opened)
        assertNull(vm.state.value.news)
    }

    @Test
    fun aSubscriberWithNoneLeftAndNothingToBuyIsTold() = runTest(dispatcher) {
        val vm = model(Entitlements(plan = "premium"))
        answer = spent(canBuy = false)
        vm.ask()
        advanceUntilIdle()
        assertEquals(BoostNews.None(BoostKind.Boost), vm.state.value.news)
        vm.newsShown()
        answer = { throw ApiError.Http(409, Problem.of(409, "not_shown")) }
        vm.ask()
        advanceUntilIdle()
        assertEquals(BoostNews.NotShown, vm.state.value.news)
        vm.newsShown()
        answer = { throw ApiError.Http(503, Problem.of(503, "service_unavailable")) }
        vm.ask()
        advanceUntilIdle()
        assertEquals("given back, so never 'none left'", BoostNews.Failed, vm.state.value.news)
        assertEquals(emptyList<PaywallRequest>(), opened)
    }
}
