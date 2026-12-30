@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.social

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.card.NameAgeLine
import app.core.feature.card.cityText
import app.core.feature.card.distanceText
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.ReportSheet
import app.core.i18n.AppLanguage
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.PhotoImage
import app.core.model.Catalog
import app.core.model.Id
import app.core.model.ReportContext
import app.core.model.ReportRequest
import app.core.model.SocialCard
import app.core.model.SocialConfig
import app.core.model.SocialLimits
import app.core.model.SocialProfile
import app.core.ui.components.AppBarTitle
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppDialog
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppSnackbar
import app.core.ui.components.AppTextField
import app.core.ui.components.Avatar
import app.core.ui.components.ChipRow
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.EmptyState
import app.core.ui.components.IconButtonKind
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.PrimaryButton
import app.core.ui.components.PushedAppBar
import app.core.ui.components.RowEnd
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SectionLabel
import app.core.ui.components.SegmentedControl
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.components.TextAction
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.overPagePhoto
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.launch

/** What Social shows under its header. */
enum class SocialView { Map, List, Plans, Waves }

/** Where Social opens: its first view, or (a plan's notification) the plans with this account's own open. */
enum class SocialStart { Home, Waves, Plans, MyPlans }

/**
 * Social mode: the set-up until the account turns it on, then the map (when
 * the panel set tiles), the people nearby and the waves received, with the
 * purposes as filters. A wave back that opens a conversation opens its
 * thread ([onOpenChat]).
 */
@Composable
fun SocialRoute(onBack: () -> Unit, onOpenChat: (Id) -> Unit, start: SocialStart = SocialStart.Home) {
    val graph = LocalAppGraph.current
    val model: SocialModel = viewModel { SocialModel(graph.api) }
    val plansModel: SocialPlansModel = viewModel { SocialPlansModel(graph.api, graph.clock) }
    val state by model.state.collectAsStateWithLifecycle()
    val plans by plansModel.state.collectAsStateWithLifecycle()
    val config by graph.config.fresh.collectAsStateWithLifecycle()
    LaunchedEffect(model) {
        if (model.state.value.profile == null) model.load()
    }
    LaunchedEffect(model) { model.chats.collect { onOpenChat(it) } }
    LaunchedEffect(plansModel) { plansModel.chats.collect { onOpenChat(it) } }
    val scope = rememberCoroutineScope()
    SocialScreen(
        state = state,
        social = config?.social ?: SocialConfig(),
        catalog = config?.catalog ?: Catalog(),
        model = model,
        onBack = onBack,
        onReport = { card, request ->
            model.removePerson(card.id)
            plansModel.removeHost(card.id)
            scope.launch { runCatchingUnlessCancelled { graph.api.report(request) } }
        },
        onBlock = { card ->
            model.removePerson(card.id)
            plansModel.removeHost(card.id)
            scope.launch { runCatchingUnlessCancelled { graph.api.block(card.id) } }
        },
        plans = plans,
        plansModel = plansModel,
        start = start,
    )
}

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
) {
    val t = AppTheme.template
    var editing by rememberSaveable { mutableStateOf(false) }
    val profile = state.profile
    val on = profile?.on == true
    PagePhotoBox(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            PushedAppBar(
                onBack = { if (editing && on) editing = false else onBack() },
                actions = {
                    if (on && !editing) {
                        AppIconButton(AppIcons.Settings, brandString(R.string.social_edit), { editing = true })
                    }
                },
            ) { AppBarTitle(brandString(R.string.social_title)) }
            when {
                state.closed || !social.enabled -> EmptyState(brandString(R.string.social_closed), Modifier.weight(1f).fillMaxWidth(), photo = R.drawable.empty_social)
                profile == null && state.profileFailed -> EmptyState(
                    brandString(R.string.error_generic),
                    Modifier.weight(1f).fillMaxWidth(),
                    action = brandString(R.string.social_retry),
                    onAction = model::load,
                )
                profile == null -> Spacer(Modifier.weight(1f))
                !on || editing -> SocialSetup(
                    profile = profile,
                    social = social,
                    saving = state.saving,
                    editing = on,
                    onSave = { purposes, line, onMap -> model.save(true, purposes, line, onMap) { saved -> if (saved) editing = false } },
                    onTurnOff = { model.save(false, profile.purposes, profile.line.orEmpty(), profile.onMap) { saved -> if (saved) editing = false } },
                )
                else -> {
                    profile.lineRejectReason?.let { reason -> LineRemoved(reason) { editing = true } }
                    SocialHome(state, social, model, onReport, onBlock, catalog, plans, plansModel, start)
                }
            }
        }
        SocialNotices(
            state.notice ?: plans.notice,
            { if (state.notice != null) model.noticeShown() else plansModel?.noticeShown() },
            Modifier.align(Alignment.BottomCenter),
        )
    }
}

