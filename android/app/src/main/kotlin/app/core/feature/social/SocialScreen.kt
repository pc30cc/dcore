package app.core.feature.social

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.card.isolate
import app.core.feature.card.whenAgain
import app.core.feature.chat.ReportSheet
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.Id
import app.core.model.LatLng
import app.core.model.ReportContext
import app.core.model.ReportRequest
import app.core.model.SocialCard
import app.core.model.SocialConfig
import app.core.model.SocialMap
import app.core.model.WireEnum
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppDialog
import app.core.ui.components.AppSnackbar
import app.core.ui.components.EmptyState
import app.core.ui.components.IconTile
import app.core.ui.components.LocalSheetSnackbar
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.SheetTitle
import app.core.ui.components.evenLines
import app.core.ui.components.glassSource
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlinx.coroutines.flow.first

/** Where the mode opens: its first view, or what a notification or a link was about (the plans with this account's own open: [MyPlans]). */
enum class SocialStart { Home, People, Waves, Plans, MyPlans }

/** What the panel lets the mode open with ([AppControls.SocialFirst]). */
enum class SocialOpens(override val wire: String) : WireEnum {
    Plans("plans"),
    People("people"),
}

/**
 * The second mode, «دوستی»: company and plans nearby. Its door until the
 * account opens it, then the plans, the people and who waved, and the map
 * where the panel set one. Two waves, or a host's «بیا», open a chat
 * ([onOpenChat]).
 */
@Composable
fun SocialRoute(onBack: () -> Unit, onOpenChat: (Id) -> Unit, start: SocialStart = SocialStart.Home, onOpenSafety: () -> Unit = {}) {
    val graph = LocalAppGraph.current
    val model: SocialModel = viewModel { SocialModel(graph.api) }
    val plansModel: SocialPlansModel = viewModel { SocialPlansModel(graph.api, graph.clock) }
    val state by model.state.collectAsStateWithLifecycle()
    val plans by plansModel.state.collectAsStateWithLifecycle()
    val fresh by graph.config.fresh.collectAsStateWithLifecycle()
    val kept by graph.config.config.collectAsStateWithLifecycle()
    val config = fresh ?: kept
    LaunchedEffect(model) { if (model.state.value.profile == null) model.load() }
    LaunchedEffect(model) {
        model.chats.collect { chat ->
            // Not before the two were seen to meet.
            model.state.first { it.met == null }
            onOpenChat(chat)
        }
    }
    LaunchedEffect(plansModel) { plansModel.chats.collect { onOpenChat(it) } }
    SocialScreen(
        // Whether the mode is open at all is not known yet: the page waits as it does for the profile.
        state = if (config == null) state.copy(profile = null) else state,
        social = config?.social ?: SocialConfig(enabled = config == null),
        catalog = config?.catalog ?: Catalog(),
        model = model,
        onBack = onBack,
        onReport = { card, request -> model.report(card, request) { plansModel.removePerson(card.id) } },
        onBlock = { card -> model.block(card) { plansModel.removePerson(card.id) } },
        plans = plans,
        plansModel = plansModel,
        start = start,
        onOpenSafety = onOpenSafety,
    )
}

/** Which page the mode is on. */
private enum class SocialPage { Waiting, NotRead, Closed, Door, Settings, Home }

