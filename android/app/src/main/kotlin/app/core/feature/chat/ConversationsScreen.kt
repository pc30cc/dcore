package app.core.feature.chat

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.announce.PageBanner
import app.core.feature.announce.PageBannerCard
import app.core.feature.announce.UnfoldingBanner
import app.core.feature.announce.rememberPageBanner
import app.core.i18n.brandString
import app.core.i18n.searchFold
import app.core.model.AnnouncementPlace
import app.core.model.Catalog
import app.core.model.Conversation
import app.core.model.Id
import app.core.model.PublicUid
import app.core.model.ReportReason
import app.core.push.OpenTarget
import app.core.sync.FirstTalk
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppSnackbar
import app.core.ui.components.EmptyState
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.ToTopOnTabAgain
import app.core.ui.components.glassSource
import app.core.ui.components.listBottomPadding
import app.core.ui.components.overPagePhoto
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.components.skeleton
import app.core.ui.components.snackbarBottomPadding
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import java.time.Instant
import java.time.LocalDate
import kotlinx.coroutines.flow.combine

/** What the chat list can be asked to do. */
interface ConversationsActions {
    fun open(conversationId: Id)
    /** The thread of first messages with someone not matched yet. */
    fun openFirst(peer: PublicUid)
    fun browse()
    fun refresh()
    fun nearEnd()
    fun dismissPushNotice()

    /** Who likes the account: the Likes tab. */
    fun openLikes() = Unit

    // A row's menu.
    fun setMuted(conversation: Conversation, muted: Boolean) = Unit
    fun unmatch(conversation: Conversation) = Unit
    fun block(peer: PublicUid) = Unit
    fun report(conversation: Conversation, reason: ReportReason, details: String?, block: Boolean) = Unit
    fun report(talk: FirstTalk, reason: ReportReason, details: String?, block: Boolean) = Unit
    fun noticeShown(id: Long) = Unit
}