/** The team removed this account's line: why, and a way to write another. */
@Composable
private fun LineRemoved(reason: String, onEdit: () -> Unit) {
    val t = AppTheme.template
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = Space.gutter, vertical = Space.sm)
            .testTag(LINE_REMOVED_TAG),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Text(brandString(R.string.social_line_removed, reason), style = t.type.bodySm, color = t.colors.error, modifier = Modifier.weight(1f))
        TextAction(brandString(R.string.social_line_removed_edit), onEdit)
    }
}

/** The purposes, the line and the map switch: the first visit's set-up, and its edit later. */
@Composable
private fun ColumnScope.SocialSetup(
    profile: SocialProfile,
    social: SocialConfig,
    saving: Boolean,
    editing: Boolean,
    onSave: (List<Int>, String, Boolean) -> Unit,
    onTurnOff: () -> Unit,
) {
    val t = AppTheme.template
    val offered = social.purposes.map { it.id }.toSet()
    var purposes by rememberSaveable { mutableStateOf(profile.purposes.filter { it in offered }) }
    var line by rememberSaveable { mutableStateOf(profile.line.orEmpty()) }
    var onMap by rememberSaveable { mutableStateOf(profile.onMap) }
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    Column(
        Modifier
            .weight(1f)
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(start = Space.gutter, end = Space.gutter, top = Space.lg, bottom = bottom + Space.xl),
        verticalArrangement = Arrangement.spacedBy(Space.lg),
    ) {
        Text(brandString(R.string.social_setup_title), style = t.type.h2, color = t.colors.text, modifier = Modifier.semantics { heading() })
        Text(brandString(R.string.social_setup_body), style = t.type.body, color = t.colors.text2)
        SectionLabel(brandString(R.string.social_purposes_label))
        ChipRow(group = true) {
            social.purposes.forEach { purpose ->
                val selected = purpose.id in purposes
                ChoiceChip(
                    label = purpose.label,
                    selected = selected,
                    onClick = { purposes = if (selected) purposes - purpose.id else purposes + purpose.id },
                    enabled = selected || purposes.size < SocialLimits.PURPOSES_MAX,
                )
            }
        }
        AppTextField(
            value = line,
            onValueChange = { line = it.replace('\n', ' ') },
            label = brandString(R.string.social_line_label),
            placeholder = brandString(R.string.social_line_placeholder),
            maxLength = SocialLimits.LINE_MAX,
            modifier = Modifier.testTag(LINE_TAG),
        )
        val removed = profile.lineRejectReason?.takeIf { line.isEmpty() }
        if (removed != null) {
            Text(brandString(R.string.social_line_removed, removed), style = t.type.bodySm, color = t.colors.error, modifier = Modifier.testTag(LINE_REMOVED_TAG))
        }
        SettingsGroup {
            SettingsRow(
                brandString(R.string.social_on_map),
                subtitle = brandString(R.string.social_on_map_hint),
                end = RowEnd.Switch(onMap) { onMap = it },
            )
        }
        PrimaryButton(
            brandString(if (editing) R.string.social_save else R.string.social_start),
            { onSave(purposes, line, onMap) },
            enabled = purposes.isNotEmpty(),
            loading = saving,
        )
        if (editing) SecondaryButton(brandString(R.string.social_turn_off), onTurnOff, destructive = true, enabled = !saving)
    }
}