@Composable
fun SocialScreen(
    state: SocialUiState,
    social: SocialConfig,
    catalog: Catalog,
    model: SocialModel,
    onBack: () -> Unit,
    onReport: (SocialCard, ReportRequest) -> Unit,
    onBlock: (SocialCard) -> Unit,
    plans: PlansUiState = PlansUiState(),
    plansModel: SocialPlansModel? = null,
    start: SocialStart = SocialStart.Home,
    onOpenSafety: () -> Unit = {},
) {
    var editing by rememberSaveable { mutableStateOf(false) }
    val said = remember { SnackbarHostState() }
    val still = LocalReducedMotion.current
    val profile = state.profile
    val page = when {
        state.closed || !social.enabled -> SocialPage.Closed
        profile == null -> if (state.profileFailed) SocialPage.NotRead else SocialPage.Waiting
        !profile.on -> SocialPage.Door
        editing -> SocialPage.Settings
        else -> SocialPage.Home
    }
    BackHandler(enabled = page == SocialPage.Settings) { editing = false }
    LaunchedEffect(state.saved) {
        if (!state.saved) return@LaunchedEffect
        editing = false
        model.savedSeen()
    }
    // Behind the settings the mode stays where it was left; once it is off, it begins anew.
    val home = rememberSaveableStateHolder()
    LaunchedEffect(page) { if (page == SocialPage.Door || page == SocialPage.Closed) home.removeState(SocialPage.Home.name) }
    // The plans learned first that the mode is not there any more, or they themselves are not.
    LaunchedEffect(plans.ended) {
        when (plans.ended ?: return@LaunchedEffect) {
            ModeEnd.Off -> model.modeEnded(ModeEnd.Off)
            ModeEnd.Closed -> model.plansClosed()
        }
        plansModel?.endSeen()
    }
    CompositionLocalProvider(LocalSheetSnackbar provides said) {
        AnimatedContent(page, Modifier.fillMaxSize(), transitionSpec = { dissolve(still) }, label = "social") { shown ->
            when (shown) {
                SocialPage.Waiting -> WaitingPage(onBack)
                SocialPage.NotRead -> PlainPage(onBack) { NotRead(if (state.profileOffline) Standing.Offline else Standing.Failed, model::load) }
                SocialPage.Closed -> PlainPage(onBack) {
                    EmptyState(brandString(R.string.social_closed), body = brandString(R.string.social_closed_body), action = brandString(R.string.action_back), onAction = onBack, photo = R.drawable.empty_social)
                }
                SocialPage.Door, SocialPage.Settings -> {
                    val settings = shown == SocialPage.Settings
                    // On its way out it stays what it was, whatever was just saved.
                    val was = remember { profile } ?: return@AnimatedContent
                    SocialDoor(
                        profile = was,
                        social = social,
                        saving = state.saving,
                        editing = settings,
                        refused = state.notice?.takeIf { it in LINE_REFUSED },
                        onRefusalSeen = model::noticeShown,
                        onSave = { purposes, line, onMap -> model.save(true, purposes, line, onMap) },
                        onTurnOff = { model.save(false, was.purposes, was.line.orEmpty(), was.onMap) },
                        onBack = { if (settings) editing = false else onBack() },
                        said = said,
                    )
                }
                SocialPage.Home -> home.SaveableStateProvider(shown.name) {
                    SocialHome(state, social, catalog, model, plans, plansModel, start, said, onBack, { editing = true }, onReport, onBlock, onOpenSafety)
                }
            }
        }
    }
    SocialNotices(state, plans, said, model::noticeShown) { plansModel?.noticeShown() }
}

/** Of the account's own line: said under it, where it is written ([SocialDoor]). */
private val LINE_REFUSED = setOf(SocialNotice.LineContact, SocialNotice.LineRejected)

/** Said by the page itself and not over it: those, and that the mode is closed ([SocialPage.Closed]). */
private val ON_THE_PAGE = LINE_REFUSED + SocialNotice.Closed

/** One page or view dissolving into another in the same place. */
private fun AnimatedContentTransitionScope<*>.dissolve(still: Boolean): ContentTransform {
    val comes = if (still) Motion.REDUCED_MS else Motion.MEDIUM_MS
    val goes = if (still) Motion.REDUCED_MS else Motion.SHORT_MS
    return fadeIn(tween(comes, easing = Motion.Standard)) togetherWith fadeOut(tween(goes, easing = Motion.Standard)) using null
}

/** A page that has one thing to say, under the mode's title. */
@Composable
private fun PlainPage(onBack: () -> Unit, content: @Composable () -> Unit) {
    PagePhotoBox(Modifier.fillMaxSize()) {
        Column {
            TitleRow(topHeights(purposes = false), AtRest, onBack, onSettings = null)
            PageSays(content = content)
        }
    }
}

/**
 * The account's place in the mode is being read: the title where it stays,
 * and the page's outline under it once that takes long enough to be waited
 * for.
 */
