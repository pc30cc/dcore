package app.core.feature.likes

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.auth.brandPlural
import app.core.feature.boost.BoostButton
import app.core.feature.boost.BoostHost
import app.core.feature.call.rememberLanguage
import app.core.feature.card.CongratulateButton
import app.core.feature.card.DetailsNotice
import app.core.feature.card.DetailsSource
import app.core.feature.card.LikeTarget
import app.core.feature.card.NameAgeLine
import app.core.feature.card.ProfileDetailsDialog
import app.core.feature.card.birthdayWish
import app.core.feature.card.isolate
import app.core.feature.card.nameAndAge
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.CautionCard
import app.core.feature.chat.CautionKeys
import app.core.feature.chat.ReportSheet
import app.core.feature.chat.cautionReason
import app.core.feature.chat.shownCaution
import app.core.feature.deck.ItemLikeSheet
import app.core.feature.deck.QuotaSheet
import app.core.feature.match.MatchMomentDialog
import app.core.feature.match.matchOpeners
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallRequest
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.media.BlurHashImage
import app.core.media.LocalPhotoCache
import app.core.media.PhotoImage
import app.core.model.Catalog
import app.core.model.ExplorePage
import app.core.model.Id
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.LikesPage
import app.core.model.Me
import app.core.model.ProfileCard
import app.core.model.PublicUid
import app.core.model.QuickPassesPage
import app.core.model.ReportReason
import app.core.model.ReportRequest
import app.core.model.ViewsPage
import app.core.net.ServerApi
import app.core.net.internetAvailability
import app.core.ui.components.AppDialog
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppSnackbar
import app.core.ui.components.ChipRow
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.EmptyState
import app.core.ui.components.LocalTabBarSpace
import app.core.ui.components.Pill
import app.core.ui.components.PillKind
import app.core.ui.components.PrimaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.listBottomPadding
import app.core.ui.components.skeleton
import app.core.ui.components.snackbarBottomPadding
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.TabBarStyle
import app.core.ui.theme.photoFilter
import java.io.File

interface LikesActions {
    fun refresh()
    fun loadMore()
    fun open(item: LikeItem)
    fun closeDetails()
    fun likeBack()

    /** The like button on an open tile. */
    fun likeBack(item: LikeItem)
    fun pass()
    fun openItemLike(target: LikeTarget)
    fun sendItemLike(target: LikeTarget, comment: String)
    fun dismissItemLike()
    fun dismissUpsell()
    fun dismissQuota()
    fun dismissMatch()
    fun messageShown(id: Long)
    fun openChat(conversationId: Id?)
    fun browse()

    /** A report on [card] from their profile; [block] blocks them too. */
    fun report(card: ProfileCard, reason: ReportReason, details: String?, block: Boolean) {}

    /** Blocks [card] from their profile. */
    fun block(card: ProfileCard) {}

    /** A report on one of [card]'s photos ([photoId]) from their profile. */
    fun reportPhoto(card: ProfileCard, photoId: Id, reason: ReportReason, details: String?, block: Boolean) {}

    /** «نه، مشکلی نیست» / «فهمیدم» on the caution under [item]'s comment. */
    fun hideCaution(item: LikeItem) {}
}

class ServerLikesServices(private val api: ServerApi, private val photos: LocalPhotoCache? = null) : LikesServices {
    override suspend fun likes(cursor: String?, limit: Int): LikesPage = api.likes(cursor, limit)
    override suspend fun secondLook(cursor: String?, limit: Int): LikesPage = api.secondLook(cursor, limit)
    override suspend fun views(cursor: String?, limit: Int): ViewsPage = api.views(cursor, limit)
    override suspend fun quickPasses(cursor: String?, limit: Int): QuickPassesPage = api.quickPasses(cursor, limit)
    override suspend fun explore(tab: String, cursor: String?, limit: Int): ExplorePage = api.explore(tab, cursor, limit)
    override fun ownPhotoFile(id: Id): File? = photos?.file(id)
    override suspend fun me(): Me = api.me().value
    override suspend fun report(request: ReportRequest) {
        api.report(request)
    }
    override suspend fun block(target: PublicUid) = api.block(target)
}

/** One of the lists ([exploreTab]'s, for Explore), the same one on every tab that shows it: Home, Likes and Explore. */
@Composable
internal fun likesList(source: LikesSource, exploreTab: String? = null): LikesViewModel {
    val graph = LocalAppGraph.current
    val vm = viewModel(key = "likes.${source.name}.${exploreTab.orEmpty()}") {
        LikesViewModel(ServerLikesServices(graph.api, graph.photoCache), graph.deck, graph.entitlements, graph.clock, source, exploreTab = exploreTab)
    }
    // A plan bought with the list already read opens it at once.
    val entitlements by graph.entitlements.entitlements.collectAsStateWithLifecycle()
    LaunchedEffect(vm, entitlements?.features) { entitlements?.let(vm::planRead) }
    return vm
}

/**
 * The Likes tab, or who viewed the profile first ([viewsFirst], from Home).
 * [onBrowse] goes to the deck (from the empty state); [onTotal] hears each
 * total a page brings (the tab's badge).
 */