/** The mode itself: view switch, purpose filters, and the map, the nearby list or the waves. */
@Composable
private fun ColumnScope.SocialHome(
    state: SocialUiState,
    social: SocialConfig,
    model: SocialModel,
    onReport: (SocialCard, ReportRequest) -> Unit,
    onBlock: (SocialCard) -> Unit,
    catalog: Catalog,
    plans: PlansUiState,
    plansModel: SocialPlansModel?,
    start: SocialStart,
) {
    val t = AppTheme.template
    val hasMap = social.map?.usable == true
    val hasPlans = social.plans && plansModel != null
    val views = buildList {
        if (hasMap) add(SocialView.Map)
        add(SocialView.List)
        if (hasPlans) add(SocialView.Plans)
        add(SocialView.Waves)
    }
    val first = when (start) {
        SocialStart.Waves -> SocialView.Waves
        SocialStart.Plans, SocialStart.MyPlans -> if (hasPlans) SocialView.Plans else views.first()
        SocialStart.Home -> views.first()
    }
    var view by rememberSaveable { mutableStateOf(first) }
    if (view !in views) view = views.first()
    var opened by remember { mutableStateOf<SocialCard?>(null) }
    var reporting by remember { mutableStateOf<SocialCard?>(null) }
    var blocking by remember { mutableStateOf<SocialCard?>(null) }
    var openedPlan by remember { mutableStateOf<Id?>(null) }
    var newPlan by rememberSaveable { mutableStateOf(false) }
    var myPlans by rememberSaveable { mutableStateOf(start == SocialStart.MyPlans && hasPlans) }

    LaunchedEffect(view) {
        when (view) {
            SocialView.Map -> if (state.map == null) model.mapMoved(-180.0, -85.0, 180.0, 85.0)
            SocialView.List -> if (state.people.status == LoadStatus.Idle) model.refreshPeople()
            SocialView.Plans -> plansModel?.let {
                if (plans.status == LoadStatus.Idle || plans.purpose != state.purpose) it.choosePurpose(state.purpose)
                it.loadMine()
            }
            SocialView.Waves -> model.loadWaves()
        }
    }
    LaunchedEffect(state.purpose) { if (view == SocialView.Plans) plansModel?.choosePurpose(state.purpose) }
    LaunchedEffect(myPlans) { if (myPlans) plansModel?.loadMine() }
    Column(Modifier.overPagePhoto()) {
        SegmentedControl(
            options = views.map { brandString(it.label) },
            selected = views.indexOf(view),
            onSelect = { view = views[it] },
            modifier = Modifier.padding(horizontal = Space.gutter, vertical = Space.sm),
        )
        if (view != SocialView.Waves && social.purposes.isNotEmpty()) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = Space.gutter, vertical = Space.xs),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                ChoiceChip(brandString(R.string.social_all), state.purpose == null, { model.choosePurpose(null) }, kind = ChoiceKind.Tab)
                social.purposes.forEach { purpose ->
                    ChoiceChip(purpose.label, state.purpose == purpose.id, { model.choosePurpose(purpose.id) }, kind = ChoiceKind.Tab)
                }
            }
        }
    }
    val labels = social.purposes.associate { it.id to it.label }
    val row: @Composable (SocialCard) -> Unit = { card ->
        PersonRow(card, labels, state, onOpen = { opened = card }, onWave = { model.wave(card) }, onHide = if (view == SocialView.Waves) ({ model.hideWave(card) }) else null)
    }
    Box(Modifier.weight(1f).fillMaxWidth()) {
        when (view) {
            SocialView.Map -> SocialMapView(
                tiles = social.map,
                cells = state.map?.cells.orEmpty(),
                start = state.map?.me,
                onBounds = model::mapMoved,
                onCell = model::openCell,
                modifier = Modifier.fillMaxSize(),
            )
            SocialView.List -> PeopleList(state.people, onMore = model::morePeople, onRetry = model::refreshPeople, empty = R.string.social_empty, row = row)
            SocialView.Plans -> PlansList(
                plans = plans,
                labels = labels,
                onOpen = { openedPlan = it.id },
                onNew = { newPlan = true },
                onMine = { myPlans = true },
                onMore = { plansModel?.more() },
                onRetry = { plansModel?.refresh() },
            )
            SocialView.Waves -> PeopleList(state.waves, onMore = model::moreWaves, onRetry = model::loadWaves, empty = R.string.social_waves_empty, row = row)
        }
    }
    if (plansModel != null) {
        PlanSheets(
            plans, plansModel, social, labels,
            openedPlan, { openedPlan = it },
            newPlan, { newPlan = it },
            myPlans, { myPlans = it },
            onReport = { card -> reporting = card },
            onBlock = { card -> blocking = card },
        )
    }
    state.cellPeople?.let { people ->
        AppBottomSheet(onDismissRequest = model::closeCell) {
            Text(
                brandString(R.string.social_cell_title),
                style = t.type.h3,
                color = t.colors.text,
                modifier = Modifier.padding(horizontal = Space.gutter).semantics { heading() },
            )
            Box(Modifier.fillMaxWidth().heightIn(min = 200.dp, max = 520.dp)) {
                PeopleList(people, onMore = model::moreInCell, onRetry = { (people.list as? SocialList.Cell)?.let { model.openCell(it.cell) } }, empty = R.string.social_empty, row = row)
            }
        }
    }
    opened?.let { card ->
        PersonSheet(
            card = card,
            labels = labels,
            state = state,
            onDismiss = { opened = null },
            onWave = { model.wave(card) },
            onReport = { opened = null; reporting = card },
            onBlock = { opened = null; blocking = card },
        )
    }
    reporting?.let { card ->
        ReportSheet(
            name = card.name,
            catalog = catalog,
            withMessage = false,
            onDismiss = { reporting = null },
            onSend = { reason, details, block ->
                reporting = null
                onReport(card, ReportRequest(target = card.id, context = ReportContext.Social, reason = reason, details = details, block = block))
            },
            evidenceNote = brandString(R.string.report_profile_note),
        )
    }
    blocking?.let { card ->
        AppDialog(
            title = brandString(R.string.chat_block_title, isolate(card.name)),
            body = null,
            confirm = brandString(R.string.profile_block),
            onConfirm = {
                blocking = null
                onBlock(card)
            },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = { blocking = null },
        )
    }
}