@Composable
private fun WaitingPage(onBack: () -> Unit) {
    val loading = brandString(R.string.ui_loading)
    val heights = topHeights(purposes = true)
    val outline = remember { Animatable(0f) }
    LaunchedEffect(Unit) { outline.animateTo(1f, tween(Motion.MEDIUM_MS, delayMillis = HomeLayout.OUTLINE_WAITS_MS)) }
    PagePhotoBox(Modifier.fillMaxSize()) {
        Box(
            Modifier
                .fillMaxSize()
                .clipToBounds()
                .semantics(mergeDescendants = true) { contentDescription = loading }
                .testTag(SKELETON_TAG)
                .graphicsLayer { alpha = outline.value },
        ) {
            TopOutline(heights)
            Column(
                // As many as a tall phone shows, each in its full height: a short one cuts the last.
                Modifier.wrapContentHeight(Alignment.Top, unbounded = true).padding(start = Space.gutter, end = Space.gutter, top = heights.full + SocialListLayout.first),
                verticalArrangement = Arrangement.spacedBy(SocialListLayout.gap),
            ) { repeat(HomeLayout.OUTLINE) { TicketSkeleton() } }
        }
        TitleRow(heights, AtRest, onBack, onSettings = null)
    }
}

/** The header of a page that does not scroll under it. */
private object AtRest : State<Float> {
    override val value = 0f
}

/**
 * The mode itself: the plans, the people, who waved and the map under one
 * header, each keeping its place while another is looked at, and the sheets
 * and pages that open over them.
 */