/** The Chats tab. [modifier] keeps the room of the status bar free (`tabTopInsets`), which the list and its glass bar then run under. */
@Composable
fun ConversationsRoute(onOpen: (Id) -> Unit, onOpenFirst: (PublicUid) -> Unit, onBrowse: () -> Unit, modifier: Modifier = Modifier) {
    val graph = LocalAppGraph.current
    val vm: ConversationsViewModel = viewModel {
        ConversationsViewModel(
            graph.chat.sync,
            graph.push.availability,
            ownProfile = { graph.api.cachedMe()?.profile },
            drafts = Drafts.shared,
            hiddenLikes = combine(graph.likesFeed.total, graph.entitlements.entitlements) { total, plan ->
                total?.takeIf { it.count > 0 && plan?.features?.seeLikes == false }
            },
        )
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    LifecycleStartEffect(vm) {
        vm.shown()
        onStopOrDispose { }
    }
    val actions = remember(vm, onOpen, onOpenFirst, onBrowse) {
        object : ConversationsActions {
            override fun open(conversationId: Id) = onOpen(conversationId)
            override fun openFirst(peer: PublicUid) = onOpenFirst(peer)
            override fun browse() = onBrowse()
            override fun refresh() = vm.refresh()
            override fun nearEnd() = vm.nearEnd()
            override fun dismissPushNotice() = vm.dismissPushNotice()
            override fun openLikes() = graph.push.links.open(OpenTarget.Likes)
            override fun setMuted(conversation: Conversation, muted: Boolean) = vm.setMuted(conversation.id, muted)
            override fun unmatch(conversation: Conversation) = vm.unmatch(conversation.id)
            override fun block(peer: PublicUid) = vm.block(peer)
            override fun report(conversation: Conversation, reason: ReportReason, details: String?, block: Boolean) = vm.report(conversation, reason, details, block)
            override fun report(talk: FirstTalk, reason: ReportReason, details: String?, block: Boolean) = vm.report(talk, reason, details, block)
            override fun noticeShown(id: Long) = vm.noticeShown(id)
        }
    }
    val room = maxOf(WindowInsets.statusBars.asPaddingValues().calculateTopPadding(), STATUS_LEAST)
    ConversationsScreen(state, actions, modifier, catalog = config?.catalog ?: Catalog(), banner = rememberPageBanner(AnnouncementPlace.Chats), room = room)
}

/** What `tabTopInsets` keeps free at the least. */
private val STATUS_LEAST = 32.dp

/** What the Chats tab shows now. */
private enum class ChatsPage { Loading, Empty, List, Search }

/**
 * The Chats tab, laid out as people know a messenger: the title, the search,
 * the new matches as a tray of faces, the filters, then the conversations,
 * newest first, with the first messages written to or by people not matched
 * yet among them. The list runs under the title, which shrinks into a bar of
 * glass; the search field rises into the header and keeps the names that
 * match, new matches too. [room] is the status bar's height where [modifier]
 * keeps it free.
 */
@Composable
fun ConversationsScreen(
    state: ConversationsUiState,
    actions: ConversationsActions,
    modifier: Modifier = Modifier,
    now: Instant = rememberMinuteNow(),
    today: LocalDate = rememberToday(now),
    catalog: Catalog = Catalog(),
    /** What the panel has to say over the chats, under the search. */
    banner: PageBanner? = null,
    room: Dp = 0.dp,
) {
    var searching by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf(ChatFilter.All) }
    val closeSearch = {
        searching = false
        query = ""
    }
    // Back closes the search first (this handler comes after the tabs' own, so it is asked first).
    BackHandler(enabled = searching, onBack = closeSearch)

    val list = rememberLazyListState()
    val found = rememberLazyListState()
    val glass = rememberGlassBackdrop()
    val menu = rememberRowMenu()
    val snackbar = remember { SnackbarHostState() }
    val top = with(LocalDensity.current) { remember(list, this) { ListTop(list, this) } }
    // 0: the search is a field in the list; 1: it is the header.
    val risen = remember { Animatable(if (searching) 1f else 0f) }
    val searchMs = searchMs()
    LaunchedEffect(searching) { risen.animateTo(if (searching) 1f else 0f, tween(searchMs, easing = Motion.EmphasizedDecelerate)) }
    val capsule by remember { derivedStateOf { searching || risen.value > 0f } }
    ToTopOnTabAgain {
        closeSearch()
        list.animateScrollToItem(0)
    }

    val page = when {
        state.loading -> ChatsPage.Loading
        state.empty -> ChatsPage.Empty
        searching -> ChatsPage.Search
        else -> ChatsPage.List
    }
    val headerEnd = room + TopLayout.titleTop + TopLayout.titleRow
    Box(modifier.fillMaxSize().under(room)) {
        AnimatedContent(
            targetState = page,
            modifier = Modifier.fillMaxSize().glassSource(glass),
            transitionSpec = { fadeIn(tween(Motion.MEDIUM_MS)) togetherWith fadeOut(tween(Motion.SHORT_MS)) },
            label = "chats",
        ) { shown ->
            when (shown) {
                ChatsPage.Loading -> ChatsSkeleton(Modifier.padding(top = headerEnd + ChatsLayout.top))
                ChatsPage.Empty -> Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = headerEnd, bottom = listBottomPadding), contentAlignment = Alignment.Center) {
                    EmptyState(title = brandString(R.string.chats_empty_title), action = brandString(R.string.chat_list_browse), onAction = actions::browse, photo = R.drawable.empty_chats)
                    Box(Modifier.align(Alignment.TopCenter).overPagePhoto()) { UnfoldingBanner(banner, Modifier.padding(start = Space.gutter, end = Space.gutter, top = ChatsLayout.noticeTop)) }
                }
                ChatsPage.List -> Refreshable(state.refreshing, actions::refresh, headerEnd) {
                    ChatList(state, actions, list, menu, filter, { filter = it }, today, headerEnd, banner, fieldShown = { risen.value == 0f }, onSearch = { searching = true })
                }
                ChatsPage.Search -> Found(state, actions, query.trim(), found, menu, today, room + TopLayout.searchHeader)
            }
        }
        AnimatedVisibility(!searching, enter = fadeIn(tween(Motion.MEDIUM_MS)), exit = fadeOut(tween(Motion.INSTANT_MS))) {
            ChatsTop(room, top.collapse, glass, state.connection, state.offline, searchGone = page == ChatsPage.List && top.fieldGone, onSearch = { searching = true })
        }
        if (capsule) {
            FoundTop(room, found, glass, shown = { risen.value })
            SearchCapsule(room, risen, rest = { top.fieldY(headerEnd) }, query, { query = it }, closeSearch)
        }
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(start = Space.gutter, end = Space.gutter, bottom = snackbarBottomPadding)) { AppSnackbar(it.visuals.message) }
    }
    RowMenu(menu, catalog, actions)
    state.notice?.let { notice ->
        val words = noticeText(notice)
        LaunchedEffect(notice.id) {
            snackbar.showSnackbar(words)
            actions.noticeShown(notice.id)
        }
    }
}

