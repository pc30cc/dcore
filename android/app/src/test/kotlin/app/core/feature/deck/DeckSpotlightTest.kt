package app.core.feature.deck

import app.core.common.FakeClock
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallLauncher
import app.core.feature.paywall.PaywallRequest
import app.core.media.PhotoPreloader
import app.core.model.BoostKind
import app.core.model.BoostStarted
import app.core.model.DeckPage
import app.core.model.DiscoveryPreferences
import app.core.model.Entitlements
import app.core.model.Me
import app.core.model.PreferencesPatch
import app.core.model.Problem
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.model.SwipesResult
import app.core.model.Wallet
import app.core.model.WalletItem
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.sync.DeckRepository
import app.core.sync.EntitlementRepository
import app.core.sync.MemoryDeckSnapshotStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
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
import java.time.Instant

/**
 * The bolt with spotlights in the wallet: the choice of a boost or a
 * spotlight while nothing runs; a spotlight shows its kind, reads the wallet
 * again and opens the spotlight packs when none is left.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class DeckSpotlightTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val now = Instant.parse("2026-11-09T08:00:00Z")
    private val end = Instant.parse("2026-11-09T08:30:00Z")
    private val calls = mutableListOf<BoostKind>()
    private var spotlightAnswer: () -> BoostStarted = { BoostStarted(end, BoostKind.Spotlight) }
    private val opened = mutableListOf<PaywallRequest>()
    private var reads = 0

    private val services = object : DeckServices {
        override suspend fun me() = Me(id = "me00000000000", preferences = DiscoveryPreferences())
        override suspend fun updatePreferences(patch: PreferencesPatch) = DiscoveryPreferences()
        override suspend fun updateSettings(patch: SettingsPatch) = Settings()
        override suspend fun boost(): BoostStarted {
            calls += BoostKind.Boost
            return BoostStarted(end)
        }
        override suspend fun spotlight(): BoostStarted {
            calls += BoostKind.Spotlight
            return spotlightAnswer()
        }
        override suspend fun report(request: app.core.model.ReportRequest) { error("not reached in these tests") }
        override suspend fun block(target: String) { error("not reached in these tests") }
    }

    private fun TestScope.model(held: Entitlements?, afterRead: Entitlements = held ?: Entitlements()): Pair<DeckViewModel, EntitlementRepository> {
        val deck = DeckRepository(
            scope = backgroundScope,
            fetchPage = { DeckPage(cards = emptyList(), exhausted = true) },
            sendSwipes = { SwipesResult() },
            account = { "me00000000000" },
            store = MemoryDeckSnapshotStore(),
            clock = FakeClock(),
        )
        val entitlements = EntitlementRepository(fetch = {
            reads++
            Fetched(afterRead, changed = true)
        })
        held?.let(entitlements::apply)
        return DeckViewModel(deck, entitlements, services, PhotoPreloader.None, PaywallLauncher { opened += it }, now = { now }) to entitlements
    }

    @Test
    fun withoutSpotlightsTheBoltStartsABoost() = runTest(dispatcher) {
        val (vm, _) = model(Entitlements())
        vm.boost()
        advanceUntilIdle()
        assertEquals(listOf(BoostKind.Boost), calls)
        assertNull(vm.state.value.sheet)
    }

    @Test
    fun withSpotlightsTheBoltOffersTheChoiceAndCallsNothing() = runTest(dispatcher) {
        val (vm, _) = model(Entitlements(wallet = Wallet(spotlight = 2)))
        vm.boost()
        advanceUntilIdle()
        assertEquals(DeckSheet.BoostChoice, vm.state.value.sheet)
        assertTrue(calls.isEmpty())
    }

    @Test
    fun aWalletNotReadYetIsReadBeforeTheBoltChooses() = runTest(dispatcher) {
        val (vm, _) = model(held = null, afterRead = Entitlements(wallet = Wallet(spotlight = 2)))
        vm.boost()
        advanceUntilIdle()
        assertEquals(1, reads)
        assertEquals("no boost spent while spotlights wait", DeckSheet.BoostChoice, vm.state.value.sheet)
        assertTrue(calls.isEmpty())
    }

    @Test
    fun whileOneRunsTheBoltAsksNothing() = runTest(dispatcher) {
        val (vm, _) = model(Entitlements(wallet = Wallet(spotlight = 2), boostEndsAt = end, boostKind = BoostKind.Spotlight))
        vm.boost()
        advanceUntilIdle()
        assertNull(vm.state.value.sheet)
        assertEquals("the server answers the running one", listOf(BoostKind.Boost), calls)
    }

    @Test
    fun anEndedOneDoesNotCountAsRunning() = runTest(dispatcher) {
        val (vm, _) = model(Entitlements(wallet = Wallet(spotlight = 1), boostEndsAt = now.minusSeconds(1)))
        vm.boost()
        advanceUntilIdle()
        assertEquals(DeckSheet.BoostChoice, vm.state.value.sheet)
    }

    @Test
    fun aChosenSpotlightShowsItsKindAndReadsTheWalletAgain() = runTest(dispatcher) {
        val after = Entitlements(wallet = Wallet(spotlight = 1), boostEndsAt = end, boostKind = BoostKind.Spotlight)
        val (vm, entitlements) = model(Entitlements(wallet = Wallet(spotlight = 2)), afterRead = after)
        vm.boost()
        advanceUntilIdle()
        vm.start(BoostKind.Spotlight)
        advanceUntilIdle()
        assertEquals(listOf(BoostKind.Spotlight), calls)
        assertNull("the choice closes", vm.state.value.sheet)
        assertEquals(DeckNotice.SpotlightStarted, vm.state.value.message?.notice)
        assertEquals(end, entitlements.entitlements.value?.boostEndsAt)
        assertEquals(BoostKind.Spotlight, entitlements.entitlements.value?.boostKind)
        assertEquals(1, reads)
        assertEquals(1, entitlements.entitlements.value?.wallet?.spotlight)
    }

    @Test
    fun aChosenBoostIsABoost() = runTest(dispatcher) {
        val (vm, entitlements) = model(Entitlements(wallet = Wallet(spotlight = 2)))
        vm.boost()
        advanceUntilIdle()
        vm.start(BoostKind.Boost)
        advanceUntilIdle()
        assertEquals(listOf(BoostKind.Boost), calls)
        assertEquals(DeckNotice.BoostStarted, vm.state.value.message?.notice)
        assertEquals(BoostKind.Boost, entitlements.entitlements.value?.boostKind)
        assertEquals("a boost reads nothing more", 0, reads)
    }

    @Test
    fun noSpotlightLeftOpensTheSpotlightPacksWhenSoldElseSaysSo() = runTest(dispatcher) {
        val (vm, _) = model(Entitlements(wallet = Wallet(spotlight = 1)))
        spotlightAnswer = { throw ApiError.Http(429, Problem.of(429, "quota_exceeded", "feature" to "spotlight", "canBuy" to true)) }
        vm.start(BoostKind.Spotlight)
        advanceUntilIdle()
        assertEquals(listOf(PaywallRequest.Packs(WalletItem.Spotlight, PaywallEntry.BOOSTS)), opened)

        spotlightAnswer = { throw ApiError.Http(429, Problem.of(429, "quota_exceeded", "feature" to "spotlight", "canBuy" to false)) }
        vm.start(BoostKind.Spotlight)
        advanceUntilIdle()
        assertEquals(DeckNotice.SpotlightNone, vm.state.value.message?.notice)
        assertEquals(1, opened.size)
    }

    @Test
    fun aServerThatAnswersARunningBoostShowsABoost() = runTest(dispatcher) {
        spotlightAnswer = { BoostStarted(end, BoostKind.Boost) }
        val running = Entitlements(wallet = Wallet(spotlight = 1), boostEndsAt = end, boostKind = BoostKind.Boost)
        val (vm, entitlements) = model(Entitlements(wallet = Wallet(spotlight = 1)), afterRead = running)
        vm.start(BoostKind.Spotlight)
        advanceUntilIdle()
        assertEquals(DeckNotice.BoostStarted, vm.state.value.message?.notice)
        assertEquals(BoostKind.Boost, entitlements.entitlements.value?.boostKind)
    }
}