@Composable
private fun SocialHome(
    state: SocialUiState,
    social: SocialConfig,
    catalog: Catalog,
    model: SocialModel,
    plans: PlansUiState,
    plansModel: SocialPlansModel?,
    start: SocialStart,
    said: SnackbarHostState,
    onBack: () -> Unit,
    onSettings: () -> Unit,
    onReport: (SocialCard, ReportRequest) -> Unit,
    onBlock: (SocialCard) -> Unit,
    onOpenSafety: () -> Unit,
) {
    val still = LocalReducedMotion.current
    val hasPlans = social.plans && plansModel != null && !plans.closed
    val hasMap = social.map?.usable == true
    val views = remember(hasPlans, hasMap) { SocialView.entries.filter { it != SocialView.Plans || hasPlans }.filter { it != SocialView.Map || hasMap } }
    val opens = rememberControl(AppControls.SocialFirst)
    var chosen by rememberSaveable { mutableStateOf(firstView(start, opens)) }
    val view = if (chosen in views) chosen else views.first()
    val people = rememberPeopleDoors()
    var plan by rememberSaveable { mutableStateOf<Id?>(null) }
    var newPlan by rememberSaveable { mutableStateOf(false) }
    var myPlans by rememberSaveable { mutableStateOf(start == SocialStart.MyPlans) }
    // The plan whose sheet gave way to the safety page: it is there again on the way back.
    var afterSafety by rememberSaveable { mutableStateOf<Id?>(null) }
    LaunchedEffect(Unit) {
        afterSafety?.let { plan = it }
        afterSafety = null
    }
    // What the lists are narrowed to may have been taken off the panel's list since.
    LaunchedEffect(state.purpose, social.purposes) { if (state.purpose != null && social.purposes.none { it.id == state.purpose }) model.choosePurpose(null) }
    ReadWhatIsShown(view, state, plans, myPlans, model, plansModel)

    val places = rememberPlaces(state.purpose)
    val narrowed = social.purposes.isNotEmpty()
    val heights = topHeights(view.purposes && narrowed)
    val way = with(LocalDensity.current) { heights.way.toPx() }
    val collapse = headerCollapse(view) { of -> if (of.lists(state, plans)) places.gone(of, way) else 0f }
    val glass = rememberGlassBackdrop()
    LaunchedEffect(places, glass) { snapshotFlow { places.moving }.collect { glass.held = it } }

    val labels = remember(social.purposes) { social.purposes.associate { it.id to it.label } }
    val own = rememberOwnCard()
    val lead: (@Composable () -> Unit)? = state.profile?.lineRejectReason?.let { reason -> { LineRemoved(reason, onSettings) } }
    val tile: @Composable (SocialCard, Boolean) -> Unit = { card, waved ->
        PersonRow(card, labels, state, onOpen = { people.opened = card }, onWave = { model.wave(card) }, onHide = if (waved) ({ model.hideWave(card) }) else null)
    }
    // Where the map looks, while another view is looked at.
    val looks = rememberSaveableStateHolder()
    PagePhotoBox(Modifier.fillMaxSize()) {
        AnimatedContent(view, Modifier.fillMaxSize().glassSource(glass), transitionSpec = { dissolve(still) }, label = "view") { shown ->
            val top = topHeights(shown.purposes && narrowed).full
            when (shown) {
                SocialView.Plans -> PlansList(
                    plans = plans,
                    labels = labels,
                    onOpen = { plan = it.id },
                    onNew = { newPlan = true },
                    onMine = { myPlans = true },
                    onMore = { plansModel?.more() },
                    onRetry = { plansModel?.refresh() },
                    top = top,
                    list = places.plans,
                    own = own,
                    lead = lead,
                    onRefresh = {
                        plansModel?.refresh(keep = true)
                        plansModel?.loadMine()
                    },
                    onAll = { model.choosePurpose(null) },
                )
                SocialView.List -> PeopleList(
                    state.people,
                    onMore = model::morePeople,
                    onRetry = model::refreshPeople,
                    empty = R.string.social_empty,
                    top = top,
                    list = places.people,
                    lead = lead,
                    onRefresh = { model.refreshPeople(keep = true) },
                    nobody = { NobodyNear(state.purpose != null, hasPlans, { model.choosePurpose(null) }, { newPlan = true }, model::refreshPeople) },
                ) { tile(it, false) }
                SocialView.Waves -> PeopleList(
                    state.waves,
                    onMore = model::moreWaves,
                    onRetry = model::loadWaves,
                    empty = R.string.social_waves_empty,
                    top = top,
                    list = places.waves,
                    waved = true,
                    onRefresh = { model.loadWaves(pulled = true) },
                    nobody = { NobodyWaved { chosen = SocialView.List } },
                ) { tile(it, true) }
                SocialView.Map -> looks.SaveableStateProvider(shown.name) { MapPage(state, social, model, top) { chosen = SocialView.List } }
            }
        }
        SocialTop(
            heights = heights,
            collapse = collapse,
            glass = glass,
            solid = view == SocialView.Map,
            views = views,
            view = view,
            onView = { chosen = it },
            purposes = social.purposes,
            purpose = state.purpose,
            onPurpose = model::choosePurpose,
            onBack = onBack,
            onSettings = onSettings,
            modifier = Modifier.semantics {
                // Read before what lies under it.
                isTraversalGroup = true
                traversalIndex = -1f
            },
        )
        val overButton = view == SocialView.Plans && view.lists(state, plans)
        SnackbarHost(said, Modifier.align(Alignment.BottomCenter).padding(start = Space.gutter, end = Space.gutter, bottom = pageEnd() + if (overButton) NEW_PLAN_ROOM else 0.dp)) {
            AppSnackbar(it.visuals.message)
        }
    }

    if (hasPlans) {
        PlanSheets(
            plans,
            plansModel,
            social,
            labels,
            own,
            PlanDoors(plan, newPlan, myPlans),
            PlanWays(
                onPlan = { plan = it },
                onNew = { newPlan = it },
                onMine = { myPlans = it },
                onPerson = { people.opened = it },
                onReport = { people.reporting = it },
                onBlock = { people.blocking = it },
                onSafety = {
                    afterSafety = it
                    plan = null
                    onOpenSafety()
                },
            ),
        )
    }
    state.cellPeople?.let { cell -> CellSheet(cell, state.purpose, hasPlans, model, onNew = { newPlan = true }) { tile(it, false) } }
    PeopleDoors(people, labels, state.saidHello, catalog, said, model::wave, onReport, onBlock)
    state.met?.let { card ->
        MetMoment(card) {
            people.opened = null
            model.closeCell()
            model.metSeen()
        }
    }
}

/** What the mode shows first: what it was opened for, else what the panel chose; without plans, the people. */
private fun firstView(start: SocialStart, opens: SocialOpens): SocialView = when (start) {
    SocialStart.Waves -> SocialView.Waves
    SocialStart.People -> SocialView.List
    SocialStart.Plans, SocialStart.MyPlans -> SocialView.Plans
    SocialStart.Home -> if (opens == SocialOpens.People) SocialView.List else SocialView.Plans
}

