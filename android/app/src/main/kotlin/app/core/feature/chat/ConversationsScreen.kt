package app.core.feature.chat

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.cache.ChatMapping
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.model.Conversation
import app.core.model.Id
import app.core.model.MessageKind
import app.core.model.OwnProfile
import app.core.model.PublicUid
import app.core.realtime.RealtimeHealth
import app.core.sync.FirstTalk
import app.core.ui.components.AvatarFocus
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppTextField
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.ConversationRow
import app.core.ui.components.EmptyState
import app.core.ui.components.LocalProfileButton
import app.core.ui.components.RowTicks
import app.core.ui.components.badgeCount
import app.core.ui.components.listBottomPadding
import app.core.ui.components.skeleton
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import java.text.Normalizer
import java.time.Instant
import java.time.LocalDate
import java.util.Locale

/** What the chat list can be asked to do. */
interface ConversationsActions {
    fun open(conversationId: Id)
    /** The thread of first messages with someone not matched yet. */
    fun openFirst(peer: PublicUid)
    fun browse()
    fun refresh()
    fun nearEnd()
    fun dismissPushNotice()
}

/** The Chats tab. */
@Composable
fun ConversationsRoute(onOpen: (Id) -> Unit, onOpenFirst: (PublicUid) -> Unit, onBrowse: () -> Unit, modifier: Modifier = Modifier) {
    val graph = LocalAppGraph.current
    val vm: ConversationsViewModel = viewModel { ConversationsViewModel(graph.chat.sync, graph.push.availability, ownProfile = { graph.api.cachedMe()?.profile }) }
    val state by vm.state.collectAsStateWithLifecycle()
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
        }
    }
    ConversationsScreen(state, actions, modifier)
}

/**
 * The Chats tab, laid out as people know a messenger: the title, the search
 * field, the filters (all, unread), then one list, newest first: the
 * conversations, the new matches, and the first messages written to or by
 * people not matched yet. Search narrows it to the names that match what is
 * typed; «خوانده‌نشده» to the rows with something unread.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConversationsScreen(
    state: ConversationsUiState,
    actions: ConversationsActions,
    modifier: Modifier = Modifier,
    now: Instant = rememberMinuteNow(),
    today: LocalDate = rememberToday(now),
) {
    var searching by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    var unreadOnly by rememberSaveable { mutableStateOf(false) }
    // Back closes the search first (this handler comes after the tabs' own, so it is asked first).
    BackHandler(enabled = searching) {
        searching = false
        query = ""
    }
    Column(modifier.fillMaxSize()) {
        ListHeader(
            searching = searching,
            query = query,
            onQuery = { query = it },
            onSearch = { searching = true },
            onCloseSearch = {
                searching = false
                query = ""
            },
            searchable = !state.loading && !state.empty,
        )
        if (!searching && !state.loading && !state.empty) {
            ListFilters(unreadOnly, state.conversations.count { it.unread > 0 } + state.firsts.count { it.unread(state.seenFirsts) > 0 }) { unreadOnly = it }
        }
        ConnectionLine(state.connection, state.offline)
        AnimatedVisibility(state.pushUnavailable) { PushNotice(actions::dismissPushNotice) }
        when {
            state.loading -> SkeletonList()
            state.empty -> Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = listBottomPadding), contentAlignment = Alignment.Center) {
                EmptyState(title = brandString(R.string.chats_empty_title), action = brandString(R.string.chat_list_browse), onAction = actions::browse, photo = R.drawable.empty_chats)
            }
            else -> PullToRefreshBox(isRefreshing = state.refreshing, onRefresh = actions::refresh, modifier = Modifier.fillMaxSize()) {
                val search = query.takeIf { searching }?.trim().orEmpty()
                val rows = remember(state, search, unreadOnly, searching) { chatRows(state, search, unreadOnly && !searching) }
                if (rows.isNotEmpty() || search.isBlank()) {
                    ConversationList(rows, state, actions, today, unreadOnly = unreadOnly && !searching)
                } else {
                    // The name may be on a page not read yet: read on (each page asks for the next) until it shows or none is left.
                    LaunchedEffect(search, state.conversations.size) { actions.nearEnd() }
                    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = listBottomPadding), contentAlignment = Alignment.Center) {
                        EmptyState(title = brandString(R.string.chats_search_none), photo = R.drawable.empty_views)
                    }
                }
            }
        }
    }
}

/**
 * The title (`--type-h1`) with the search field under it; while searching,
 * the real field and a close button in the title's place.
 */
