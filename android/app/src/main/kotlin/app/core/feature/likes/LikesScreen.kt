package app.core.feature.likes

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridItemScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.announce.PageBanner
import app.core.feature.announce.UnfoldingBanner
import app.core.feature.announce.rememberPageBanner
import app.core.feature.boost.BoostButton
import app.core.feature.boost.BoostHost
import app.core.feature.card.DetailsNotice
import app.core.feature.card.DetailsSource
import app.core.feature.card.LikeTarget
import app.core.feature.card.ProfileDetailsDialog
import app.core.feature.card.isolate
import app.core.feature.card.rememberMiddle
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.CautionCard
import app.core.feature.chat.CautionKeys
import app.core.feature.chat.ReportSheet
import app.core.feature.chat.cautionReason
import app.core.feature.chat.listTime
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.chat.shownCaution
import app.core.feature.deck.ItemLikeSheet
import app.core.feature.deck.QuotaSheet
import app.core.feature.match.MatchMomentDialog
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallRequest
import app.core.i18n.brandString
import app.core.media.LocalPhotoCache
import app.core.model.AnnouncementPlace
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
import app.core.ui.components.AppSnackbar
import app.core.ui.components.ButtonTone
import app.core.ui.components.EmptyState
import app.core.ui.components.LocalTabBarSpace
import app.core.ui.components.PrimaryButton
import app.core.ui.components.TabBarLayout
import app.core.ui.components.TextAction
import app.core.ui.components.ToTopOnTabAgain
import app.core.ui.components.listBottomPadding
import app.core.ui.components.overPagePhoto
import app.core.ui.components.skeleton
import app.core.ui.components.snackbarBottomPadding
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import java.io.File
import java.time.Instant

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
    LaunchedEffect(vm, entitlements) { entitlements?.let(vm::planRead) }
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
    // The tab chosen again while it is in front: its own list, whichever of the others is open.
    ToTopOnTabAgain { section = LikesSource.Likes }
    val config by graph.config.config.collectAsStateWithLifecycle()
    val banner = rememberPageBanner(AnnouncementPlace.Likes)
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
    // What is new since the list was last left: kept on the phone, because the server says no time for a like.
    val account by graph.chat.sync.account.collectAsStateWithLifecycle()
    val seen = remember(context) { LikesSeen(context) }
    var before by remember { mutableStateOf<Int?>(null) }
    var looking by remember { mutableStateOf(false) }
    val listed by rememberUpdatedState(state)
    LifecycleStartEffect(vm, account) {
        before = account?.let(seen::total)
        onStopOrDispose {
            val who = account
            if (looking && who != null && listed.status == LikesStatus.Ready) {
                seen.looked(who, listed.total)
                vm.looked()
            }
        }
    }
    LaunchedEffect(section, state.status) { if (section == LikesSource.Likes && state.status == LikesStatus.Ready) looking = true }
    val likes = remember(state, before) { before?.let { state.copy(freshHidden = (state.total - it).coerceAtLeast(0)) } ?: state }
    // The plans lie over the page: a list they opened waits for them to go before it is seen opening.
    val plans by graph.paywall.request.collectAsStateWithLifecycle()
    val covered = plans != null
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
        LikesSource.SecondLook -> LikesScreen(secondState, catalog, commentMax, secondActions, modifier, onBack = back, hiddenCautions = hidden, covered = covered)
        LikesSource.QuickPasses -> LikesScreen(quickState, catalog, commentMax, quickActions, modifier, onBack = back, hiddenCautions = hidden, covered = covered)
        LikesSource.Views -> BoostHost { boost ->
            LikesScreen(viewsState, catalog, commentMax, viewsActions, modifier, onBack = back, hiddenCautions = hidden, boost = boost, covered = covered)
        }
        // The Likes tab never shows an Explore list (that is Discover's).
        LikesSource.Likes, LikesSource.Explore -> {
            // The other lists, while they hold someone.
            val sections = listOfNotNull(
                secondState.total.takeIf { secondState.status == LikesStatus.Ready && it > 0 }?.let { LikesSource.SecondLook to it },
                quickState.total.takeIf { quickOn && quickState.status == LikesStatus.Ready && it > 0 }?.let { LikesSource.QuickPasses to it },
            )
            BoostHost { boost ->
                LikesScreen(
                    state = likes,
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
                    coming = viewsState.coming || secondState.coming || (quickOn && quickState.coming),
                    boost = boost,
                    covered = covered,
                    banner = banner,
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
enum class LikesFilter {
    All, Super, Note;

    internal fun keeps(item: LikeItem): Boolean = when (this) {
        All -> true
        Super -> item.kind == LikeKind.Superlike
        Note -> !item.comment.isNullOrBlank()
    }
}

/** What stands on the page: the people (or their places while they are read), or why there is nobody. */
private enum class Standing { People, Empty, Offline, Failed }

/**
 * A list of people as a grid of 3:4 tiles ([PersonTile]): who likes the
 * account, and by its [LikesUiState.source] the passed, the views and
 * Explore's lists. The title says how many there are ([LikesTitle]), the
 * chips under it narrow the likes or open the other lists ([LikesChips]).
 *
 * While the plan hides anyone the paid button to them is pinned above the
 * tab bar, so it is never out of sight, and the grid ends above it. A plan
 * that opens them while the list is on screen opens each tile in its place,
 * once the plans no longer cover it ([covered]).
 *
 * [lead] scrolls with the people, before them, in place of the title's chips
 * (Explore's collections); [keep] leaves out some of the people read so
 * far, and [onKeepAll] puts it away.
 */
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
    lead: (@Composable () -> Unit)? = null,
    /** Drawn in place of the title row (Explore's, under Discover's header). */
    top: (@Composable () -> Unit)? = null,
    /** Keys of the cautions put away ([app.core.feature.chat.CautionKeys.like]). */
    hiddenCautions: Set<String> = emptySet(),
    /** Who viewed the profile, as a chip with their faces; a tap opens their list. */
    views: LikesUiState? = null,
    /** Whether the other lists are still on their way for the first time: their chips' place is kept. */
    coming: Boolean = false,
    /** «بیشتر دیده شو»: a bolt in the likes' title row, and the button while nobody has liked or viewed the profile. */
    boost: BoostButton? = null,
    covered: Boolean = false,
    keep: ((LikeItem) -> Boolean)? = null,
    onKeepAll: () -> Unit = {},
    /** What the panel has to say over the likes; it scrolls with them, and stands aside while they are narrowed. */
    banner: PageBanner? = null,
    grid: LazyGridState = rememberLazyGridState(),
) {
    val number = rememberNumbers()
    val snackbar = remember { SnackbarHostState() }
    var filter by rememberSaveable { mutableStateOf(LikesFilter.All) }
    val sheets = rememberPeopleSheets()
    val density = LocalDensity.current
    val locked = state.status == LikesStatus.Ready && state.anyHidden
    var pinned by remember { mutableStateOf(0.dp) }
    val tiles = remember(state.items, state.opened, state.times, state.fresh, state.freshHidden, filter, keep) {
        state.tiles().filter { filter.keeps(it.item) && (keep == null || keep(it.item)) }
    }
    val standing = when {
        state.items.isNotEmpty() || state.status == LikesStatus.Loading -> Standing.People
        state.status == LikesStatus.Offline -> Standing.Offline
        state.status == LikesStatus.Failed -> Standing.Failed
        else -> Standing.Empty
    }
    ToTopOnTabAgain { grid.animateScrollToItem(0) }

    Box(modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            if (top != null) top() else LikesTitle(state, onBack, boost)
            if (lead == null) {
                LikesChips(state, filter, number, views, sections, onSection, onFilter = {
                    // The chosen people from their first one, wherever the list was.
                    grid.requestScrollToItem(0)
                    filter = it
                }, coming = coming)
            }
            AnimatedContent(
                targetState = standing,
                transitionSpec = { fadeIn(tween(Motion.SHORT_MS)) togetherWith fadeOut(tween(Motion.SHORT_MS)) },
                label = "people",
                modifier = Modifier.weight(1f),
            ) { shown ->
                // Pull to read again, on the list and on what stands in for it (no likes yet, offline, failed).
                HeartRefreshBox(state.refreshing, actions::refresh, Modifier.fillMaxSize()) {
                    if (shown == Standing.People) {
                        PeopleGrid(
                            state = state,
                            tiles = tiles,
                            grid = grid,
                            number = number,
                            actions = actions,
                            filtered = filter != LikesFilter.All || keep != null,
                            onKeepAll = {
                                filter = LikesFilter.All
                                onKeepAll()
                            },
                            hiddenCautions = hiddenCautions,
                            onReportCaution = { card, reason -> sheets.report(card, reason = reason.wire) },
                            covered = covered,
                            bottom = if (locked) pinned + LikesLayout.overButton else listBottomPadding,
                            lead = lead,
                            banner = banner,
                        )
                    } else {
                        val head = lead ?: { UnfoldingBanner(banner, Modifier.padding(top = LikesLayout.gridTop)) }
                        Nobody(state.source, shown, actions, boost, back = onBack != null, lead = head)
                    }
                }
            }
        }
        AnimatedVisibility(
            visible = locked,
            enter = fadeIn(tween(Motion.MEDIUM_MS)) + slideInVertically(tween(Motion.LONG_MS, easing = Motion.EmphasizedDecelerate)) { it / 3 },
            exit = fadeOut(tween(Motion.SHORT_MS)) + slideOutVertically(tween(Motion.MEDIUM_MS)) { it / 3 },
            modifier = Modifier.align(Alignment.BottomCenter),
        ) {
            UnlockBar(
                brandString(unlockLabel(state.source)),
                onClick = { state.items.firstOrNull { it.liker == null }?.let(actions::open) },
                modifier = Modifier.onSizeChanged { pinned = with(density) { it.height.toDp() } },
            )
        }
        // Above the pinned button while it is up.
        val over = if (locked) (pinned - LikesLayout.barFade + LikesLayout.barGap).coerceAtLeast(0.dp) else snackbarBottomPadding
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(start = Space.gutter, end = Space.gutter, bottom = over)) { data ->
            AppSnackbar(data.visuals.message)
        }
    }

    PeopleOverlays(state, catalog, commentMax, actions, sheets, snackbar)
}