/** Reads what [view] shows as it comes up: a list once, who waved and this account's plans every time. */
@Composable
private fun ReadWhatIsShown(view: SocialView, state: SocialUiState, plans: PlansUiState, myPlans: Boolean, model: SocialModel, plansModel: SocialPlansModel?) {
    LaunchedEffect(view) {
        when (view) {
            SocialView.Map -> if (state.map?.opensAt == null) model.wholeMap()
            SocialView.List -> if (state.people.status == LoadStatus.Idle) model.refreshPeople()
            SocialView.Waves -> model.loadWaves()
            SocialView.Plans -> plansModel?.let {
                if (plans.status == LoadStatus.Idle || plans.purpose != state.purpose) it.choosePurpose(state.purpose)
                it.loadMine()
            }
        }
    }
    LaunchedEffect(state.purpose) { if (view == SocialView.Plans) plansModel?.choosePurpose(state.purpose) }
    LaunchedEffect(myPlans) { if (myPlans) plansModel?.loadMine() }
}

/** The map before anybody has looked at a part of it: the answer says where this account's own area is. */
private fun SocialModel.wholeMap() = mapMoved(-180.0, -85.0, 180.0, 85.0)

/** Whether [this] view has a list in it (or its places): only that moves under the header. */
private fun SocialView.lists(state: SocialUiState, plans: PlansUiState): Boolean {
    val now = when (this) {
        SocialView.Plans -> standing(plans.status, plans.plans.isEmpty())
        SocialView.List -> standing(state.people.status, state.people.cards.isEmpty())
        SocialView.Waves -> standing(state.waves.status, state.waves.cards.isEmpty())
        SocialView.Map -> return false
    }
    return now == Standing.Listed || now == Standing.Waiting
}

/** How far each view has been scrolled. Another purpose is another list, and begins at its top. */
private class Places(val plans: LazyListState, val people: LazyGridState, val waves: LazyGridState) {
    val moving: Boolean get() = plans.isScrollInProgress || people.isScrollInProgress || waves.isScrollInProgress

    /** How much of [way] (px) the page of [view] has gone up. */
    fun gone(view: SocialView, way: Float): Float {
        val (row, by) = when (view) {
            SocialView.Plans -> plans.firstVisibleItemIndex to plans.firstVisibleItemScrollOffset
            SocialView.List -> people.firstVisibleItemIndex to people.firstVisibleItemScrollOffset
            SocialView.Waves -> waves.firstVisibleItemIndex to waves.firstVisibleItemScrollOffset
            SocialView.Map -> 0 to 0
        }
        return if (row > 0) 1f else (by / way).coerceIn(0f, 1f)
    }
}

@Composable
private fun rememberPlaces(purpose: Int?): Places {
    val plans = rememberSaveable(purpose, saver = LazyListState.Saver) { LazyListState() }
    val people = rememberSaveable(purpose, saver = LazyGridState.Saver) { LazyGridState() }
    val waves = rememberSaveable(saver = LazyGridState.Saver) { LazyGridState() }
    return remember(plans, people, waves) { Places(plans, people, waves) }
}

/** Where the map opens: over the reader's own area, else where most people are. */
private val SocialMap.opensAt: LatLng? get() = me ?: cells.maxByOrNull { it.count }?.let { LatLng(it.lat, it.lng) }

private val LatLngSaver = listSaver<LatLng?, Double>(
    save = { place -> place?.let { listOf(it.lat, it.lng) }.orEmpty() },
    restore = { if (it.size == 2) LatLng(it[0], it[1]) else null },
)

/** The map under the header, or why there is none to look at. */
@Composable
private fun MapPage(state: SocialUiState, social: SocialConfig, model: SocialModel, top: Dp, onPeople: () -> Unit) {
    val map = state.map
    // From the first answer that has a place: those to its own moves never move it.
    var opened by rememberSaveable(stateSaver = LatLngSaver) { mutableStateOf<LatLng?>(null) }
    val start = opened ?: map?.opensAt
    LaunchedEffect(start) { opened = start }
    if (map == null && (state.mapStatus == LoadStatus.Offline || state.mapStatus == LoadStatus.Failed)) {
        Box(Modifier.padding(top = top)) { PageSays { NotRead(if (state.mapStatus == LoadStatus.Offline) Standing.Offline else Standing.Failed) { model.wholeMap() } } }
        return
    }
    if (map != null && start == null) {
        Box(Modifier.padding(top = top)) {
            PageSays { EmptyState(brandString(R.string.social_map_empty), body = brandString(R.string.social_empty_body), action = brandString(R.string.social_see_people), onAction = onPeople, photo = R.drawable.empty_social) }
        }
        return
    }
    SocialMapView(
        tiles = social.map,
        cells = map?.cells.orEmpty(),
        start = start,
        onBounds = model::mapMoved,
        onCell = model::openCell,
        modifier = Modifier.fillMaxSize(),
        me = map?.me,
        top = top,
        note = brandString(R.string.social_map_empty).takeIf { map?.cells?.isEmpty() == true },
    )
}

