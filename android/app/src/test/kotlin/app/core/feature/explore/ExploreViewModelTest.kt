package app.core.feature.explore

import app.core.common.FakeClock
import app.core.feature.paywall.PaywallEntry
import app.core.model.ExploreKind
import app.core.model.ExploreTab
import app.core.model.ExploreTabs
import app.core.model.Problem
import app.core.net.ApiError
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import java.io.IOException

/** The Explore tabs: read once, again when stale, in another language or on another plan. */
@OptIn(ExperimentalCoroutinesApi::class)
class ExploreViewModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val top = ExploreTab("top", ExploreKind.Top, "Top picks")
    private val visitors = ExploreTab("visitors", ExploreKind.Visitors, "Visitors", locked = true, feature = "profile_views")
    private val marriage = ExploreTab("marriage", ExploreKind.Goal, "Marriage")

    private val clock = FakeClock()
    private val plan = MutableStateFlow<String?>("free")
    private var language = "en"
    private var reads = 0
    private var failure: ApiError? = null
    private var answer = ExploreTabs(listOf(top, visitors, marriage))

    private fun TestScope.model(): ExploreViewModel =
        ExploreViewModel(
            tabs = {
                reads++
                failure?.let { throw it }
                answer
            },
            plan = plan,
            language = { language },
            clock = clock,
        ).also {
            runCurrent()
            it.start()
            runCurrent()
        }

    @Test
    fun theTabsAreReadOnceAndAgainOnlyWhenStaleOrInAnotherLanguage() = runTest(dispatcher) {
        val vm = model()
        assertEquals(1, reads)
        assertEquals(ExploreStatus.Ready, vm.state.value.status)
        assertEquals(listOf("top", "visitors", "marriage"), vm.state.value.tabs.map { it.id })
        vm.start()
        runCurrent()
        assertEquals(1, reads)
        language = "fa"
        vm.start()
        runCurrent()
        assertEquals(2, reads)
        clock.advance(ExploreViewModel.STALE_MS + 1)
        vm.start()
        runCurrent()
        assertEquals(3, reads)
    }

    @Test
    fun anotherPlanReadsTheTabsAgain() = runTest(dispatcher) {
        val vm = model()
        assertEquals(1, reads)
        answer = ExploreTabs(listOf(top, visitors.copy(locked = false), marriage))
        plan.value = "plus"
        runCurrent()
        assertEquals(2, reads)
        assertEquals(false, vm.state.value.tabs[1].locked)
        // The same plan again changes nothing.
        plan.value = "plus"
        runCurrent()
        assertEquals(2, reads)
    }

    @Test
    fun theTabShownIsTheOneChosenWhileItIsOpenElseTheFirstOpenOne() = runTest(dispatcher) {
        val state = model().state.value
        assertEquals("top", state.shown(null)?.id)
        assertEquals("marriage", state.shown("marriage")?.id)
        // A locked tab, or one the panel removed, is never shown.
        assertEquals("top", state.shown("visitors")?.id)
        assertEquals("top", state.shown("gone")?.id)
        assertNull(ExploreUiState(ExploreStatus.Ready, listOf(visitors)).shown(null))
    }

    @Test
    fun theVisitorsAreLeftToTheLikesTab() {
        assertEquals(listOf("top", "marriage"), ExploreUiState(ExploreStatus.Ready, listOf(top, visitors, marriage)).lists().tabs.map { it.id })
    }

    @Test
    fun offlineIsSaidAndTheTabsAreReadWhenTheNetworkIsBack() = runTest(dispatcher) {
        failure = ApiError.Network(IOException("down"))
        val vm = model()
        assertEquals(ExploreStatus.Offline, vm.state.value.status)
        failure = null
        vm.online()
        runCurrent()
        assertEquals(ExploreStatus.Ready, vm.state.value.status)
        // A later failure keeps the tabs on screen.
        failure = ApiError.Http(500, Problem.of(500, "internal"))
        vm.reload()
        runCurrent()
        assertEquals(ExploreStatus.Ready, vm.state.value.status)
        assertEquals(3, vm.state.value.tabs.size)
    }

    @Test
    fun aFailureWithNothingShownSaysSo() = runTest(dispatcher) {
        failure = ApiError.Http(500, Problem.of(500, "internal"))
        val vm = model()
        assertEquals(ExploreStatus.Failed, vm.state.value.status)
    }

    @Test
    fun aLockedTabOpensThePlansForItsFeature() {
        assertEquals(PaywallEntry.PROFILE_VIEWS, paywallEntryFor("profile_views"))
        assertEquals(PaywallEntry.SECOND_LOOK, paywallEntryFor("second_look"))
        assertEquals(PaywallEntry.TRAVEL, paywallEntryFor("travel_mode"))
        assertEquals(PaywallEntry.GENERAL, paywallEntryFor("something_new"))
        assertEquals(PaywallEntry.GENERAL, paywallEntryFor(null))
    }
}