/** The button to the plan that shows the hidden people of this list. */
private fun unlockLabel(source: LikesSource): Int = when (source) {
    LikesSource.Likes, LikesSource.Explore -> R.string.likes_see_all
    LikesSource.SecondLook -> R.string.likes_second_look_unlock
    LikesSource.QuickPasses -> R.string.likes_quick_passes_unlock
    LikesSource.Views -> R.string.likes_views_unlock
}

/** The paid button over a soft end of the page, 12 dp above the tab bar's capsule: always in reach, whatever is scrolled under it. */
@Composable
private fun UnlockBar(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val ground = AppTheme.template.colors.bg
    val bar = LocalTabBarSpace.current ?: 0.dp
    Box(
        modifier
            .fillMaxWidth()
            .background(Brush.verticalGradient(0f to ground.copy(alpha = 0f), 0.3f to ground.copy(alpha = 0.78f), 0.55f to ground))
            .padding(start = Space.gutter, end = Space.gutter, top = LikesLayout.barFade, bottom = (bar - TabBarLayout.fade).coerceAtLeast(0.dp) + LikesLayout.barGap),
    ) {
        PrimaryButton(text, onClick, tone = ButtonTone.Money, icon = AppIcons.Crown)
    }
}

/** Why the list is empty, under Explore's [lead] where there is one, with the way out of it. */
@Composable
private fun Nobody(source: LikesSource, standing: Standing, actions: LikesActions, boost: BoostButton?, back: Boolean, lead: (@Composable () -> Unit)?) {
    val again = brandString(R.string.action_try_again)
    // Back to the likes from a list opened over them; to the deck where the list is a tab of its own.
    val away = brandString(if (back) R.string.ui_back else R.string.likes_empty_action)
    Pane(lead) {
        when {
            standing == Standing.Offline -> EmptyState(brandString(R.string.error_offline), action = again, onAction = actions::refresh)
            standing == Standing.Failed -> EmptyState(brandString(R.string.error_generic), action = again, onAction = actions::refresh)
            source == LikesSource.SecondLook -> EmptyState(brandString(R.string.likes_second_look_empty), action = away, onAction = actions::browse, photo = R.drawable.empty_views)
            source == LikesSource.QuickPasses -> EmptyState(brandString(R.string.likes_quick_passes_empty), action = away, onAction = actions::browse, photo = R.drawable.empty_deck)
            source == LikesSource.Views && boost != null -> NobodyYet(brandString(R.string.likes_views_empty), R.drawable.empty_views, boost, away, actions::browse)
            source == LikesSource.Views -> EmptyState(brandString(R.string.likes_views_empty), action = away, onAction = actions::browse, photo = R.drawable.empty_views)
            source == LikesSource.Explore -> EmptyState(brandString(R.string.explore_empty), action = brandString(R.string.explore_empty_action), onAction = actions::browse, photo = R.drawable.empty_explore)
            boost != null -> NobodyYet(brandString(R.string.likes_empty_title), R.drawable.empty_likes, boost, away, actions::browse)
            else -> EmptyState(brandString(R.string.likes_empty_title), action = away, onAction = actions::browse, photo = R.drawable.empty_likes)
        }
    }
}

