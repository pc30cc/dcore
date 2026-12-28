package app.core.feature.explore

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.common.Clock
import app.core.feature.likes.LikesSource
import app.core.feature.likes.LikesViewModel
import app.core.feature.likes.LikesScreen
import app.core.feature.likes.SkeletonGrid
import app.core.feature.likes.ServerLikesServices
import app.core.feature.likes.VIEWS_KEY
import app.core.feature.likes.likesActions
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallRequest
import app.core.i18n.AppLocales
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.ExploreKind
import app.core.model.ExploreTab
import app.core.model.ExploreTabs
import app.core.model.Id
import app.core.net.ApiError
import app.core.net.internetAvailability
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.EmptyState
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class ExploreStatus { Loading, Ready, Offline, Failed }

/** The tabs the panel defined, in its order; a locked one opens the plans. */
data class ExploreUiState(
    val status: ExploreStatus = ExploreStatus.Loading,
    val tabs: List<ExploreTab> = emptyList(),
) {
    /** The tab to show for [wanted]: it while it is listed and open, else the first open one. */
    fun shown(wanted: String?): ExploreTab? =
        tabs.firstOrNull { it.id == wanted && !it.locked } ?: tabs.firstOrNull { !it.locked }
}

/**
 * The Explore tabs (`GET /v1/explore`). Read when the tab first comes to the
 * front, again when the list is older than a few minutes, the app's language
 * changed (the labels are in it) or the plan moved (what is locked).
 */
class ExploreViewModel(
    private val tabs: suspend () -> ExploreTabs,
    plan: Flow<String?> = emptyFlow(),
    private val language: () -> String = { "" },
    private val clock: Clock = Clock.System,
) : ViewModel() {

    private val _state = MutableStateFlow(ExploreUiState())
    val state: StateFlow<ExploreUiState> = _state.asStateFlow()

    private var loadedAt = 0L
    private var loadedIn: String? = null
    private var loading: Job? = null

    init {
        // The first value is the plan the tabs are read with; each later one reads them again.
        viewModelScope.launch {
            plan.distinctUntilChanged().drop(1).collect { reload() }
        }
    }

    /** The tab is in front. */
    fun start() {
        val stale = clock.nowMillis() - loadedAt > STALE_MS
        if (_state.value.status != ExploreStatus.Ready || stale || loadedIn != language()) reload()
    }

    fun online() {
        if (_state.value.status == ExploreStatus.Offline) reload()
    }

    fun reload() {
        if (loading?.isActive == true) return
        _state.update { if (it.tabs.isEmpty()) it.copy(status = ExploreStatus.Loading) else it }
        loading = viewModelScope.launch {
            try {
                val asked = clock.nowMillis()
                val lang = language()
                val read = tabs().tabs
                loadedAt = asked
                loadedIn = lang
                _state.update { it.copy(status = ExploreStatus.Ready, tabs = read) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                // The tabs on screen stay; only an empty screen turns into the error.
                _state.update {
                    if (it.tabs.isNotEmpty()) it else it.copy(status = if (e is ApiError.Network) ExploreStatus.Offline else ExploreStatus.Failed)
                }
            }
        }
    }

    companion object {
        const val STALE_MS = 5 * 60 * 1000L
    }
}

/** The plans' entry for a locked tab's [feature] (a server key). */
internal fun paywallEntryFor(feature: String?): PaywallEntry = when (feature) {
    "profile_views" -> PaywallEntry.PROFILE_VIEWS
    "second_look" -> PaywallEntry.SECOND_LOOK
    "see_likes" -> PaywallEntry.SEE_LIKES
    "advanced_filters" -> PaywallEntry.ADVANCED_FILTERS
    "incognito" -> PaywallEntry.INCOGNITO
    "rewind" -> PaywallEntry.REWIND
    "travel_mode" -> PaywallEntry.TRAVEL
    "read_receipts" -> PaywallEntry.READ_RECEIPTS
    else -> PaywallEntry.GENERAL
}

/**
 * The Explore tab: the panel's tabs as a row of chips over the same grid as
 * the likes. Each tab keeps its own list; the visitors tab is the profile's
 * views (the same list as on the Likes tab). [onBrowse] goes to the deck.
 */
@Composable
fun ExploreRoute(onOpenChat: (Id?) -> Unit, onBrowse: () -> Unit, modifier: Modifier = Modifier) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val vm: ExploreViewModel = viewModel {
        ExploreViewModel(
            tabs = { graph.api.exploreTabs() },
            plan = graph.entitlements.entitlements.map { it?.plan },
            language = { AppLocales.current(context.applicationContext).tag },
            clock = graph.clock,
        )
    }
    val state by vm.state.collectAsStateWithLifecycle()
    LifecycleStartEffect(vm) {
        vm.start()
        onStopOrDispose { }
    }
    LaunchedEffect(vm) {
        context.internetAvailability().collect { if (it) vm.online() }
    }
    var wanted by rememberSaveable { mutableStateOf<String?>(null) }
    val selected = state.shown(wanted)
    val paywall = LocalPaywall.current
    // Above the lists, which are made anew for each tab: the row stays where it was scrolled to.
    val row = rememberScrollState()
    val chips: @Composable () -> Unit = {
        Column {
            ExploreChips(state.tabs, selected?.id, row) { tab ->
                if (tab.locked) paywall.open(PaywallRequest.Plans(paywallEntryFor(tab.feature))) else wanted = tab.id
            }
            if (selected?.kind == ExploreKind.Collection) CollectionLine(selected.until)
        }
    }
    if (selected == null) {
        ExploreHolder(state, chips, vm::reload, modifier)
        return
    }
    val config by graph.config.config.collectAsStateWithLifecycle()
    val catalog = config?.catalog ?: Catalog()
    val commentMax = config?.limits?.commentMax ?: 300
    val chat by rememberUpdatedState(onOpenChat)
    val browse by rememberUpdatedState(onBrowse)
    key(selected.id) {
        val visitors = selected.kind == ExploreKind.Visitors
        val list: LikesViewModel = viewModel(key = if (visitors) VIEWS_KEY else EXPLORE_KEY + selected.id) {
            val services = ServerLikesServices(graph.api, graph.photoCache)
            if (visitors) {
                LikesViewModel(services, graph.deck, graph.entitlements, graph.clock, LikesSource.Views)
            } else {
                LikesViewModel(services, graph.deck, graph.entitlements, graph.clock, LikesSource.Explore, exploreTab = selected.id)
            }
        }
        val listState by list.state.collectAsStateWithLifecycle()
        LifecycleStartEffect(list) {
            list.start()
            onStopOrDispose { }
        }
        LaunchedEffect(list) {
            context.internetAvailability().collect { if (it) list.online() }
        }
        val actions = remember(list) { likesActions(list, { chat(it) }, { browse() }) }
        LikesScreen(
            state = listState,
            catalog = catalog,
            commentMax = commentMax,
            actions = actions,
            modifier = modifier,
            header = chips,
            title = R.string.tab_explore,
        )
    }
}