/** Lays the page out up into the [room] kept free above it: the list and the glass over it start at the window's top. */
private fun Modifier.under(room: Dp): Modifier = layout { measurable, constraints ->
    val up = room.roundToPx()
    val placed = measurable.measure(constraints.copy(minHeight = constraints.minHeight + up, maxHeight = constraints.maxHeight + up))
    layout(placed.width, placed.height - up) { placed.place(0, -up) }
}

/** How far the list ran under the title, and where the search field in it is. */
private class ListTop(private val list: LazyListState, private val density: Density) {
    private val way = with(density) { ChatsLayout.collapse.toPx() }

    val collapse: State<Float> = derivedStateOf {
        if (list.firstVisibleItemIndex > 0) 1f else (list.firstVisibleItemScrollOffset / way).coerceIn(0f, 1f)
    }

    /** The field went by under the bar. */
    val fieldGone: Boolean by derivedStateOf {
        list.firstVisibleItemIndex > 0 || list.firstVisibleItemScrollOffset > way
    }

    /** The field's top, from the page's: where the search rises from. */
    fun fieldY(headerEnd: Dp): Float {
        val item = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == SEARCH_KEY }
        return with(density) { headerEnd.toPx() + ChatsLayout.top.toPx() } + (item?.offset ?: -list.firstVisibleItemScrollOffset)
    }
}

/** The list with the pull that asks for news; its mark comes out from under the title. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Refreshable(refreshing: Boolean, onRefresh: () -> Unit, headerEnd: Dp, content: @Composable () -> Unit) {
    val t = AppTheme.template
    val pull = rememberPullToRefreshState()
    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = onRefresh,
        state = pull,
        modifier = Modifier.fillMaxSize(),
        indicator = {
            PullToRefreshDefaults.Indicator(
                pull,
                refreshing,
                Modifier.align(Alignment.TopCenter).padding(top = headerEnd - ChatsLayout.pullUp),
                containerColor = if (t.dark) t.colors.surface2 else t.colors.surface1,
                color = t.colors.primary,
            )
        },
    ) { content() }
}

@Composable
private fun ChatList(
    state: ConversationsUiState,
    actions: ConversationsActions,
    list: LazyListState,
    menu: RowMenuState,
    filter: ChatFilter,
    onFilter: (ChatFilter) -> Unit,
    today: LocalDate,
    headerEnd: Dp,
    banner: PageBanner?,
    fieldShown: () -> Boolean,
    onSearch: () -> Unit,
) {
    val rows = remember(state, filter) { chatRows(state, "", filter) }
    PagesAsReached(list, rows.size, actions)
    // What the filter keeps may be on a page not read yet.
    if (filter != ChatFilter.All) LaunchedEffect(filter, state.conversations.size) { actions.nearEnd() }
    val clock = rememberChatClock()
    val unread = remember(state) { state.conversations.count { it.unread > 0 } + state.firsts.count { it.unread(state.seenFirsts) > 0 } }
    val myTurn = remember(state) { state.conversations.count { it.id !in state.typing && isMyTurn(it) } }
    LazyColumn(
        state = list,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(top = headerEnd + ChatsLayout.top, bottom = listBottomPadding),
    ) {
        item(key = SEARCH_KEY) { SearchField(onSearch, Modifier.graphicsLayer { alpha = if (fieldShown()) 1f else 0f }) }
        if (state.pushUnavailable) item(key = "push") { PushNotice(actions::dismissPushNotice, Modifier.movingRow(this)) }
        if (banner != null) item(key = "banner") { PageBannerCard(banner, Modifier.movingRow(this).padding(start = Space.gutter, end = Space.gutter, top = ChatsLayout.noticeTop)) }
        if (state.newMatches.isNotEmpty() || state.hiddenLikes != null) {
            item(key = "tray") {
                MatchTray(
                    state.newMatches,
                    state.hiddenLikes,
                    menu.lift,
                    onLikes = actions::openLikes,
                    onOpen = { actions.open(it.id) },
                    onMenu = { match, spot -> menu.open(trayRow(match), spot, round = true) },
                    modifier = Modifier.movingRow(this).padding(top = ChatsLayout.trayTop),
                )
            }
        }
        item(key = "filters") { ChatFilters(filter, unread, myTurn, onFilter, Modifier.movingRow(this).padding(top = ChatsLayout.filtersTop, bottom = ChatsLayout.filtersBottom)) }
        if (rows.isEmpty()) item(key = "none") { NothingHere(filter, Modifier.movingRow(this)) }
        chatLines(rows, state, actions, menu, clock, today)
    }
}

/** The page before it is read: the search, the filters and the rows in their own places, so nothing jumps when they come. */
@Composable
private fun ChatsSkeleton(modifier: Modifier) {
    val loading = brandString(R.string.chat_list_loading)
    Column(
        modifier
            .fillMaxSize()
            .clipToBounds()
            // As many rows as there are: the last one is cut by the screen's edge, not pressed flat against it.
            .wrapContentHeight(Alignment.Top, unbounded = true)
            .clearAndSetSemantics { contentDescription = loading },
    ) {
        Box(Modifier.fillMaxWidth().padding(horizontal = Space.gutter).height(TopLayout.search).skeleton(CircleShape))
        Row(
            Modifier.padding(start = Space.gutter, top = ChatsLayout.filtersTop, bottom = ChatsLayout.filtersBottom).height(Space.minTouch),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(TopLayout.filterGap),
        ) {
            for (width in ChatsLayout.filterShapes) Box(Modifier.size(width, TopLayout.filter).skeleton(CircleShape))
        }
        ChatLinesSkeleton()
    }
}