/** Nobody around: a plan may bring somebody. While only one purpose is looked at, everybody comes first. */
@Composable
private fun NobodyNear(narrowed: Boolean, hasPlans: Boolean, onAll: () -> Unit, onNew: () -> Unit, onAgain: () -> Unit) {
    EmptyState(
        brandString(R.string.social_empty),
        body = brandString(if (narrowed) R.string.social_empty_purpose else R.string.social_empty_body),
        action = brandString(if (narrowed) R.string.social_show_all else if (hasPlans) R.string.social_plan_new else R.string.action_try_again),
        onAction = if (narrowed) onAll else if (hasPlans) onNew else onAgain,
        photo = R.drawable.empty_social,
    )
}

@Composable
private fun NobodyWaved(onPeople: () -> Unit) {
    EmptyState(
        brandString(R.string.social_waves_empty),
        body = brandString(R.string.social_waves_empty_body),
        action = brandString(R.string.social_see_people),
        onAction = onPeople,
        photo = R.drawable.empty_requests,
    )
}

/** The team took this account's line down: why, and the way to write another. */
@Composable
private fun LineRemoved(reason: String, onEdit: () -> Unit) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    Row(
        Modifier.fillMaxWidth().templateCard(shape).clip(shape).clickable(role = Role.Button, onClick = onEdit).testTag(LINE_REMOVED_TAG).padding(HomeLayout.cardPad),
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        IconTile(AppIcons.Pencil, t.tints.sand)
        Column(Modifier.weight(1f)) {
            Text(brandString(R.string.social_line_removed), style = t.type.bodyStrong, color = t.colors.text)
            Text(reason, style = t.type.bodySm.evenLines(), color = t.colors.text2)
            Text(brandString(R.string.social_line_removed_edit), style = t.type.section, color = t.colors.primary, modifier = Modifier.padding(top = Space.xs))
        }
    }
}

/** The people of one part of the map. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CellSheet(people: PeopleState, purpose: Int?, hasPlans: Boolean, model: SocialModel, onNew: () -> Unit, tile: @Composable (SocialCard) -> Unit) {
    AppBottomSheet(onDismissRequest = model::closeCell) {
        Column(Modifier.fillMaxWidth().heightIn(min = HomeLayout.cellLeast)) {
            SheetTitle(brandString(R.string.social_cell_title), Modifier.padding(horizontal = Space.gutter))
            PeopleList(
                people,
                onMore = model::moreInCell,
                onRetry = { (people.list as? SocialList.Cell)?.let { model.openCell(it.cell) } },
                empty = R.string.social_empty,
                modifier = Modifier.padding(top = Space.sm),
                nobody = {
                    NobodyNear(purpose != null, hasPlans, { model.choosePurpose(null) }, {
                        model.closeCell()
                        onNew()
                    }, model::closeCell)
                },
                row = tile,
            )
        }
    }
}

/** Who is open over the page, and who is being reported or blocked; kept over a turn of the phone and the process's end. */
private class PeopleDoorsState(opened: MutableState<SocialCard?>, reporting: MutableState<SocialCard?>, blocking: MutableState<SocialCard?>) {
    var opened by opened
    var reporting by reporting
    var blocking by blocking
}

@Composable
private fun rememberPeopleDoors(): PeopleDoorsState {
    val opened = rememberSaveable(stateSaver = SocialCardSaver) { mutableStateOf<SocialCard?>(null) }
    val reporting = rememberSaveable(stateSaver = SocialCardSaver) { mutableStateOf<SocialCard?>(null) }
    val blocking = rememberSaveable(stateSaver = SocialCardSaver) { mutableStateOf<SocialCard?>(null) }
    return remember { PeopleDoorsState(opened, reporting, blocking) }
}