private val SocialView.label: Int
    get() = when (this) {
        SocialView.Map -> R.string.social_view_map
        SocialView.List -> R.string.social_view_list
        SocialView.Plans -> R.string.social_view_plans
        SocialView.Waves -> R.string.social_view_waves
    }

/**
 * A list of people: skeleton rows while its first page is on its way, the
 * offline text or the failure with «دوباره», the empty text once read, or
 * the people, the next page asked for near the end.
 */
@Composable
internal fun PeopleList(people: PeopleState, onMore: () -> Unit, onRetry: () -> Unit, empty: Int, row: @Composable (SocialCard) -> Unit) {
    when {
        people.cards.isEmpty() && people.status.firstPageOnItsWay -> SkeletonRows(
            Modifier.fillMaxSize().padding(start = Space.gutter, end = Space.gutter, top = Space.sm),
        )
        people.status == LoadStatus.Offline && people.cards.isEmpty() -> EmptyState(
            brandString(R.string.error_offline),
            Modifier.fillMaxSize(),
            action = brandString(R.string.action_try_again),
            onAction = onRetry,
        )
        people.status == LoadStatus.Failed && people.cards.isEmpty() -> EmptyState(
            brandString(R.string.error_generic),
            Modifier.fillMaxSize(),
            action = brandString(R.string.social_retry),
            onAction = onRetry,
        )
        people.status == LoadStatus.Ready && people.cards.isEmpty() -> EmptyState(
            brandString(empty),
            Modifier.fillMaxSize(),
            body = if (empty == R.string.social_empty) brandString(R.string.social_empty_body) else null,
            photo = if (empty == R.string.social_waves_empty) R.drawable.empty_requests else R.drawable.empty_social,
        )
        else -> {
            val list = rememberLazyListState()
            val nearEnd by remember { derivedStateOf { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= list.layoutInfo.totalItemsCount - 4 } == true } }
            LaunchedEffect(nearEnd, people.nextCursor) { if (nearEnd && people.nextCursor != null) onMore() }
            val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
            LazyColumn(
                state = list,
                modifier = Modifier.fillMaxSize().testTag(LIST_TAG),
                contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = Space.sm, bottom = bottom + Space.xl),
                verticalArrangement = Arrangement.spacedBy(Space.sm),
            ) {
                items(people.cards, key = { it.id }) { card -> row(card) }
            }
        }
    }
}