/** Under the filters when nothing passes them. */
@Composable
private fun NothingHere(filter: ChatFilter, modifier: Modifier) {
    val t = AppTheme.template
    val words = when (filter) {
        // Only new matches so far: the tray over it says whom to write to.
        ChatFilter.All -> R.string.chats_none_written
        ChatFilter.Unread -> R.string.chats_unread_none
        ChatFilter.MyTurn -> R.string.chats_my_turn_none
    }
    Text(
        brandString(words),
        style = t.type.body,
        color = t.colors.text2,
        textAlign = TextAlign.Center,
        modifier = modifier.fillMaxWidth().padding(horizontal = Space.xxl, vertical = ChatsLayout.noneTop),
    )
}

/** What the search keeps: every name that matches [query], and all of them before a letter is typed. */
@Composable
private fun Found(state: ConversationsUiState, actions: ConversationsActions, query: String, list: LazyListState, menu: RowMenuState, today: LocalDate, headerEnd: Dp) {
    val rows = remember(state, query) { chatRows(state, query, ChatFilter.All, newMatches = true) }
    if (rows.isEmpty() && query.isNotEmpty()) {
        // The name may be on a page not read yet: read on (each page asks for the next) until it shows or none is left.
        LaunchedEffect(query, state.conversations.size) { actions.nearEnd() }
        Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = headerEnd, bottom = listBottomPadding), contentAlignment = Alignment.Center) {
            EmptyState(title = brandString(R.string.chats_search_none), photo = R.drawable.empty_views)
        }
        return
    }
    PagesAsReached(list, rows.size, actions)
    val clock = rememberChatClock()
    LazyColumn(state = list, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(top = headerEnd + ChatsLayout.top, bottom = listBottomPadding)) {
        chatLines(rows, state, actions, menu, clock, today)
    }
}

/** The glass behind the search in the header, once its results run under it. */
@Composable
private fun FoundTop(room: Dp, list: LazyListState, glass: GlassBackdrop, shown: () -> Float) {
    val under by remember(list) { derivedStateOf { list.canScrollBackward } }
    if (!under) return
    GlassBox(
        RectangleShape,
        barGlass(),
        Modifier.fillMaxWidth().height(room + TopLayout.searchHeader).graphicsLayer { alpha = shown() }.barEdge(),
        backdrop = glass,
        allowed = LocalBlur.current,
    ) {}
}

/** Asks for the next page while the list nears its end. */
@Composable
private fun PagesAsReached(list: LazyListState, rows: Int, actions: ConversationsActions) {
    LaunchedEffect(list, rows) {
        snapshotFlow { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0 }
            .collect { last -> if (last >= list.layoutInfo.totalItemsCount - PAGE_AHEAD) actions.nearEnd() }
    }
}

private fun LazyListScope.chatLines(
    rows: List<ChatRow>,
    state: ConversationsUiState,
    actions: ConversationsActions,
    menu: RowMenuState,
    clock: ChatClockText,
    today: LocalDate,
) = items(rows, key = { it.key }, contentType = { "line" }) { row ->
    val spot = remember(row.key) { LiftSpot() }
    val place = Modifier.movingRow(this).liftable(menu.lift, row.key, spot)
    when (row) {
        is ChatRow.Talk -> ConversationLine(
            row.conversation,
            state.me,
            state.own,
            typing = row.conversation.id in state.typing,
            draft = state.drafts[row.conversation.id],
            clock = clock,
            today = today,
            onClick = { actions.open(row.conversation.id) },
            onMenu = { menu.open(row, spot) },
            modifier = place,
        )
        is ChatRow.First -> FirstTalkLine(
            row.talk,
            row.talk.unread(state.seenFirsts),
            clock,
            today,
            onClick = { actions.openFirst(row.talk.peer.id) },
            onMenu = { menu.open(row, spot) },
            modifier = place,
        )
    }
}

