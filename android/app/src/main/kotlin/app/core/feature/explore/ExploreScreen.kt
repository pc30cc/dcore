package app.core.feature.explore

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.common.Clock
import app.core.feature.likes.LikesScreen
import app.core.feature.likes.LikesSource
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.feature.likes.Pane
import app.core.feature.likes.SkeletonGrid
import app.core.feature.likes.likesActions
import app.core.feature.likes.likesList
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
import app.core.model.LikeItem
import app.core.model.ProfileCard
import app.core.net.ApiError
import app.core.net.internetAvailability
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppMenu
import app.core.ui.components.EmptyState
import app.core.ui.components.LocalVerifiedBadges
import app.core.ui.icons.AppIcons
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

    /** Without the visitors: who viewed the profile is the Likes tab's list, and only its. */
    fun lists(): ExploreUiState = copy(tabs = tabs.filter { it.kind != ExploreKind.Visitors })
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

/** Explore's tabs, read once for Home and for Explore. */
@Composable
internal fun exploreTabs(): ExploreViewModel {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    return viewModel {
        ExploreViewModel(
            tabs = { graph.api.exploreTabs() },
            plan = graph.entitlements.entitlements.map { it?.plan },
            language = { AppLocales.current(context.applicationContext).tag },
            clock = graph.clock,
        )
    }
}

/** Who of the people read so far the list shows; kept while the collections are gone through. */
internal data class ExploreFilter(val online: Boolean = false, val verified: Boolean = false) {
    val on: Boolean get() = online || verified

    fun keeps(card: ProfileCard?): Boolean = card != null && (!online || card.activeRecently) && (!verified || card.verified)

    /** Whether [list] has anybody to filter: not once it is read and nobody is in it, unless a filter is still on. */
    fun offeredOver(list: LikesUiState): Boolean = on || list.items.isNotEmpty() || list.status == LikesStatus.Loading

    companion object {
        val Saver = listSaver<ExploreFilter, Boolean>(save = { listOf(it.online, it.verified) }, restore = { (online, verified) -> ExploreFilter(online, verified) })
    }
}

/**
 * Explore, beside the deck in Discover, under Discover's own header
 * ([top]): the panel's collections as cards ([CollectionCards]), the chosen
 * one's name with the filters, and its people in the same tiles as the
 * likes. The cards scroll away with the people. Each collection keeps its
 * own list. The visitors are the Likes tab's ([ExploreUiState.lists]).
 * [onBrowse] goes to the deck.
 */
@Composable
fun ExploreRoute(onOpenChat: (Id?) -> Unit, onBrowse: () -> Unit, modifier: Modifier = Modifier, top: @Composable () -> Unit = {}) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val vm = exploreTabs()
    val read by vm.state.collectAsStateWithLifecycle()
    val state = remember(read) { read.lists() }
    LifecycleStartEffect(vm) {
        vm.start()
        onStopOrDispose { }
    }
    LaunchedEffect(vm) {
        context.internetAvailability().collect { if (it) vm.online() }
    }
    var wanted by rememberSaveable { mutableStateOf<String?>(null) }
    var chosen by rememberSaveable(stateSaver = ExploreFilter.Saver) { mutableStateOf(ExploreFilter()) }
    // «تأییدشده‌ها» asks for a badge: chosen while there was one, it would keep everybody out once there is none.
    val filter = if (LocalVerifiedBadges.current) chosen else chosen.copy(verified = false)
    val selected = state.shown(wanted)
    val paywall = LocalPaywall.current
    val row = rememberScrollState()
    val cards: @Composable () -> Unit = {
        CollectionCards(state.tabs, selected?.id, row) { tab ->
            if (tab.locked) paywall.open(PaywallRequest.Plans(paywallEntryFor(tab.feature))) else wanted = tab.id
        }
    }
    if (selected == null) {
        ExploreHolder(state, cards, vm::reload, modifier, top)
        return
    }
    val config by graph.config.config.collectAsStateWithLifecycle()
    val catalog = config?.catalog ?: Catalog()
    val commentMax = config?.limits?.commentMax ?: 300
    val chat by rememberUpdatedState(onOpenChat)
    val browse by rememberUpdatedState(onBrowse)
    val list = likesList(LikesSource.Explore, selected.id)
    val listState by key(list) { list.state.collectAsStateWithLifecycle() }
    LifecycleStartEffect(list) {
        list.start()
        onStopOrDispose { }
    }
    LaunchedEffect(list) {
        context.internetAvailability().collect { if (it) list.online() }
    }
    val actions = remember(list) { likesActions(list, { chat(it) }, { browse() }) }
    val keep: ((LikeItem) -> Boolean)? = remember(filter) { if (filter.on) { item -> filter.keeps(item.liker) } else null }
    LikesScreen(
        state = listState,
        catalog = catalog,
        commentMax = commentMax,
        actions = actions,
        modifier = modifier,
        lead = {
            Column {
                cards()
                ListLine(selected, listState, filter) { chosen = it }
            }
        },
        top = top,
        keep = keep,
        onKeepAll = { chosen = ExploreFilter() },
        // Each collection is read from its own first people.
        grid = key(selected.id) { rememberLazyGridState() },
    )
}