/** Not read yet: the list draws its skeleton rows. */
internal val LoadStatus.firstPageOnItsWay: Boolean
    get() = this == LoadStatus.Idle || this == LoadStatus.Loading

/**
 * Rows in a person's (or a plan's) shape while a list's first page is on its
 * way: never an empty list or its empty text. TalkBack reads one "loading"
 * for the whole area, not each row.
 */
@Composable
internal fun SkeletonRows(modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val loading = brandString(R.string.ui_loading)
    Column(
        modifier
            .clipToBounds()
            .semantics(mergeDescendants = true) { contentDescription = loading }
            .testTag(SKELETON_TAG),
        verticalArrangement = Arrangement.spacedBy(Space.sm),
    ) {
        repeat(SocialLayout.skeletonRows) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(t.radii.card))
                    .background(t.colors.surface1)
                    .padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(Modifier.size(SocialLayout.avatar).skeleton(CircleShape))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(SocialLayout.skeletonGap)) {
                    Box(Modifier.fillMaxWidth(SocialLayout.skeletonNameShare).height(SocialLayout.skeletonName).skeleton())
                    Box(Modifier.fillMaxWidth(SocialLayout.skeletonLineShare).height(SocialLayout.skeletonLine).skeleton())
                }
            }
        }
    }
}

/** One person: photo, name and age, where (rounded), purposes, their line, and Wave. */
@Composable
internal fun PersonRow(
    card: SocialCard,
    labels: Map<Int, String>,
    state: SocialUiState,
    onOpen: () -> Unit,
    onWave: () -> Unit,
    onHide: (() -> Unit)?,
) {
    val t = AppTheme.template
    val language = screenLanguage()
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(t.radii.card))
            .background(t.colors.surface1)
            .clickable(onClickLabel = brandString(R.string.social_more, card.name), onClick = onOpen)
            .padding(12.dp)
            .testTag(ROW_TAG_PREFIX + card.id),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Avatar(SocialLayout.avatar) { PhotoImage(card.photos.firstOrNull(), null, Modifier.fillMaxSize()) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                NameAgeLine(card.name, card.age, { Numerals.format(it, language) }, style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.weight(1f, fill = false))
                if (card.verified) VerifiedBadge(16.dp)
            }
            where(card)?.let { Text(it, style = t.type.bodySm, color = t.colors.text2, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            val purposes = card.purposes.mapNotNull(labels::get)
            if (purposes.isNotEmpty()) Text(purposes.joinToString(" · "), style = t.type.bodySm, color = t.colors.text2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (card.wavedAtYou) Text(brandString(R.string.social_waved_at_you), style = t.type.labelSm, color = t.colors.text3)
            card.line?.let { Text(it, style = t.type.bodySm, color = t.colors.text, maxLines = 2, overflow = TextOverflow.Ellipsis) }
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            WaveButton(card, state, onWave)
            if (onHide != null) TextAction(brandString(R.string.social_hide_wave), onHide)
        }
    }
}

@Composable
private fun WaveButton(card: SocialCard, state: SocialUiState, onWave: () -> Unit) {
    val waved = card.id in state.waved
    val label = when {
        waved -> brandString(R.string.social_waved)
        card.wavedAtYou -> brandString(R.string.social_wave_back)
        else -> brandString(R.string.social_wave_to, card.name)
    }
    AppIconButton(
        icon = if (waved) AppIcons.Check else AppIcons.Wave,
        contentDescription = label,
        onClick = onWave,
        kind = IconButtonKind.Tonal,
        enabled = !waved && card.id !in state.waving,
        modifier = Modifier.testTag(WAVE_TAG_PREFIX + card.id),
    )
}

