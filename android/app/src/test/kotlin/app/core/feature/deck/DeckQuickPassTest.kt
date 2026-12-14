package app.core.feature.deck

import app.core.common.FakeClock
import app.core.feature.paywall.PaywallLauncher
import app.core.media.PhotoPreloader
import app.core.model.BoostStarted
import app.core.model.DeckPage
import app.core.model.DiscoveryPreferences
import app.core.model.Entitlements
import app.core.model.Me
import app.core.model.PreferencesPatch
import app.core.model.ProfileCard
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.model.Swipe
import app.core.model.SwipeAction
import app.core.model.SwipeOutcome
import app.core.model.SwipeResult
import app.core.model.SwipesResult
import app.core.net.Fetched
import app.core.sync.DeckRepository
import app.core.sync.EntitlementRepository
import app.core.sync.MemoryDeckSnapshotStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import java.time.Instant

/**
 * A pass soon after the card came on screen is sent as quick (Second Look
 * keeps it): only within the server's threshold, only for the card on
 * screen, timed again when the deck comes back, and never with the threshold
 * off or from the open profile.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class DeckQuickPassTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private var now = Instant.parse("2026-12-12T10:00:00Z")
    private var threshold = 1_500
    private val people = (1..6).map { ProfileCard(id = "p$it", v = 1, name = "P$it") }

    private val services = object : DeckServices {
        override suspend fun me() = Me(id = "me00000000000", preferences = DiscoveryPreferences())
        override suspend fun updatePreferences(patch: PreferencesPatch) = DiscoveryPreferences()
        override suspend fun updateSettings(patch: SettingsPatch) = Settings()
        override suspend fun boost(): BoostStarted = error("not reached in these tests")
        override suspend fun report(request: app.core.model.ReportRequest) = error("not reached in these tests")
        override suspend fun block(target: String) = error("not reached in these tests")
    }

    private fun TestScope.model(): Pair<DeckViewModel, DeckRepository> {
        val deck = DeckRepository(
            scope = backgroundScope,
            fetchPage = { DeckPage(cards = people, exhausted = true) },
            sendSwipes = { batch: List<Swipe> -> SwipesResult(batch.map { SwipeResult(it.target, SwipeOutcome.Passed) }) },
            account = { "me00000000000" },
            store = MemoryDeckSnapshotStore(),
            clock = FakeClock(),
        )
        val entitlements = EntitlementRepository(fetch = { Fetched(Entitlements(), changed = true) })
        val vm = DeckViewModel(deck, entitlements, services, PhotoPreloader.None, PaywallLauncher.None, now = { now }, quickPassMs = { threshold })
        vm.start()
        return vm to deck
    }

    private fun TestScope.settle() {
        advanceTimeBy(100)
        runCurrent()
    }

    private fun DeckRepository.lastQuick(): Boolean? = outbox.pending().last().quick

    private fun later(ms: Long) {
        now = now.plusMillis(ms)
    }

    @Test
    fun aPassWithinTheThresholdIsQuickAndOneAfterItIsNot() = runTest(dispatcher) {
        val (vm, deck) = model()
        settle()
        val first = vm.state.value.deck.cards.first()
        vm.topShown(first.id)
        later(1_499)
        vm.swiped(first, SwipeAction.Pass)
        settle()
        assertEquals(true, deck.lastQuick())

        val second = vm.state.value.deck.cards.first()
        vm.topShown(second.id)
        later(1_500)
        vm.swiped(second, SwipeAction.Pass)
        assertNull(deck.lastQuick())
    }

    @Test
    fun withTheThresholdOffNoPassIsQuick() = runTest(dispatcher) {
        threshold = 0
        val (vm, deck) = model()
        settle()
        val first = vm.state.value.deck.cards.first()
        vm.topShown(first.id)
        vm.swiped(first, SwipeAction.Pass)
        assertNull(deck.lastQuick())
    }

    @Test
    fun onlyTheCardOnScreenCountsAndAHiddenDeckIsTimedAgain() = runTest(dispatcher) {
        val (vm, deck) = model()
        settle()
        val first = vm.state.value.deck.cards.first()
        // Never reported on screen (the deck was not in front): not quick.
        vm.swiped(first, SwipeAction.Pass)
        settle()
        assertNull(deck.lastQuick())

        val second = vm.state.value.deck.cards.first()
        vm.topShown(second.id)
        later(10_000)
        // The app went away and came back: timed from the return.
        vm.topHidden()
        vm.topShown(second.id)
        later(500)
        vm.swiped(second, SwipeAction.Pass)
        assertEquals(true, deck.lastQuick())
    }

    @Test
    fun theSameCardReportedAgainKeepsItsFirstTime() = runTest(dispatcher) {
        val (vm, deck) = model()
        settle()
        val first = vm.state.value.deck.cards.first()
        vm.topShown(first.id)
        later(1_000)
        vm.topShown(first.id)
        later(1_000)
        vm.swiped(first, SwipeAction.Pass)
        assertNull(deck.lastQuick())
    }

    @Test
    fun aPassFromTheOpenProfileIsNeverQuick() = runTest(dispatcher) {
        val (vm, deck) = model()
        settle()
        val first = vm.state.value.deck.cards.first()
        vm.topShown(first.id)
        vm.openDetails(first)
        vm.fromDetails(SwipeAction.Pass)
        settle()
        val swipe = deck.outbox.pending().last()
        assertNull(swipe.quick)
        assertEquals(true, swipe.opened)
    }

    @Test
    fun aDeckBackInFrontWhileTheProfileIsOpenDoesNotTimeItsCardAgain() = runTest(dispatcher) {
        val (vm, deck) = model()
        settle()
        val first = vm.state.value.deck.cards.first()
        vm.topShown(first.id)
        vm.openDetails(first)
        // The screen locked and came back while the profile was open.
        vm.topHidden()
        vm.topShown(first.id)
        vm.closeDetails()
        vm.swiped(first, SwipeAction.Pass)
        settle()
        assertNull(deck.lastQuick())

        // Passed from the profile after such a return: not quick either.
        val second = vm.state.value.deck.cards.first()
        vm.topShown(second.id)
        vm.openDetails(second)
        vm.topHidden()
        vm.topShown(second.id)
        vm.fromDetails(SwipeAction.Pass)
        settle()
        assertNull(deck.lastQuick())
    }
}