@Composable
fun LikesRoute(onOpenChat: (Id?) -> Unit, onBrowse: () -> Unit, modifier: Modifier = Modifier, onTotal: (LikesTotal) -> Unit = {}, viewsFirst: Boolean = false) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val vm = likesList(LikesSource.Likes)
    val second = likesList(LikesSource.SecondLook)
    val quick = likesList(LikesSource.QuickPasses)
    val views = likesList(LikesSource.Views)
    val state by vm.state.collectAsStateWithLifecycle()
    val secondState by second.state.collectAsStateWithLifecycle()
    val quickState by quick.state.collectAsStateWithLifecycle()
    val viewsState by views.state.collectAsStateWithLifecycle()
    // Second Look or the views stand in for the list until the person goes back.
    var section by rememberSaveable { mutableStateOf(if (viewsFirst) LikesSource.Views else LikesSource.Likes) }
    // From Home's tile the views are where Back leaves from, not a step into the list.
    BackHandler(enabled = section != LikesSource.Likes && !(viewsFirst && section == LikesSource.Views)) { section = LikesSource.Likes }
    val config by graph.config.config.collectAsStateWithLifecycle()
    val total by rememberUpdatedState(onTotal)
    LaunchedEffect(state.status, state.total, state.totalPlus) {
        if (state.status == LikesStatus.Ready) total(LikesTotal(state.total, state.totalPlus))
    }
    // A like that came while another screen was open, or comes now, reloads the list.
    val likeAt by graph.likesFeed.arrivedAt.collectAsStateWithLifecycle()
    LaunchedEffect(vm, likeAt) { vm.likesArrived(likeAt) }
    // Quick passes exist only while the server times them (a build ahead of its server shows no list).
    val quickOn = (config?.limits?.quickPassMs ?: 0) > 0
    val quickReady by rememberUpdatedState(quickOn)
    LifecycleStartEffect(vm) {
        vm.start()
        second.start()
        views.start()
        // The list on screen says what the "new likes" notification said.
        graph.push.notifications.clearLikes()
        onStopOrDispose { }
    }
    LifecycleStartEffect(quick, quickOn) {
        if (quickOn) quick.start()
        onStopOrDispose { }
    }
    LaunchedEffect(vm) {
        context.internetAvailability().collect {
            if (it) {
                vm.online()
                second.online()
                if (quickReady) quick.online()
                views.online()
            }
        }
    }
    val chat by rememberUpdatedState(onOpenChat)
    val browse by rememberUpdatedState(onBrowse)
    val hidden by graph.chat.sync.hiddenCautionKeys.collectAsStateWithLifecycle(emptySet())
    val hide: (LikeItem) -> Unit = remember(graph) { { item -> CautionKeys.like(item)?.let(graph.chat.sync::hideCaution) } }
    // A like passed in the list goes to Second Look.
    val actions = remember(vm) { likesActions(vm, { chat(it) }, { browse() }, onPassed = second::passedElsewhere, hideCaution = hide) }
    val back = { section = LikesSource.Likes }
    val secondActions = remember(second) { likesActions(second, { chat(it) }, back, hideCaution = hide) }
    val quickActions = remember(quick) { likesActions(quick, { chat(it) }, back, hideCaution = hide) }
    val viewsActions = remember(views) { likesActions(views, { chat(it) }, back, hideCaution = hide) }
    val catalog = config?.catalog ?: Catalog()
    val commentMax = config?.limits?.commentMax ?: 300
    when (section) {
        LikesSource.SecondLook -> LikesScreen(secondState, catalog, commentMax, secondActions, modifier, onBack = back, hiddenCautions = hidden)
        LikesSource.QuickPasses -> LikesScreen(quickState, catalog, commentMax, quickActions, modifier, onBack = back, hiddenCautions = hidden)
        LikesSource.Views -> LikesScreen(viewsState, catalog, commentMax, viewsActions, modifier, onBack = back, hiddenCautions = hidden)
        // The Likes tab never shows an Explore list (that is Discover's).
        LikesSource.Likes, LikesSource.Explore -> {
            // The other lists, while they hold someone.
            val sections = listOfNotNull(
                secondState.total.takeIf { secondState.status == LikesStatus.Ready && it > 0 }?.let { LikesSource.SecondLook to it },
                quickState.total.takeIf { quickOn && quickState.status == LikesStatus.Ready && it > 0 }?.let { LikesSource.QuickPasses to it },
            )
            BoostHost { boost ->
                LikesScreen(
                    state = state,
                    catalog = catalog,
                    commentMax = commentMax,
                    actions = actions,
                    modifier = modifier,
                    sections = sections,
                    hiddenCautions = hidden,
                    onSection = { to ->
                        when (to) {
                            LikesSource.Views -> views
                            LikesSource.QuickPasses -> quick
                            else -> second
                        }.start()
                        section = to
                    },
                    views = viewsState.takeIf { it.status == LikesStatus.Ready && it.total > 0 },
                    boost = boost,
                )
            }
        }
    }
}

/** The screen's actions on [vm]; [onPassed] hears a pass from an open profile, [hideCaution] a caution put away. */
internal fun likesActions(
    vm: LikesViewModel,
    chat: (Id?) -> Unit,
    browse: () -> Unit,
    onPassed: () -> Unit = {},
    hideCaution: (LikeItem) -> Unit = {},
): LikesActions = object : LikesActions {
    override fun refresh() = vm.refresh()
    override fun loadMore() = vm.loadMore()
    override fun open(item: LikeItem) = vm.open(item)
    override fun closeDetails() = vm.closeDetails()
    override fun likeBack() = vm.likeBack()
    override fun likeBack(item: LikeItem) = vm.likeBack(item)
    override fun pass() {
        if (vm.pass()) onPassed()
    }
    override fun openItemLike(target: LikeTarget) = vm.openItemLike(target)
    override fun sendItemLike(target: LikeTarget, comment: String) = vm.sendItemLike(target, comment)
    override fun dismissItemLike() = vm.dismissItemLike()
    override fun dismissUpsell() = vm.dismissUpsell()
    override fun dismissQuota() = vm.dismissQuota()
    override fun dismissMatch() = vm.dismissMatch()
    override fun messageShown(id: Long) = vm.messageShown(id)
    override fun openChat(conversationId: Id?) = chat(conversationId)
    override fun browse() = browse()
    override fun report(card: ProfileCard, reason: ReportReason, details: String?, block: Boolean) = vm.report(card, reason, details, block)
    override fun block(card: ProfileCard) = vm.block(card)
    override fun reportPhoto(card: ProfileCard, photoId: Id, reason: ReportReason, details: String?, block: Boolean) =
        vm.report(card, reason, details, block, photoId = photoId)
    override fun hideCaution(item: LikeItem) = hideCaution.invoke(item)
}