@Composable
private fun ListHeader(
    searching: Boolean,
    query: String,
    onQuery: (String) -> Unit,
    onSearch: () -> Unit,
    onCloseSearch: () -> Unit,
    searchable: Boolean,
) {
    val t = AppTheme.template
    Row(
        Modifier
            .fillMaxWidth()
            .padding(start = if (LocalProfileButton.current != null && !searching) ChatsLayout.profileStart else Space.gutter, end = ChatsLayout.headerEnd, top = ChatsLayout.headerTop)
            .heightIn(min = ChatsLayout.headerHeight),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (searching) {
            val focus = remember { FocusRequester() }
            AppTextField(
                value = query,
                onValueChange = onQuery,
                placeholder = brandString(R.string.chats_search),
                clearable = false,
                modifier = Modifier.weight(1f).focusRequester(focus),
            )
            LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
            AppIconButton(AppIcons.Close, brandString(R.string.action_close), onCloseSearch)
        } else {
            LocalProfileButton.current?.let { profile ->
                profile()
                Spacer(Modifier.width(ChatsLayout.profileGap))
            }
            Text(
                brandString(R.string.tab_chats),
                style = t.type.h1,
                color = t.colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
        }
    }
    if (!searching && searchable) SearchField(onSearch)
}

/** The search as a field under the title: a tap puts the real one in the title's place. */
@Composable
private fun SearchField(onClick: () -> Unit) {
    val t = AppTheme.template
    val label = brandString(R.string.chats_search)
    Row(
        Modifier
            .fillMaxWidth()
            .padding(start = Space.gutter, end = Space.gutter, top = ChatsLayout.searchTop)
            .clip(CircleShape)
            .background(t.colors.surface2)
            .clickable(onClick = onClick)
            .heightIn(min = ChatsLayout.searchHeight)
            .padding(horizontal = ChatsLayout.cardPad)
            .clearAndSetSemantics {
                contentDescription = label
                role = Role.Button
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(ChatsLayout.searchGap),
    ) {
        Icon(AppIcons.Search, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(ChatsLayout.searchIcon))
        Text(label, style = t.type.body, color = t.colors.text3, maxLines = 1)
    }
}

/** «همه» and «خوانده‌نشده» (with how many conversations have something unread). */
@Composable
private fun ListFilters(unreadOnly: Boolean, unread: Int, onChange: (Boolean) -> Unit) {
    val number = rememberNumbers()
    Row(
        Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, top = ChatsLayout.filtersTop).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(ChatsLayout.filterGap),
    ) {
        ChoiceChip(brandString(R.string.likes_filter_all), selected = !unreadOnly, onClick = { onChange(false) }, kind = ChoiceKind.Tab)
        ChoiceChip(
            brandString(R.string.chats_filter_unread),
            selected = unreadOnly,
            onClick = { onChange(true) },
            count = if (unread > 0) badgeCount(unread, MAX_BADGE, number) else null,
            kind = ChoiceKind.Tab,
        )
    }
}

/** "Connecting…" or "Offline": a quiet line, only when it matters. Content stays usable under it. */
@Composable
fun ConnectionLine(health: RealtimeHealth, offline: Boolean, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val text = when {
        offline -> brandString(R.string.chat_status_offline)
        health == RealtimeHealth.DEGRADED -> brandString(R.string.chat_status_reconnecting)
        health == RealtimeHealth.CONNECTING -> brandString(R.string.chat_status_connecting)
        else -> null
    }
    AnimatedVisibility(text != null, modifier = modifier) {
        Text(
            text.orEmpty(),
            style = t.type.caption,
            color = t.colors.text2,
            textAlign = TextAlign.Center,
            modifier = Modifier
                .fillMaxWidth()
                .background(t.colors.surface2)
                .padding(horizontal = Space.gutter, vertical = ChatsLayout.connectionPad)
                .semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
}

/** No push on this phone: said once, in a quiet card that can be closed. */
@Composable
private fun PushNotice(onDismiss: () -> Unit) {
    val t = AppTheme.template
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = Space.gutter, vertical = ChatsLayout.noticeGap)
            .templateCard(RoundedCornerShape(t.radii.card))
            .padding(start = ChatsLayout.cardPad, top = ChatsLayout.noticePad, bottom = ChatsLayout.noticePad),
        verticalAlignment = Alignment.Top,
    ) {
        Column(Modifier.weight(1f).padding(top = ChatsLayout.noticeTextTop), verticalArrangement = Arrangement.spacedBy(ChatsLayout.noticeLineGap)) {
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

/** Everything the list shows, newest first: by name for a [query], or only what waits to be read. */
internal fun chatRows(state: ConversationsUiState, query: String, unreadOnly: Boolean): List<ChatRow> = buildList {
    for (c in state.newMatches + state.conversations) if (!unreadOnly || c.unread > 0) add(ChatRow.Talk(c))
    for (f in state.firsts) if (!unreadOnly || f.unread(state.seenFirsts) > 0) add(ChatRow.First(f))
}.filter { row ->
    nameMatches(if (row is ChatRow.First) row.talk.peer.name else (row as ChatRow.Talk).conversation.peer.name, query)
}.sortedByDescending { it.at }

/**
 * Whether [conversation] is one the search for [query] keeps: its name, in
 * any case and without marks, Turkish's dotted and dotless i read as one
 * («İrem» for "irem", «Işıl» for "ışıl").
 */
internal fun matchesSearch(conversation: Conversation, query: String): Boolean =
    nameMatches(conversation.peer.name, query)

private fun nameMatches(name: String, query: String): Boolean = query.isBlank() || searchFold(name).contains(searchFold(query))

private val MARKS = Regex("\\p{M}+")

/** [text] as the search compares it: lower case, decomposed with its marks dropped, «ı» as "i". */
internal fun searchFold(text: String): String =
    Normalizer.normalize(text.lowercase(Locale.ROOT), Normalizer.Form.NFD).replace(MARKS, "").replace('ı', 'i')

@Composable
private fun ConversationList(rows: List<ChatRow>, state: ConversationsUiState, actions: ConversationsActions, today: LocalDate, unreadOnly: Boolean) {
    val list = rememberLazyListState()
    LaunchedEffect(list, rows.size) {
        snapshotFlow { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0 }
            .collect { last -> if (last >= list.layoutInfo.totalItemsCount - 3) actions.nearEnd() }
    }
    val clock = rememberChatClock()
    // The unread may be on a page not read yet.
    if (unreadOnly) LaunchedEffect(state.conversations.size) { actions.nearEnd() }
    LazyColumn(state = list, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(top = ChatsLayout.listTop, bottom = listBottomPadding)) {
        if (unreadOnly && rows.isEmpty()) {
            item(key = "unread-none") {
                Text(
                    brandString(R.string.chats_unread_none),
                    style = AppTheme.template.type.body,
                    color = AppTheme.template.colors.text2,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = Space.gutter, vertical = ChatsLayout.noneTop),
                )
            }
        }
        itemsIndexed(rows, key = { _, row -> row.key }) { index, row ->
            when (row) {
                is ChatRow.Talk -> ConversationItem(row.conversation, state.me, state.own, typing = row.conversation.id in state.typing, clock = clock, today = today, divider = index > 0) {
                    actions.open(row.conversation.id)
                }
                is ChatRow.First -> FirstMessageItem(row.talk, row.talk.unread(state.seenFirsts), clock, today, divider = index > 0) { actions.openFirst(row.talk.peer.id) }
            }
        }
    }
}

/** First messages as a chat like any other: theirs count as unread until looked at, the account's own has one check. */
@Composable
private fun FirstMessageItem(talk: FirstTalk, unread: Int, clock: ChatClockText, today: LocalDate, divider: Boolean, onClick: () -> Unit) {
    val number = rememberNumbers()
    val peer = talk.peer
    val mine = talk.lastIsMine
    val text = isolate(talk.last.body.lineSequence().firstOrNull().orEmpty())
    val time = chatTime(clock, talk.last.at, today)
    val description = buildList {
        add(peer.name)
        if (peer.verified) add(brandString(R.string.deck_verified))
        if (peer.online) add(brandString(R.string.chat_online))
        if (unread > 0) add(brandString(R.string.chat_unread_count, number(unread)))
        add(if (mine) brandString(R.string.chat_preview_you, text) else text)
        add(time)
    }.joinToString(brandString(R.string.chat_list_separator))
    ConversationRow(
        name = peer.name,
        preview = text,
        time = time,
        onClick = onClick,
        inset = Space.gutter,
        ticks = if (mine) RowTicks.Sent else null,
        verified = peer.verified,
        online = peer.online,
        unread = unread,
        unreadText = badgeCount(unread, MAX_BADGE, number),
        divider = divider,
        description = description,
        photo = peer.photo?.let { photo -> { PhotoImage(photo, null, Modifier.fillMaxSize(), alignment = AvatarFocus) } },
    )
}

@Composable
private fun ConversationItem(
    conversation: Conversation,
    me: String?,
    own: OwnProfile?,
    typing: Boolean,
    clock: ChatClockText,
    today: LocalDate,
    divider: Boolean,
    onClick: () -> Unit,
) {
    val number = rememberNumbers()
    val unread = conversation.unread
    val liked = likedKindOf(conversation.lastMessage, me, own)
    val preview = if (typing) brandString(R.string.chat_typing) else previewText(conversation.lastMessage, me, liked = liked, named = false) ?: brandString(R.string.chats_new_match)
    // What TalkBack reads: a call's length in words ("12 minutes, 34 seconds"), not the short units shown.
    val spokenPreview = if (typing) preview else previewText(conversation.lastMessage, me, spoken = true, liked = liked) ?: preview
    val time = chatTime(clock, conversation.lastMessage?.at ?: conversation.createdAt, today)
    val separator = brandString(R.string.chat_list_separator)
    val turn = if (!typing && isMyTurn(conversation)) brandString(R.string.chat_your_turn) else null
    val description = buildList {
        add(conversation.peer.name)
        if (conversation.peer.verified) add(brandString(R.string.deck_verified))
        if (conversation.peer.online) add(brandString(R.string.chat_online))
        if (unread > 0) add(brandString(R.string.chat_unread_count, number(unread)))
        if (spokenPreview.isNotEmpty()) add(spokenPreview)
        if (time.isNotEmpty()) add(time)
        if (conversation.muted) add(brandString(R.string.chat_muted))
        turn?.let(::add)
    }.joinToString(separator)
    ConversationRow(
        name = conversation.peer.name,
        preview = preview,
        time = time,
        onClick = onClick,
        inset = Space.gutter,
        ticks = ticksOf(conversation, me),
        verified = conversation.peer.verified,
        online = conversation.peer.online,
        typing = typing,
        unread = unread,
        unreadText = badgeCount(unread, MAX_BADGE, number),
        muted = conversation.muted,
        divider = divider,
        description = description,
        photo = conversation.peer.photo?.let { photo -> { PhotoImage(photo, null, Modifier.fillMaxSize(), alignment = AvatarFocus) } },
    )
}

/** The checks before the account's own last message; none for theirs, a call's line, a like's note or an unsent one. */
internal fun ticksOf(conversation: Conversation, me: String?): RowTicks? {
    val last = conversation.lastMessage?.takeIf { it.senderId == me } ?: return null
    if (last.kind == MessageKind.Call || last.kind == MessageKind.Unsend || last.kind == MessageKind.LikeNote) return null
    val id = ChatMapping.idOf(last.id) ?: return null
    return when {
        id <= (ChatMapping.idOf(conversation.peerReadId) ?: 0) -> RowTicks.Read
        id <= (ChatMapping.idOf(conversation.peerDeliveredId) ?: 0) -> RowTicks.Delivered
        else -> RowTicks.Sent
    }
}

@Composable
private fun SkeletonList() {
    val loading = brandString(R.string.chat_list_loading)
    Column(Modifier.fillMaxSize().padding(top = ChatsLayout.skeletonTop).clearAndSetSemantics { contentDescription = loading }) {
        repeat(SKELETON_ROWS) {
            Row(Modifier.fillMaxWidth().height(ChatsLayout.skeletonRow).padding(horizontal = Space.gutter), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(ChatsLayout.skeletonAvatar).skeleton(CircleShape))
                Spacer(Modifier.width(ChatsLayout.rowTextGap))
                Column(verticalArrangement = Arrangement.spacedBy(ChatsLayout.skeletonBarGap)) {
                    Box(Modifier.height(ChatsLayout.skeletonBar).width(ChatsLayout.skeletonName).skeleton())
                    Box(Modifier.height(ChatsLayout.skeletonBar).width(ChatsLayout.skeletonLine).skeleton())
                }
            }
        }
    }
}

private const val SKELETON_ROWS = 6
private const val MAX_BADGE = 99

/** The Chats tab's layout, from the design's 412 × 892 board (status bar 32 dp). */
private object ChatsLayout {
    /** The title row (`.thead`): 12 dp under the status bar, 52 dp tall; the search button 2 dp from the end. */
    val headerTop = 12.dp
    val headerHeight = 52.dp
    val headerEnd = 2.dp
    val profileGap = 4.dp
    /** The profile button's 48 dp target, its photo on the gutter. */
    val profileStart = 14.dp
    val connectionPad = 6.dp

    val skeletonTop = 14.dp
    val searchTop = 8.dp
    val searchHeight = 44.dp
    val searchGap = 10.dp
    val searchIcon = 20.dp
    val filtersTop = 8.dp
    val filterGap = 8.dp
    val listTop = 8.dp
    val noneTop = 48.dp
    val cardPad = 16.dp
    val rowTextGap = 12.dp
    val noticeGap = 8.dp
    val noticePad = 4.dp
    val noticeTextTop = 10.dp
    val noticeLineGap = 2.dp
    val closeIcon = 20.dp
    val skeletonRow = 64.dp
    val skeletonAvatar = 48.dp
    val skeletonBar = 12.dp
    val skeletonBarGap = 8.dp
    val skeletonName = 120.dp
    val skeletonLine = 200.dp
}