/** Somebody opened, and over them the report or the question before a block; after either they are gone from here. */
@Composable
private fun PeopleDoors(
    people: PeopleDoorsState,
    labels: Map<Int, String>,
    waved: Set<String>,
    catalog: Catalog,
    said: SnackbarHostState,
    onWave: (SocialCard) -> Unit,
    onReport: (SocialCard, ReportRequest) -> Unit,
    onBlock: (SocialCard) -> Unit,
) {
    people.opened?.let { card ->
        PersonDialog(card, labels, card.id in waved, said, { onWave(card) }, { people.reporting = card }, { people.blocking = card }) { people.opened = null }
    }
    people.reporting?.let { card ->
        ReportSheet(
            name = card.name,
            catalog = catalog,
            withMessage = false,
            onDismiss = { people.reporting = null },
            onSend = { reason, details, block ->
                people.reporting = null
                people.opened = null
                onReport(card, ReportRequest(target = card.id, context = ReportContext.Social, reason = reason, details = details, block = block))
            },
            evidenceNote = brandString(R.string.report_profile_note),
        )
    }
    people.blocking?.let { card ->
        AppDialog(
            title = brandString(R.string.chat_block_title, isolate(card.name)),
            body = null,
            confirm = brandString(R.string.profile_block),
            onConfirm = {
                people.blocking = null
                people.opened = null
                onBlock(card)
            },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = { people.blocking = null },
        )
    }
}

/** Says what happened, over the page or over whatever is open on it: shown, and only then cleared. */
@Composable
private fun SocialNotices(state: SocialUiState, plans: PlansUiState, said: SnackbarHostState, onSaid: () -> Unit, onPlansSaid: () -> Unit) {
    val own = state.notice?.takeIf { it !in ON_THE_PAGE }
    val notice = own ?: plans.notice
    val words = notice?.let { noticeWords(it, state, plans) }
    // Whose it is counts too: the same words from the other part are said again, and cleared there.
    LaunchedEffect(notice, own != null) {
        if (words == null) return@LaunchedEffect
        said.showSnackbar(words)
        if (own != null) onSaid() else onPlansSaid()
    }
}

@Composable
private fun noticeWords(notice: SocialNotice, state: SocialUiState, plans: PlansUiState): String = when (notice) {
    SocialNotice.LineRejected -> brandString(R.string.social_line_rejected)
    SocialNotice.LineContact -> brandString(R.string.onboarding_error_text_contact)
    SocialNotice.Closed -> brandString(R.string.social_closed)
    SocialNotice.Offline -> brandString(R.string.error_offline)
    SocialNotice.Failed -> brandString(R.string.error_generic)
    SocialNotice.Waved -> brandString(R.string.social_wave_sent)
    SocialNotice.WavesUsedUp -> state.wavesAgain?.let { brandString(R.string.social_waves_used_up_at, whenAgain(it)) } ?: brandString(R.string.social_waves_used_up)
    SocialNotice.PersonGone -> brandString(R.string.social_gone)
    SocialNotice.Reported -> brandString(R.string.report_sent)
    SocialNotice.ReportedAndBlocked -> brandString(R.string.report_sent_blocked)
    SocialNotice.Blocked -> brandString(R.string.social_blocked)
    SocialNotice.PlanPosted -> brandString(R.string.social_plan_posted)
    SocialNotice.PlanTime -> brandString(R.string.social_plan_time_invalid)
    SocialNotice.PlansUsedUp -> brandString(R.string.social_plans_used_up)
    SocialNotice.PlanCity -> brandString(R.string.social_plan_needs_city)
    SocialNotice.PlanCancelled -> brandString(R.string.social_plan_cancelled_notice)
    SocialNotice.PlanAsked -> brandString(R.string.social_plan_asked)
    SocialNotice.PlanFull -> brandString(R.string.social_plan_full_body)
    SocialNotice.PlanGone -> brandString(R.string.social_plan_gone)
    SocialNotice.PlansClosed -> brandString(R.string.social_plans_closed)
    SocialNotice.PlanChanged -> brandString(R.string.social_plan_changed)
    SocialNotice.PlanAsksUsedUp -> plans.asksAgain?.let { brandString(R.string.social_plan_asks_used_up_at, whenAgain(it)) } ?: brandString(R.string.social_plan_asks_used_up)
}

/** The mode's page (dp). */
private object HomeLayout {
    /** A page that is read at once never shows its outline. */
    const val OUTLINE_WAITS_MS = 300
    const val OUTLINE = 4
    val cardPad = 12.dp
    val cellLeast = 240.dp
}