/** Which likes the grid shows: all, super likes, or those with a note. */
enum class LikesFilter { All, Super, Note }

/** The likes [filter] keeps, in the list's order. */
internal fun LikesUiState.shown(filter: LikesFilter): List<LikeItem> = when (filter) {
    LikesFilter.All -> items
    LikesFilter.Super -> items.filter { it.kind == LikeKind.Superlike }
    LikesFilter.Note -> items.filter { !it.comment.isNullOrBlank() }
}

/**
 * The Likes tab (m08, m08b): the title, the filter chips with their counts,
 * and a two-column grid of 244 dp tiles. An open like is its photo with the
 * name, age and badge on the scrim, a tag («سوپرلایک», «رایگان امروز»), the
 * note on its own chip, and a like button; a tap opens the profile. A like
 * the plan hides is its blurred photo only; under the grid, one button to
 * the plans. Nothing else: no subtitle, no captions, no icons on chips.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LikesScreen(
    state: LikesUiState,
    catalog: Catalog,
    commentMax: Int,
    actions: LikesActions,
    modifier: Modifier = Modifier,
    sections: List<Pair<LikesSource, Int>> = emptyList(),
    onSection: (LikesSource) -> Unit = {},
    onBack: (() -> Unit)? = null,
    header: (@Composable () -> Unit)? = null,
    /** Drawn in place of the title row (Explore's, under Discover's header). */
    top: (@Composable () -> Unit)? = null,
    /** Keys of the cautions put away ([app.core.feature.chat.CautionKeys.like]). */
    hiddenCautions: Set<String> = emptySet(),
    /** Who viewed the profile, as the strip over the likes; a tap opens their list. */
    views: LikesUiState? = null,
    /** «بیشتر دیده شو»: a bolt in the title row, and the button while there are no likes. */
    boost: BoostButton? = null,
) {
    val t = AppTheme.template
    val number = rememberNumbers()
    val snackbar = remember { SnackbarHostState() }
    var filter by rememberSaveable { mutableStateOf(LikesFilter.All) }
    val sheets = rememberPeopleSheets()

    Box(modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            // The title row as on Chats (`.thead`): 52 dp, the title centred in it, so it does not move between the tabs.
            val start = if (onBack != null) LikesLayout.backStart else Space.gutter
            if (top != null) top() else Row(
                Modifier
                    .fillMaxWidth()
                    .padding(start = start, end = if (boost != null) LikesLayout.boostEnd else Space.gutter, top = LikesLayout.titleTop)
                    .heightIn(min = LikesLayout.titleHeight),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (onBack != null) AppIconButton(AppIcons.Back, brandString(R.string.ui_back), onBack)
                Text(
                    brandString(
                        when (state.source) {
                            LikesSource.Likes -> R.string.tab_likes
                            LikesSource.SecondLook -> R.string.likes_second_look
                            LikesSource.QuickPasses -> R.string.likes_quick_passes
                            LikesSource.Views -> R.string.likes_views
                            LikesSource.Explore -> R.string.tab_explore
                        },
                    ),
                    style = t.type.h1,
                    color = t.colors.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
                if (boost != null && state.items.isNotEmpty()) {
                    val on = boost.minutesLeft != null
                    AppIconButton(AppIcons.Bolt, boost.label(brandString(R.string.likes_empty_boost)), boost.ask, tint = if (on) t.colors.primary else null)
                }
            }
            val ready = state.status == LikesStatus.Ready && state.items.isNotEmpty()
            if (header != null) {
                header()
            } else if (ready || sections.isNotEmpty()) {
                FilterChips(state, filter, number, sections, onSection) { filter = it }
            }
            if (views != null) ViewsStrip(views) { onSection(LikesSource.Views) }
            if (state.status == LikesStatus.Loading && state.items.isEmpty()) {
                SkeletonGrid()
            } else {
                // Pull to reload, on the list and on what stands in for it (no likes yet, offline, failed).
                PullToRefreshBox(
                    isRefreshing = state.refreshing,
                    onRefresh = actions::refresh,
                    modifier = Modifier.fillMaxSize(),
                ) {
                    when {
                        state.status == LikesStatus.Offline -> Pane(brandString(R.string.error_offline), brandString(R.string.action_try_again), actions::refresh)
                        state.status == LikesStatus.Failed -> Pane(brandString(R.string.error_generic), brandString(R.string.action_try_again), actions::refresh)
                        // Back to the likes from a list opened over them; to the deck where the list is a tab of its own.
                        state.items.isEmpty() && state.source == LikesSource.SecondLook ->
                            Pane(brandString(R.string.likes_second_look_empty), brandString(if (onBack != null) R.string.ui_back else R.string.likes_empty_action), actions::browse, R.drawable.empty_views)
                        state.items.isEmpty() && state.source == LikesSource.QuickPasses ->
                            Pane(brandString(R.string.likes_quick_passes_empty), brandString(if (onBack != null) R.string.ui_back else R.string.likes_empty_action), actions::browse, R.drawable.empty_deck)
                        state.items.isEmpty() && state.source == LikesSource.Views ->
                            Pane(brandString(R.string.likes_views_empty), brandString(if (onBack != null) R.string.ui_back else R.string.likes_empty_action), actions::browse, R.drawable.empty_views)
                        state.items.isEmpty() && state.source == LikesSource.Explore ->
                            Pane(brandString(R.string.explore_empty), brandString(R.string.likes_empty_action), actions::browse, R.drawable.empty_explore)
                        state.items.isEmpty() && boost != null ->
                            Pane(brandString(R.string.likes_empty_title), boost.label(brandString(R.string.likes_empty_boost)), boost.ask, R.drawable.empty_likes, primary = true) {
                                TextAction(brandString(R.string.likes_empty_action), actions::browse)
                            }
                        state.items.isEmpty() -> Pane(brandString(R.string.likes_empty_title), brandString(R.string.likes_empty_action), actions::browse, R.drawable.empty_likes)
                        else -> {
                            LikesGrid(
                                state,
                                state.shown(filter),
                                number,
                                actions,
                                filtered = filter != LikesFilter.All,
                                hiddenCautions = hiddenCautions,
                                onReportCaution = { card, reason ->
                                    sheets.report(card, reason = reason.wire)
                                },
                            )
                            ListFade(Modifier.align(Alignment.BottomCenter))
                        }
                    }
                }
            }
        }
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(start = Space.gutter, end = Space.gutter, bottom = snackbarBottomPadding)) { data ->
            AppSnackbar(data.visuals.message)
        }
    }

    PeopleOverlays(state, catalog, commentMax, actions, sheets, snackbar)
}