private const val EXPLORE_KEY = "explore.tab."

/** Under the chips on this week's collection: «انتخاب این هفته، تا یکشنبه» (the last day before [until]). */
@Composable
private fun CollectionLine(until: java.time.Instant?) {
    val t = AppTheme.template
    val clock = app.core.feature.chat.rememberChatClock()
    val text = if (until == null) {
        brandString(R.string.explore_collection)
    } else {
        brandString(R.string.explore_collection_until, clock.weekday(clock.date(until.minusSeconds(60))))
    }
    Text(
        text,
        style = t.type.bodySm,
        color = t.colors.text3,
        modifier = Modifier.padding(start = Space.gutter, end = Space.gutter, top = 8.dp).testTag(COLLECTION_LINE_TAG),
    )
}

internal const val COLLECTION_LINE_TAG = "explore.collection.line"

/** The tabs as one row of chips that scrolls sideways; a locked one says so to TalkBack and opens the plans. */
@Composable
private fun ExploreChips(tabs: List<ExploreTab>, selected: String?, row: ScrollState, onTab: (ExploreTab) -> Unit) {
    if (tabs.isEmpty()) return
    val locked = brandString(R.string.explore_locked)
    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(row)
            .padding(start = Space.gutter, end = Space.gutter, top = ExploreLayout.chipsTop)
            .selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (tab in tabs) {
            ChoiceChip(
                label = tab.label.ifBlank { tab.id },
                selected = tab.id == selected,
                onClick = { onTab(tab) },
                kind = ChoiceKind.Tab,
                modifier = if (tab.locked) Modifier.semantics { stateDescription = locked } else Modifier,
            )
        }
    }
}

/** No tab to show yet: loading (the grid's tiles), offline, failed, or none open to the account. */
@Composable
internal fun ExploreHolder(state: ExploreUiState, chips: @Composable () -> Unit, retry: () -> Unit, modifier: Modifier) {
    val t = AppTheme.template
    Column(modifier.fillMaxSize()) {
        Row(
            Modifier
                .fillMaxWidth()
                .padding(start = Space.gutter, end = Space.gutter, top = ExploreLayout.titleTop)
                .heightIn(min = ExploreLayout.titleHeight),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                brandString(R.string.tab_explore),
                style = t.type.h1,
                color = t.colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
        }
        chips()
        if (state.status == ExploreStatus.Loading) {
            // The first read draws the grid's tiles, as each tab's list does while its first page loads.
            SkeletonGrid()
        } else {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                when (state.status) {
                    ExploreStatus.Offline -> EmptyState(brandString(R.string.error_offline), action = brandString(R.string.action_try_again), onAction = retry)
                    ExploreStatus.Failed -> EmptyState(brandString(R.string.error_generic), action = brandString(R.string.action_try_again), onAction = retry)
                    ExploreStatus.Ready, ExploreStatus.Loading -> EmptyState(brandString(R.string.explore_empty), action = brandString(R.string.action_try_again), onAction = retry, photo = R.drawable.empty_explore)
                }
            }
        }
    }
}

/** The same title row and chip spacing as the likes grid it stands in for. */
private object ExploreLayout {
    val titleTop = 12.dp
    val titleHeight = 52.dp
    val chipsTop = 6.dp
}