/** No push on this phone: said once, in a quiet card that can be closed. */
@Composable
private fun PushNotice(onDismiss: () -> Unit, modifier: Modifier) {
    val t = AppTheme.template
    Row(
        modifier
            .fillMaxWidth()
            .padding(start = Space.gutter, end = Space.gutter, top = ChatsLayout.noticeTop)
            .templateCard(RoundedCornerShape(t.radii.card))
            .padding(start = ChatsLayout.noticeSide, top = ChatsLayout.noticePad, bottom = ChatsLayout.noticePad),
        verticalAlignment = Alignment.Top,
    ) {
        Column(Modifier.weight(1f).padding(vertical = ChatsLayout.noticeTextTop), verticalArrangement = Arrangement.spacedBy(ChatsLayout.noticeLineGap)) {
            Text(brandString(R.string.chat_push_missing_title), style = t.type.bodyStrong, color = t.colors.text)
            Text(brandString(R.string.chat_push_missing_body), style = t.type.bodySm, color = t.colors.text2)
        }
        AppIconButton(AppIcons.Close, brandString(R.string.action_close), onDismiss, iconSize = ChatsLayout.closeIcon, tint = t.colors.text3)
    }
}

/** One row of the list. */
internal sealed interface ChatRow {
    val key: String
    val at: Instant

    data class Talk(val conversation: Conversation) : ChatRow {
        override val key get() = conversation.id
        override val at: Instant get() = conversation.lastMessage?.at ?: conversation.createdAt
    }

    /** The first messages with someone not matched yet, whichever way. */
    data class First(val talk: FirstTalk) : ChatRow {
        override val key get() = "first:${talk.peer.id}"
        override val at: Instant get() = talk.last.at
    }
}

/**
 * The rows of the list, newest first: by name for a [query], or only what
 * [filter] keeps. The new matches wait in their tray; the search looks
 * among them too ([newMatches]).
 */
internal fun chatRows(state: ConversationsUiState, query: String, filter: ChatFilter, newMatches: Boolean = false): List<ChatRow> = buildList {
    for (c in if (newMatches) state.newMatches + state.conversations else state.conversations) {
        val kept = when (filter) {
            ChatFilter.All -> true
            ChatFilter.Unread -> c.unread > 0
            ChatFilter.MyTurn -> c.id !in state.typing && isMyTurn(c)
        }
        if (kept) add(ChatRow.Talk(c))
    }
    for (f in state.firsts) if (filter == ChatFilter.All || filter == ChatFilter.Unread && f.unread(state.seenFirsts) > 0) add(ChatRow.First(f))
}.filter { row ->
    nameMatches(if (row is ChatRow.First) row.talk.peer.name else (row as ChatRow.Talk).conversation.peer.name, query)
}.sortedByDescending { it.at }

/**
 * Whether the search for [query] keeps someone called [name]: in any case and
 * without marks, Turkish's dotted and dotless i read as one («İrem» for
 * "irem", «Işıl» for "ışıl"), an Arabic keyboard's letters as Persian ones
 * («علي» for «علی»), with a half space or without.
 */
internal fun nameMatches(name: String, query: String): Boolean =
    query.isBlank() || searchFold(name, joiner = "").contains(searchFold(query, joiner = ""))

private const val SEARCH_KEY = "search"
private const val PAGE_AHEAD = 3

/** The Chats tab's layout under its top ([TopLayout]). */
private object ChatsLayout {
    /** Between the title's row and the search field. */
    val top = 4.dp

    /** How far the list runs before the title is in its bar. */
    val collapse = 52.dp
    val pullUp = 44.dp
    val trayTop = 20.dp
    val filtersTop = 16.dp
    val filtersBottom = 6.dp

    /** The filters' widths while the page waits. */
    val filterShapes = listOf(52.dp, 96.dp)
    val noneTop = 40.dp
    val noticeTop = 14.dp
    val noticeSide = 16.dp
    val noticePad = 4.dp
    val noticeTextTop = 10.dp
    val noticeLineGap = 2.dp
    val closeIcon = 20.dp
}