/**
 * Who is being reported, blocked or written to over a list of people: it
 * survives the activity being made again; the card is looked up by id. A
 * report may open with a reason (a caution's) and be about one photo.
 */
@Stable
internal class PeopleSheets {
    var reporting by mutableStateOf<String?>(null)
    var reportingReason by mutableStateOf<String?>(null)
    var reportingPhoto by mutableStateOf<String?>(null)
    var blocking by mutableStateOf<String?>(null)
    var writing by mutableStateOf<String?>(null)

    fun report(card: ProfileCard, reason: String? = null, photo: String? = null) {
        reporting = card.id
        reportingReason = reason
        reportingPhoto = photo
    }

    companion object {
        val Saver = listSaver<PeopleSheets, String?>(
            save = { listOf(it.reporting, it.reportingReason, it.reportingPhoto, it.blocking, it.writing) },
            restore = { (reporting, reason, photo, blocking, writing) ->
                PeopleSheets().also {
                    it.reporting = reporting
                    it.reportingReason = reason
                    it.reportingPhoto = photo
                    it.blocking = blocking
                    it.writing = writing
                }
            },
        )
    }
}

@Composable
internal fun rememberPeopleSheets(): PeopleSheets = rememberSaveable(saver = PeopleSheets.Saver) { PeopleSheets() }

/** What opens over a list of people, wherever it is drawn: the profile, the message, a report or a block, the like on one item, the match, the plans; its notices on [snackbar]. */
@Composable
internal fun PeopleOverlays(state: LikesUiState, catalog: Catalog, commentMax: Int, actions: LikesActions, sheets: PeopleSheets, snackbar: SnackbarHostState) {
    val paywall = LocalPaywall.current
    // A notice while the profile is up is drawn over it (its window covers this screen's).
    val notice: DetailsNotice? = state.message?.let { message ->
        val text = when (message.notice) {
            LikesNotice.LikeOffline -> brandString(R.string.deck_like_offline)
            LikesNotice.LikeFailed -> brandString(R.string.deck_like_failed)
            LikesNotice.RateLimited -> brandString(R.string.deck_rate_limited)
            LikesNotice.Passed -> brandString(R.string.likes_pass_done, isolate(message.name.orEmpty()))
            LikesNotice.Reported -> brandString(R.string.deck_reported)
            LikesNotice.Blocked -> brandString(R.string.deck_blocked, isolate(message.name.orEmpty()))
            LikesNotice.Offline -> brandString(R.string.error_offline)
            LikesNotice.SafetyFailed -> brandString(R.string.deck_safety_failed)
        }
        DetailsNotice(message.id, text)
    }
    if (notice != null && state.details == null) {
        LaunchedEffect(notice.id) {
            // Left halfway, it was still said.
            try {
                snackbar.showSnackbar(notice.text)
            } finally {
                actions.messageShown(notice.id)
            }
        }
    }
    // A hidden like opens the plans that show it, straight away (no sheet in between).
    LaunchedEffect(state.upsell) {
        if (state.upsell) {
            actions.dismissUpsell()
            // The title says how many like the person: the server's total, when it has one.
            val entry = when (state.source) {
                LikesSource.Likes -> PaywallEntry.SEE_LIKES
                LikesSource.SecondLook, LikesSource.QuickPasses -> PaywallEntry.SECOND_LOOK
                LikesSource.Views -> PaywallEntry.PROFILE_VIEWS
                LikesSource.Explore -> PaywallEntry.GENERAL
            }
            paywall.open(PaywallRequest.Plans(entry, likes = state.total.takeIf { it > 0 }))
        }
    }

    fun known(id: String?): ProfileCard? = id?.let { wanted ->
        state.details?.takeIf { it.id == wanted } ?: state.items.firstNotNullOfOrNull { item -> item.liker?.takeIf { it.id == wanted } }
    }
    val reporting = known(sheets.reporting)
    val blocking = known(sheets.blocking)
    state.details?.let { card ->
        ProfileDetailsDialog(
            card = card,
            catalog = catalog,
            // Someone who liked the account is liked back; anyone else is liked as in the deck.
            source = if (state.source == LikesSource.Likes || state.source == LikesSource.SecondLook) DetailsSource.Likes else DetailsSource.Deck,
            onDismiss = actions::closeDetails,
            onPass = actions::pass,
            onLike = actions::likeBack,
            onSuperlike = null,
            onLikeItem = actions::openItemLike,
            // Someone who liked the account opens a chat by a like back: no first message is spent on them.
            onMessage = if (state.source == LikesSource.Likes) null else { { sheets.writing = card.id } },
            onReport = {
                sheets.report(card)
            },
            onReportPhoto = { photo ->
                sheets.report(card, photo = photo.id)
            },
            onBlock = { sheets.blocking = card.id },
            notice = notice,
            onNoticeShown = actions::messageShown,
            writing = sheets.writing == card.id,
            onWriteEnd = { sheets.writing = null },
            onOpenChat = actions::openChat,
        )
    }
    reporting?.let { card ->
        val photoId = sheets.reportingPhoto
        ReportSheet(
            name = card.name,
            catalog = catalog,
            withMessage = false,
            onDismiss = { sheets.reporting = null },
            onSend = { reason, details, block ->
                sheets.reporting = null
                if (photoId != null) actions.reportPhoto(card, photoId, reason, details, block) else actions.report(card, reason, details, block)
            },
            evidenceNote = brandString(if (photoId != null) R.string.report_photo_note else R.string.report_profile_note),
            initialReason = ReportReason.entries.firstOrNull { it.wire == sheets.reportingReason && it != ReportReason.Unknown },
        )
    }
    blocking?.let { card ->
        AppDialog(
            title = brandString(R.string.chat_block_title, isolate(card.name)),
            body = null,
            confirm = brandString(R.string.profile_block),
            onConfirm = {
                sheets.blocking = null
                actions.block(card)
            },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = { sheets.blocking = null },
        )
    }
    state.itemLike?.let { target ->
        ItemLikeSheet(target, state.itemLikeState, commentMax, { actions.sendItemLike(target, it) }, actions::dismissItemLike)
    }
    state.quota?.let { (action, resetsAt) -> QuotaSheet(action, resetsAt, actions::dismissQuota) }
    state.match?.let { match ->
        MatchMomentDialog(
            their = match.card,
            myPhoto = match.myPhoto,
            onSendMessage = {
                actions.dismissMatch()
                actions.openChat(match.conversationId)
            },
            onDismiss = actions::dismissMatch,
            conversationId = match.conversationId,
            openers = matchOpeners(match.card, catalog),
        )
    }
}