/** Nobody has liked or viewed the profile yet ([title], under [photo]'s face): a [boost] to be seen more, and under it the way [away]. */
@Composable
private fun NobodyYet(title: String, @DrawableRes photo: Int, boost: BoostButton, away: String, onAway: () -> Unit) {
    EmptyState(
        title,
        photo = photo,
        more = {
            // One that runs has nothing to sell: the button then says how long it lasts.
            val runs = boost.minutesLeft != null
            PrimaryButton(
                boost.label(brandString(R.string.likes_empty_boost)),
                boost.ask,
                fullWidth = false,
                medium = true,
                tone = if (runs) ButtonTone.Main else ButtonTone.Money,
                icon = AppIcons.Bolt.takeUnless { runs },
            )
            TextAction(away, onAway)
        },
    )
}

/** A page in place of the grid, centred in the room under [lead] and above the tab bar; it scrolls where that is short. */
@Composable
internal fun Pane(lead: (@Composable () -> Unit)? = null, content: @Composable () -> Unit) {
    val listEnd = listBottomPadding
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val high = constraints.maxHeight
        Layout(
            content = {
                Box(Modifier.overPagePhoto().padding(horizontal = Space.gutter)) { lead?.invoke() }
                Box { content() }
            },
            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = listEnd),
        ) { (head, body), constraints ->
            val loose = constraints.copy(minHeight = 0)
            val first = head.measure(loose)
            val words = body.measure(loose)
            val end = (high - listEnd.roundToPx()).coerceAtLeast(first.height + words.height)
            layout(constraints.maxWidth, end) {
                first.placeRelative(0, 0)
                words.placeRelative((constraints.maxWidth - words.width) / 2, first.height + (end - first.height - words.height) / 2)
            }
        }
    }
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
            middle = rememberMiddle(state.ownsMessages),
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
            catalog = catalog,
        )
    }
}