/**
 * The chosen collection's name over its people ([list]), until when it is
 * this week's, and the filters. Nobody in it leaves the line out with them:
 * the chosen card says which one it is, and the page is the photograph's.
 */
@Composable
internal fun ListLine(tab: ExploreTab, list: LikesUiState, filter: ExploreFilter, onFilter: (ExploreFilter) -> Unit) {
    if (!filter.offeredOver(list)) return
    val t = AppTheme.template
    Row(
        Modifier.fillMaxWidth().padding(top = CollectionLayout.lineTop).heightIn(min = CollectionLayout.lineHeight),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(tab.label.ifBlank { tab.id }, style = t.type.h2, color = t.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
            if (tab.kind == ExploreKind.Collection) CollectionLine(tab.until)
        }
        ListFilters(filter, onFilter)
    }
}

/** Under this week's collection: «انتخاب این هفته، تا یکشنبه» (the last day before [until]). */
@Composable
private fun CollectionLine(until: java.time.Instant?) {
    val t = AppTheme.template
    val clock = app.core.feature.chat.rememberChatClock()
    val text = if (until == null) {
        brandString(R.string.explore_collection)
    } else {
        brandString(R.string.explore_collection_until, clock.weekday(clock.date(until.minusSeconds(60))))
    }
    Text(text, style = t.type.bodySm, color = t.colors.text2, modifier = Modifier.testTag(COLLECTION_LINE_TAG))
}

internal const val COLLECTION_LINE_TAG = "explore.collection.line"

/** The round filter button and its two switches; violet with a dot while one is on. */
@Composable
internal fun ListFilters(filter: ExploreFilter, onFilter: (ExploreFilter) -> Unit) {
    val t = AppTheme.template
    var open by rememberSaveable { mutableStateOf(false) }
    val on = brandString(R.string.explore_filter_on)
    val tint = t.tints.violet
    Box(Modifier.offset(x = ExploreLayout.filterOut), contentAlignment = Alignment.Center) {
        Box(Modifier.size(ExploreLayout.filter).background(if (filter.on) tint.fill else t.colors.surface2, CircleShape))
        AppIconButton(
            AppIcons.Tune,
            brandString(R.string.deck_filters),
            { open = true },
            modifier = if (filter.on) Modifier.semantics { stateDescription = on } else Modifier,
            size = ExploreLayout.filter,
            iconSize = 22.dp,
            tint = if (filter.on) tint.ink else null,
        )
        if (filter.on) Box(Modifier.align(Alignment.TopEnd).padding(5.dp).size(12.dp).background(t.colors.bg, CircleShape).padding(2.dp).background(tint.ink, CircleShape))
        AppMenu(open, { open = false }) {
            FilterRow(brandString(R.string.explore_filter_online), filter.online) { onFilter(filter.copy(online = it)) }
            if (LocalVerifiedBadges.current) FilterRow(brandString(R.string.filters_verified_only), filter.verified) { onFilter(filter.copy(verified = it)) }
        }
    }
}

/** One switch of the menu: it stays open, so both can be set. */
@Composable
private fun FilterRow(text: String, on: Boolean, onChange: (Boolean) -> Unit) {
    val t = AppTheme.template
    Row(
        Modifier
            .widthIn(min = ExploreLayout.menu)
            .heightIn(min = 52.dp)
            .toggleable(on, role = Role.Checkbox, onValueChange = onChange)
            .padding(horizontal = Space.lg),
        horizontalArrangement = Arrangement.spacedBy(Space.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, style = t.type.body, color = t.colors.text, modifier = Modifier.weight(1f))
        Box(
            Modifier.size(22.dp).then(if (on) Modifier.background(t.colors.primary, CircleShape) else Modifier.border(1.5.dp, t.colors.lineStrong, CircleShape)),
            contentAlignment = Alignment.Center,
        ) {
            if (on) Icon(AppIcons.CheckBold, contentDescription = null, tint = t.colors.onPrimary, modifier = Modifier.size(14.dp))
        }
    }
}

/** No collection to show yet: loading (the cards' and the people's places), offline, failed, or none open to the account. */
@Composable
internal fun ExploreHolder(state: ExploreUiState, cards: @Composable () -> Unit, retry: () -> Unit, modifier: Modifier, top: @Composable () -> Unit = {}) {
    Column(modifier.fillMaxSize()) {
        top()
        if (state.status == ExploreStatus.Loading) {
            SkeletonGrid(lead = { CollectionPlaces() })
        } else {
            val again = brandString(R.string.action_try_again)
            Pane(lead = cards) {
                when (state.status) {
                    ExploreStatus.Offline -> EmptyState(brandString(R.string.error_offline), action = again, onAction = retry)
                    ExploreStatus.Failed -> EmptyState(brandString(R.string.error_generic), action = again, onAction = retry)
                    ExploreStatus.Ready, ExploreStatus.Loading -> EmptyState(brandString(R.string.explore_empty), action = again, onAction = retry, photo = R.drawable.empty_explore)
                }
            }
        }
    }
}

private object ExploreLayout {
    /** The filter's disc in its larger target: its edge on the page's gutter, as the tiles' under it. */
    val filter = 44.dp
    val filterOut = 2.dp
    val menu = 220.dp
}