/**
 * «همه ۱۲», «سوپرلایک ۲», «با یادداشت ۳»: the selected one in the selected
 * treatment with its check. All counts the server's total; the others count
 * the likes loaded so far (the server sends no count per kind). A filter
 * with nothing in it is left out, and the row with it when only «همه» is left.
 */
@Composable
private fun FilterChips(
    state: LikesUiState,
    filter: LikesFilter,
    number: (Int) -> String,
    sections: List<Pair<LikesSource, Int>>,
    onSection: (LikesSource) -> Unit,
    onFilter: (LikesFilter) -> Unit,
) {
    val superlikes = state.items.count { it.kind == LikeKind.Superlike }
    val notes = state.items.count { !it.comment.isNullOrBlank() }
    if (superlikes == 0 && notes == 0 && filter == LikesFilter.All && sections.isEmpty()) return
    // The server's total can run to thousands: grouped as the language writes them («۱٬۲۴۵», "1,245", "1.245").
    val language = rememberLanguage()
    val all = Numerals.format(state.total.coerceAtLeast(state.items.size), language) + if (state.totalPlus) "+" else ""
    ChipRow(Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, top = LikesLayout.chipsTop), group = true) {
        ChoiceChip(brandString(R.string.likes_filter_all), filter == LikesFilter.All, { onFilter(LikesFilter.All) }, count = all, kind = ChoiceKind.Tab)
        if (superlikes > 0 || filter == LikesFilter.Super) {
            ChoiceChip(brandString(R.string.likes_filter_super), filter == LikesFilter.Super, { onFilter(LikesFilter.Super) }, count = number(superlikes), kind = ChoiceKind.Tab)
        }
        if (notes > 0 || filter == LikesFilter.Note) {
            ChoiceChip(brandString(R.string.likes_filter_note), filter == LikesFilter.Note, { onFilter(LikesFilter.Note) }, count = number(notes), kind = ChoiceKind.Tab)
        }
        // The other lists: a tap opens one in place of this one.
        for ((source, count) in sections) {
            val label = when (source) {
                LikesSource.Views -> R.string.likes_views
                LikesSource.QuickPasses -> R.string.likes_quick_passes
                else -> R.string.likes_second_look
            }
            ChoiceChip(brandString(label), false, { onSection(source) }, count = number(count), kind = ChoiceKind.Tab)
        }
    }
}

/**
 * What the locked grid shows (m08): every open like (the day's free look, a
 * super like the server opened) and blurred ones up to [LOCKED_PREVIEW]
 * tiles in all, in the server's order; the button under them says the rest.
 */
internal fun lockedPreview(shown: List<LikeItem>): List<LikeItem> {
    var room = (LOCKED_PREVIEW - shown.count { it.liker != null }).coerceAtLeast(0)
    return shown.filter { item -> item.liker != null || room-- > 0 }
}

/** Two rows of the design's two columns. */
internal const val LOCKED_PREVIEW = 4