/** Someone opened: their photo, purposes and line, Wave, and report or block. */
@Composable
private fun PersonSheet(
    card: SocialCard,
    labels: Map<Int, String>,
    state: SocialUiState,
    onDismiss: () -> Unit,
    onWave: () -> Unit,
    onReport: () -> Unit,
    onBlock: () -> Unit,
) {
    val t = AppTheme.template
    val language = screenLanguage()
    AppBottomSheet(onDismissRequest = onDismiss) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = Space.gutter, end = Space.gutter, bottom = Space.xl),
            verticalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            PhotoImage(
                card.photos.firstOrNull(),
                null,
                Modifier
                    .fillMaxWidth()
                    .aspectRatio(4f / 5f)
                    .clip(RoundedCornerShape(t.radii.card)),
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val age = card.age?.let { Numerals.format(it, language) }
                Text(listOfNotNull(card.name, age).joinToString(comma(language)), style = t.type.h2, color = t.colors.text)
                if (card.verified) VerifiedBadge(20.dp)
            }
            where(card)?.let { Text(it, style = t.type.body, color = t.colors.text2) }
            val purposes = card.purposes.mapNotNull(labels::get)
            if (purposes.isNotEmpty()) {
                ChipRow { purposes.forEach { app.core.ui.components.Pill(it) } }
            }
            card.line?.let { Text(it, style = t.type.bodyLg, color = t.colors.text) }
            val waved = card.id in state.waved
            PrimaryButton(
                brandString(if (waved) R.string.social_waved else if (card.wavedAtYou) R.string.social_wave_back else R.string.social_wave),
                onWave,
                enabled = !waved,
                loading = card.id in state.waving,
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextAction(brandString(R.string.profile_report, isolate(card.name)), onReport)
                TextAction(brandString(R.string.profile_block), onBlock)
            }
        }
    }
}

/** «۳ کیلومتر · تهران», or the city alone; nothing when neither is known. */
@Composable
private fun where(card: SocialCard): String? {
    val number = rememberNumbers()
    return listOfNotNull(distanceText(card.distance, number), cityText(card.city, card.traveling)).joinToString(" · ").takeIf { it.isNotEmpty() }
}

@Composable
private fun SocialNotices(notice: SocialNotice?, onShown: () -> Unit, modifier: Modifier) {
    val host = remember { SnackbarHostState() }
    val text = when (notice) {
        SocialNotice.LineRejected -> brandString(R.string.social_line_rejected)
        SocialNotice.LineContact -> brandString(R.string.onboarding_error_text_contact)
        SocialNotice.Closed -> brandString(R.string.social_closed)
        SocialNotice.Offline -> brandString(R.string.error_offline)
        SocialNotice.WavesUsedUp -> brandString(R.string.social_waves_used_up)
        SocialNotice.Failed -> brandString(R.string.error_generic)
        SocialNotice.Waved -> brandString(R.string.social_wave_sent)
        SocialNotice.PlanPosted -> brandString(R.string.social_plan_posted)
        SocialNotice.PlanTime -> brandString(R.string.social_plan_time_invalid)
        SocialNotice.PlansUsedUp -> brandString(R.string.social_plans_used_up)
        SocialNotice.PlanCancelled -> brandString(R.string.social_plan_cancelled_notice)
        SocialNotice.PlanAsked -> brandString(R.string.social_plan_asked)
        SocialNotice.PlanFull -> brandString(R.string.social_plan_full_body)
        SocialNotice.PlanGone -> brandString(R.string.social_plan_gone)
        SocialNotice.PlanAsksUsedUp -> brandString(R.string.social_plan_asks_used_up)
        null -> null
    }
    // Shown, then cleared: clearing first would cancel the effect before the snackbar showed.
    LaunchedEffect(notice) {
        if (text != null) {
            host.showSnackbar(text)
            onShown()
        }
    }
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    SnackbarHost(host, modifier.padding(start = Space.gutter, end = Space.gutter, bottom = bottom + Space.lg)) { data -> AppSnackbar(data.visuals.message) }
}

private fun comma(language: AppLanguage): String = if (language == AppLanguage.FA) "، " else ", "

internal object SocialLayout {
    val avatar = 56.dp

    /** Enough rows to fill a phone's list, or the map's sheet at its tallest. */
    const val skeletonRows = 6
    val skeletonGap = 8.dp
    val skeletonName = 16.dp
    val skeletonLine = 12.dp
    const val skeletonNameShare = 0.45f
    const val skeletonLineShare = 0.7f
}

const val LINE_TAG = "social.line"
const val LINE_REMOVED_TAG = "social.line.removed"
const val LIST_TAG = "social.list"
const val SKELETON_TAG = "social.skeleton"
const val ROW_TAG_PREFIX = "social.row."
const val WAVE_TAG_PREFIX = "social.wave."