/**
 * The people, or their places while the first page is on its way: one grid
 * for both, so a tile comes in where its place was. A locked list shows
 * everyone read so far and stops there (more hidden pages would add
 * nothing); its last tile says how many more there are.
 */
@Composable
private fun PeopleGrid(
    state: LikesUiState,
    tiles: List<LikesTile>,
    grid: LazyGridState,
    number: (Int) -> String,
    actions: LikesActions,
    filtered: Boolean,
    onKeepAll: () -> Unit,
    hiddenCautions: Set<String>,
    onReportCaution: (ProfileCard, ReportReason) -> Unit,
    covered: Boolean,
    bottom: Dp,
    lead: (@Composable () -> Unit)?,
    banner: PageBanner?,
) {
    val haptics = rememberHaptics()
    val unlock = brandString(unlockLabel(state.source))
    val loading = state.items.isEmpty()
    val locked = state.anyHidden
    val more = if (locked && !filtered) state.total - state.items.size else 0
    val moment = if (state.times.isEmpty()) null else rememberMoment()
    val label = brandString(R.string.deck_loading)
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = LikesLayout.tileMin),
        state = grid,
        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = if (lead == null) LikesLayout.gridTop else 0.dp, bottom = bottom),
        horizontalArrangement = Arrangement.spacedBy(LikesLayout.gap),
        verticalArrangement = Arrangement.spacedBy(LikesLayout.gap),
        userScrollEnabled = !loading,
        modifier = Modifier.fillMaxSize().underHeader(grid).then(if (loading) Modifier.semantics { contentDescription = label } else Modifier),
    ) {
        if (lead != null) item(key = "lead", span = { GridItemSpan(maxLineSpan) }, contentType = "lead") { lead() }
        if (loading) {
            if (state.source == LikesSource.Likes && lead == null) {
                item(key = "line place", span = { GridItemSpan(maxLineSpan) }, contentType = "place") {
                    Column(Modifier.tileMotion(this)) {
                        UnfoldingBanner(banner, Modifier.padding(bottom = LikesLayout.bannerEnd))
                        LinePlace(Modifier)
                    }
                }
            }
            items(SKELETON_TILES, key = { "place:$it" }, contentType = { "place" }) { SkeletonTile(Modifier.tileMotion(this)) }
            return@LazyVerticalGrid
        }
        if (state.source == LikesSource.Likes && !filtered) {
            item(key = "line", span = { GridItemSpan(maxLineSpan) }, contentType = "line") {
                Column(Modifier.tileMotion(this).padding(bottom = LikesLayout.lineEnd)) {
                    UnfoldingBanner(banner, Modifier.padding(bottom = LikesLayout.bannerEnd))
                    Text(brandString(R.string.likes_line), style = lineStyle(), color = AppTheme.template.colors.text2)
                }
            }
        }
        items(tiles, key = { it.key }, contentType = { "person" }) { tile ->
            val item = tile.item
            val liker = item.liker
            // The comment's caution under its tile: the row is as tall as its tallest cell.
            val caution = item.shownCaution(hiddenCautions)
            Column(Modifier.tileMotion(this)) {
                PersonTile(
                    tile = tile,
                    source = state.source,
                    unlock = unlock,
                    number = number,
                    onOpen = { actions.open(item) },
                    onLike = {
                        haptics(Touch.Success)
                        actions.likeBack(item)
                    },
                    onCongratulate = actions::openItemLike,
                    dailyReveal = state.isDailyReveal(item),
                    liking = liker?.id in state.liking,
                    covered = covered,
                    time = tile.at?.let { at -> moment?.invoke(at) },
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
        if (tiles.isEmpty()) {
            item(key = "nobody", span = { GridItemSpan(maxLineSpan) }, contentType = "nobody") {
                EmptyState(brandString(R.string.explore_filter_nobody), Modifier.tileMotion(this), action = brandString(R.string.explore_filter_clear), onAction = onKeepAll)
            }
        }
        val last = state.items.lastIndex
        if (more > 0) {
            item(key = "more people", contentType = "person") {
                MorePeopleTile(
                    brandString(R.string.likes_more_people, number(more)),
                    unlock,
                    LikesTile("more people", state.items[last], last),
                    onOpen = { state.items.firstOrNull { it.liker == null }?.let(actions::open) },
                    modifier = Modifier.tileMotion(this),
                )
            }
        }
        if (!locked && (state.nextCursor != null || state.moreFailed)) {
            item(key = "more", span = { GridItemSpan(maxLineSpan) }, contentType = "more") { MoreRow(state, filtered, actions) }
        }
    }
}

/** The line over the likes: in large text it breaks in two even halves, not one long and a word. */
@Composable
private fun lineStyle() = AppTheme.template.type.bodySm.copy(lineBreak = LineBreak.Heading)

/** The place of the line over the likes, as tall as its words are. */
@Composable
private fun LinePlace(modifier: Modifier) {
    Box(modifier.padding(bottom = LikesLayout.lineEnd), contentAlignment = Alignment.CenterStart) {
        Text(brandString(R.string.likes_line), style = lineStyle(), modifier = Modifier.alpha(0f).clearAndSetSemantics {})
        Box(Modifier.fillMaxWidth(LikesLayout.LINE_PLACE).height(LikesLayout.linePlace).skeleton())
    }
}

/** How a tile comes, goes and makes room: a short fade, and the others glide to their new places. */
@Composable
private fun Modifier.tileMotion(tile: LazyGridItemScope): Modifier {
    val reduced = LocalReducedMotion.current
    return with(tile) {
        if (reduced) {
            animateItem(fadeInSpec = tween(Motion.REDUCED_MS), placementSpec = null, fadeOutSpec = tween(Motion.REDUCED_MS))
        } else {
            animateItem(
                fadeInSpec = tween(Motion.SHORT_MS),
                placementSpec = spring(dampingRatio = 0.86f, stiffness = 380f, visibilityThreshold = IntOffset.VisibilityThreshold),
                fadeOutSpec = tween(Motion.MEDIUM_MS),
            )
        }
    }
}

/** The end of the people read so far: the next page, or why it did not come. */
@Composable
private fun MoreRow(state: LikesUiState, filtered: Boolean, actions: LikesActions) {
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

/** How long ago a moment was («۲ ساعت پیش», «دیروز»), kept true by the minute. */
@Composable
private fun rememberMoment(): @Composable (Instant) -> String {
    val clock = rememberChatClock()
    val now = rememberMinuteNow()
    val today = rememberToday(now)
    return { at -> listTime(clock, at, today, now, hoursToday = true) }
}

/** The page's colour over the grid's first dp once it is scrolled: the tiles go under the header softly, not at a line. */
@Composable
internal fun Modifier.underHeader(grid: LazyGridState): Modifier {
    val ground = AppTheme.template.colors.bg
    return drawWithContent {
        drawContent()
        val high = LikesLayout.gridTop.toPx()
        val gone = if (grid.firstVisibleItemIndex > 0) 1f else (grid.firstVisibleItemScrollOffset / high).coerceIn(0f, 1f)
        if (gone > 0f) drawRect(Brush.verticalGradient(listOf(ground.copy(alpha = gone), ground.copy(alpha = 0f)), endY = high), size = Size(size.width, high))
    }
}

/** The places of a list on its way, under its [lead] (Explore's, before its collections are known); one label for TalkBack. */
@Composable
internal fun SkeletonGrid(lead: (@Composable () -> Unit)? = null) {
    val label = brandString(R.string.deck_loading)
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = LikesLayout.tileMin),
        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = if (lead == null) LikesLayout.gridTop else 0.dp),
        horizontalArrangement = Arrangement.spacedBy(LikesLayout.gap),
        verticalArrangement = Arrangement.spacedBy(LikesLayout.gap),
        userScrollEnabled = false,
        modifier = Modifier.fillMaxSize().semantics { contentDescription = label },
    ) {
        if (lead != null) item(key = "lead", span = { GridItemSpan(maxLineSpan) }) { lead() }
        items(SKELETON_TILES) { SkeletonTile() }
    }
}

private const val SKELETON_TILES = 6

private object LikesLayout {
    /** The grid's first row, 14 dp under the chips' targets. */
    val gridTop = 14.dp

    /** Between a banner over the likes and their line. */
    val bannerEnd = 14.dp
    val gap = 10.dp

    /** Under the line over the likes, beyond the gap. */
    val lineEnd = 2.dp
    const val LINE_PLACE = 0.62f
    val linePlace = 12.dp

    /** Two columns on every phone, more on a tablet. */
    val tileMin = 132.dp

    /** The pinned button: this far above the tab bar's capsule, on a fade that starts this far above it. */
    val barGap = 12.dp
    val barFade = 44.dp

    /** The last tiles end above the button, a little into its fade. */
    val overButton = 4.dp
}