@Composable
private fun LikesGrid(
    state: LikesUiState,
    shown: List<LikeItem>,
    number: (Int) -> String,
    actions: LikesActions,
    filtered: Boolean = false,
    hiddenCautions: Set<String> = emptySet(),
    onReportCaution: (ProfileCard, ReportReason) -> Unit = { _, _ -> },
) {
    // Without `see_likes` the grid is a preview over one button; more blurred pages would add nothing.
    val locked = state.anyHidden
    val tiles = if (locked) lockedPreview(shown) else shown
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = LikesLayout.tileMin),
        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = LikesLayout.gridTop, bottom = listBottomPadding),
        horizontalArrangement = Arrangement.spacedBy(LikesLayout.gap),
        verticalArrangement = Arrangement.spacedBy(LikesLayout.gap),
        modifier = Modifier.fillMaxSize(),
    ) {
        itemsIndexed(tiles, key = { index, item -> item.liker?.id ?: "hidden:$index" }) { _, item ->
            // The comment's caution under its tile: the row is as tall as its tallest cell.
            val caution = item.shownCaution(hiddenCautions)
            val liker = item.liker
            Column {
                LikeTile(
                    item = item,
                    dailyReveal = state.isDailyReveal(item),
                    number = number,
                    onClick = { actions.open(item) },
                    onLike = { actions.likeBack(item) },
                    onCongratulate = actions::openItemLike,
                    liking = item.liker?.id in state.liking,
                )
                if (caution != null && liker != null) {
                    CautionCard(
                        caution,
                        maxWidth = Dp.Unspecified,
                        onReport = { onReportCaution(liker, cautionReason(caution)) },
                        onHide = { actions.hideCaution(item) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
        if (state.anyHidden) {
            item(key = "see-all", span = { GridItemSpan(maxLineSpan) }) {
                PrimaryButton(
                    brandString(
                        when (state.source) {
                            LikesSource.Likes -> R.string.likes_see_all
                            LikesSource.SecondLook -> R.string.likes_second_look_unlock
                            LikesSource.QuickPasses -> R.string.likes_quick_passes_unlock
                            LikesSource.Views -> R.string.likes_views_unlock
                            LikesSource.Explore -> R.string.likes_see_all
                        },
                    ),
                    onClick = { actions.open(state.items.first { it.liker == null }) },
                    modifier = Modifier.padding(top = LikesLayout.buttonTop - LikesLayout.gap),
                )
            }
        }
        if (!locked && (state.nextCursor != null || state.moreFailed)) {
            item(key = "more", span = { GridItemSpan(maxLineSpan) }) {
                val t = AppTheme.template
                Box(Modifier.fillMaxWidth().padding(vertical = Space.lg), contentAlignment = Alignment.Center) {
                    if (state.moreFailed) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(brandString(R.string.likes_more_failed), style = t.type.bodySm, color = t.colors.text2)
                            TextAction(brandString(R.string.action_try_again), actions::loadMore)
                        }
                    } else if (filtered && !state.loadingMore) {
                        // A filter may leave a few tiles, so this row stays in view: the next page waits to be asked
                        // for, or every page would be read back to back.
                        TextAction(brandString(R.string.likes_show_more), actions::loadMore)
                    } else {
                        CircularProgressIndicator(color = t.colors.text3, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                        LaunchedEffect(state.nextCursor) { actions.loadMore() }
                    }
                }
            }
        }
    }
}

/**
 * Under a floating tab bar the grid fades into the page behind it (neon's
 * `.listfade`: the bar's room plus 40 dp, the page colour from 46 %). A
 * docked bar is opaque and takes its own room: nothing.
 */
@Composable
private fun ListFade(modifier: Modifier) {
    val t = AppTheme.template
    if (t.switches.tabBar != TabBarStyle.Floating) return
    val bar = LocalTabBarSpace.current ?: return
    Box(
        modifier
            .fillMaxWidth()
            .height(bar + LikesLayout.fadeAbove)
            .background(Brush.verticalGradient(0f to Color.Transparent, LikesLayout.fadeStop to t.colors.bg, 1f to t.colors.bg)),
    )
}

/**
 * One like. Open: the photo, the bottom scrim, the tag at the top start,
 * the note on its chip, «نام، سن» with the badge (and the online dot) at the
 * bottom start, and the 40 dp like button (48 dp target) at the bottom end;
 * a tap opens the profile. Hidden: the blurhash under `--photo-locked-filter`
 * and its tag; a tap opens the plans. Someone whose birthday it is has the
 * tag «تولدشه» and [onCongratulate].
 */
@Composable
private fun LikeTile(item: LikeItem, dailyReveal: Boolean, number: (Int) -> String, onClick: () -> Unit, onLike: () -> Unit, liking: Boolean = false, onCongratulate: (LikeTarget) -> Unit = {}) {
    val t = AppTheme.template
    val card = item.liker
    val shape = RoundedCornerShape(t.radii.card)
    val label = if (card != null) brandString(R.string.likes_open_profile, isolate(card.name)) else brandString(R.string.likes_hidden_person)
    val describe = card?.let { nameAndAge(it, number) } ?: brandString(R.string.likes_hidden_person)
    Box(
        Modifier
            .fillMaxWidth()
            .aspectRatio(LikesLayout.tileAspect)
            .clip(shape)
            .background(t.colors.photoPlaceholder)
            .clickable(onClickLabel = label, role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = describe },
    ) {
        if (card != null) {
            PhotoImage(card.photos.firstOrNull(), null, Modifier.fillMaxSize(), alignment = LikesLayout.photoAlignment)
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .fillMaxHeight(LikesLayout.scrimShare)
                    .background(t.paints.photoScrimBottom),
            )
        } else {
            BlurHashImage(
                item.blurhash,
                Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        scaleX = LikesLayout.lockedScale
                        scaleY = LikesLayout.lockedScale
                    }
                    .photoFilter(t.filters.photoLockedFilter),
            )
        }
        val tag = when {
            item.kind == LikeKind.Superlike -> brandString(R.string.likes_superlike)
            dailyReveal -> brandString(R.string.likes_free_today)
            card?.birthday == true -> brandString(R.string.birthday_today)
            else -> null
        }
        if (tag != null) Pill(tag, Modifier.align(Alignment.TopStart).padding(LikesLayout.tagInset), kind = PillKind.Tag)
        if (card == null) return@Box
        // The note sits on its own, 64 dp up from the tile's bottom (`.note{bottom:64px}`).
        item.comment?.takeIf { it.isNotBlank() }?.let { comment ->
            val rtl = startsRightToLeft(comment)
            Text(
                // The note's own script picks its quotes and its direction: «…» right to left, “…” left to right.
                if (rtl) "«$comment»" else "“$comment”",
                style = t.type.bodySm.copy(textDirection = if (rtl) TextDirection.Rtl else TextDirection.Ltr),
                color = t.colors.onPhoto,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .fillMaxWidth()
                    .padding(start = LikesLayout.noteInset, end = LikesLayout.noteInset, bottom = LikesLayout.noteBottom)
                    .background(t.colors.noteFill, RoundedCornerShape(t.sizes.noteR))
                    .padding(t.sizes.notePad),
            )
        }
        // On their birthday the note's place holds «تبریک بگو», which opens a like with the wish already written.
        val wish = birthdayWish(card)
        if (wish != null && item.comment.isNullOrBlank()) {
            CongratulateButton(
                onClick = { onCongratulate(wish) },
                enabled = !liking,
                modifier = Modifier.align(Alignment.BottomStart).padding(start = LikesLayout.noteInset, end = LikesLayout.noteInset, bottom = LikesLayout.wishBottom),
            )
        }
        // «نام، سن», the badge and the online dot, centred on the like button's 40 dp
        // circle; the line stays clear of the circle, and the dot goes before the name is cut.
        Box(
            Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth()
                .padding(start = LikesLayout.nameStart, end = LikesLayout.nameEnd, bottom = LikesLayout.likeInset)
                .height(LikesLayout.like),
            contentAlignment = Alignment.CenterStart,
        ) {
            TileName(card.name, card.age, number, verified = card.verified, online = card.activeRecently)
        }
        LikeButton(onLike, enabled = !liking, modifier = Modifier.align(Alignment.BottomEnd).padding(LikesLayout.likeInset - (LikesLayout.likeTarget - LikesLayout.like) / 2))
    }
}

/**
 * The tile's name line: the name and age (`--type-h3`, one line), the badge
 * and the online dot, as wide as they need up to the room there is. The dot
 * is left out when the three do not fit; then the name is cut, never the age or the badge.
 * One measure pass, no subcomposition: a grid draws many of these.
 */
@Composable
private fun TileName(name: String, age: Int?, number: (Int) -> String, verified: Boolean, online: Boolean) {
    val t = AppTheme.template
    Layout(
        content = {
            NameAgeLine(name, age, number, style = t.type.h3, color = t.colors.onPhoto)
            if (verified) VerifiedBadge(LikesLayout.badge)
            if (online) Box(Modifier.size(LikesLayout.onlineDot).background(t.colors.online, CircleShape))
        },
    ) { measurables, constraints ->
        val gap = LikesLayout.nameGap.roundToPx()
        val dotGap = LikesLayout.dotGap.roundToPx()
        val free = Constraints()
        val badge = if (verified) measurables[1].measure(free) else null
        val dot = if (online) measurables.last().measure(free) else null
        val badgeWidth = badge?.let { it.width + gap } ?: 0
        val dotWidth = dot?.let { it.width + dotGap } ?: 0
        val room = constraints.maxWidth
        val natural = measurables[0].maxIntrinsicWidth(Constraints.Infinity)
        val showDot = dot != null && natural + badgeWidth + dotWidth <= room
        val nameRoom = (room - badgeWidth - if (showDot) dotWidth else 0).coerceAtLeast(0)
        val text = measurables[0].measure(Constraints(maxWidth = nameRoom))
        val height = maxOf(text.height, badge?.height ?: 0, dot?.height ?: 0)
        val width = text.width + badgeWidth + if (showDot) dotWidth else 0
        layout(width, height) {
            text.placeRelative(0, (height - text.height) / 2)
            var x = text.width
            badge?.let {
                x += gap
                it.placeRelative(x, (height - it.height) / 2)
                x += it.width
            }
            if (showDot) dot?.let { it.placeRelative(x + dotGap, (height - it.height) / 2) }
        }
    }
}

/** Whether [text]'s first strong letter is written right to left (Persian, Arabic, Hebrew). */
internal fun startsRightToLeft(text: String): Boolean {
    for (c in text) {
        when (Character.getDirectionality(c)) {
            Character.DIRECTIONALITY_RIGHT_TO_LEFT, Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC -> return true
            Character.DIRECTIONALITY_LEFT_TO_RIGHT -> return false
        }
    }
    return false
}

/** The tile's like: 40 dp in `--like-fill` with the heart, in its 48 dp target. */
@Composable
private fun LikeButton(onClick: () -> Unit, enabled: Boolean, modifier: Modifier) {
    val t = AppTheme.template
    val label = brandString(R.string.deck_action_like)
    Box(
        modifier
            .size(LikesLayout.likeTarget)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics {
                contentDescription = label
                role = Role.Button
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(LikesLayout.like).background(t.paints.likeFill, CircleShape), contentAlignment = Alignment.Center) {
            Icon(AppIcons.Heart, contentDescription = null, tint = t.colors.onLike, modifier = Modifier.size(LikesLayout.heart))
        }
    }
}

/** Tile shapes while the first page is on its way (also Explore's, before its tabs are known); one label for TalkBack. */
@Composable
internal fun SkeletonGrid() {
    val t = AppTheme.template
    val label = brandString(R.string.deck_loading)
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = LikesLayout.tileMin),
        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = LikesLayout.gridTop),
        horizontalArrangement = Arrangement.spacedBy(LikesLayout.gap),
        verticalArrangement = Arrangement.spacedBy(LikesLayout.gap),
        userScrollEnabled = false,
        modifier = Modifier.fillMaxSize().semantics { contentDescription = label },
    ) {
        items(SKELETON_TILES) {
            Box(Modifier.fillMaxWidth().aspectRatio(LikesLayout.tileAspect).skeleton(RoundedCornerShape(t.radii.card)))
        }
    }
}

/**
 * «۵ نفر پروفایلت رو دیدن» with the latest of them: blurred while the plan
 * hides them. The count is the server's own.
 */
@Composable
private fun ViewsStrip(views: LikesUiState, onClick: () -> Unit) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    val count = Numerals.format(views.total, rememberLanguage()) + if (views.totalPlus) "+" else ""
    Row(
        Modifier
            .fillMaxWidth()
            .padding(start = Space.gutter, end = Space.gutter, top = LikesLayout.stripTop)
            .clip(shape)
            .background(t.colors.surface2)
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = LikesLayout.stripMin)
            .padding(horizontal = Space.md, vertical = Space.sm)
            .semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Faces(views.items, LikesLayout.stripFace, t.colors.surface2)
        Text(
            brandPlural(R.plurals.likes_views_strip, views.total, count),
            style = t.type.bodyStrong,
            color = t.colors.text,
            modifier = Modifier.weight(1f),
        )
        Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(20.dp))
    }
}

/** The first faces of a list, one over the other on [ground]; blurred where the plan hides them. */
@Composable
internal fun Faces(items: List<LikeItem>, size: Dp, ground: Color) {
    Row(horizontalArrangement = Arrangement.spacedBy(-LikesLayout.stripOverlap)) {
        for (item in items.take(STRIP_FACES)) {
            Box(Modifier.size(size).clip(CircleShape).background(ground).padding(2.dp).clip(CircleShape)) {
                val face = item.liker?.photos?.firstOrNull()
                if (face != null) PhotoImage(face, null, Modifier.fillMaxSize(), alignment = LikesLayout.photoAlignment) else BlurHashImage(item.blurhash, Modifier.fillMaxSize())
            }
        }
    }
}

private const val STRIP_FACES = 3

/** The title and one action, centred (empty, offline, failed), with [more] under it. */
@Composable
private fun Pane(title: String, action: String, onAction: () -> Unit, @DrawableRes photo: Int? = null, primary: Boolean = false, more: (@Composable () -> Unit)? = null) {
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = listBottomPadding), contentAlignment = Alignment.Center) {
        EmptyState(title = title, action = action, onAction = onAction, photo = photo, primary = primary, more = more)
    }
}

private const val SKELETON_TILES = 6

/** The Likes tab's layout, from the design's 412 × 892 board (status bar 32 dp). */
private object LikesLayout {
    /** The title row: 12 dp under the status bar, 52 dp tall (`.thead`). */
    val titleTop = 12.dp
    val titleHeight = 52.dp

    /** Second Look's back button: its 48 dp target starts 4 dp in, so the arrow lines up with the gutter. */
    val backStart = 4.dp

    /** The bolt's 48 dp target at the other end. */
    val boostEnd = 8.dp

    /** «۵ نفر پروفایلت رو دیدن»: up to three faces, each over a third of the last. */
    val stripTop = 8.dp
    val stripMin = 64.dp
    val stripFace = 40.dp
    val stripOverlap = 14.dp

    /** The chips' 48 dp targets start 6 dp under the title row (the chips themselves at 104). */
    val chipsTop = 6.dp

    /** The grid's first row, 14 dp under the chips' targets (at 164). */
    val gridTop = 14.dp
    val gap = 10.dp

    /** A tile is 181 × 244 dp on the design's phone; two columns down to 156 dp each. */
    val tileMin = 156.dp
    const val tileAspect = 181f / 244f

    /** The faces sit high in a portrait (`background-position: 50% 20%`). */
    val photoAlignment = androidx.compose.ui.BiasAlignment(0f, -0.6f)
    const val scrimShare = 0.58f
    const val lockedScale = 1.15f
    val tagInset = 10.dp
    val noteInset = 10.dp

    /** The note's bottom 64 dp above the tile's (`.note{bottom:64px}`). */
    val noteBottom = 64.dp

    /** «تبریک بگو» in the note's place: its 48 dp target is 6 dp taller than the pill on each side. */
    val wishBottom = 52.dp
    val nameStart = 12.dp

    /**
     * The name line may run up to the like circle (10 + 40 dp from the
     * tile's end): on the board «یاسمن، ۲۳» with its badge and dot ends
     * 1.5 dp from it (`.lname` runs on past `left:60px`).
     */
    val nameEnd = 50.dp
    val nameGap = 6.dp

    /** The online dot 4 dp after the badge, so an ordinary name keeps it on a narrow tile. */
    val dotGap = 4.dp
    val badge = 18.dp
    val onlineDot = 10.dp

    val like = 40.dp
    val likeTarget = 48.dp
    val heart = 20.dp
    val likeInset = 10.dp

    /** The button 24 dp under the grid. */
    val buttonTop = 24.dp
    val fadeAbove = 40.dp
    const val fadeStop = 0.46f
}
