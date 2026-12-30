package app.core.feature.main

import androidx.activity.compose.BackHandler
import androidx.activity.compose.ReportDrawn
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.ConversationsRoute
import app.core.feature.deck.DeckRoute
import app.core.feature.deck.DiscoverHeader
import app.core.feature.explore.ExploreRoute
import app.core.feature.likes.LikesRoute
import app.core.feature.likes.LikesTotal
import app.core.feature.match.LocalMatchMessages
import app.core.feature.match.MatchMessages
import app.core.feature.profile.OwnPhotoImage
import app.core.feature.profile.OwnProfileModel
import app.core.feature.profile.mainPhoto
import app.core.i18n.brandString
import app.core.model.Id
import app.core.sync.firstTalks
import app.core.ui.components.AppTabBar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.LocalOverTabs
import app.core.ui.components.LocalProfileButton
import app.core.ui.components.OverTabs
import app.core.ui.components.ProfileButton
import app.core.ui.components.closerFace
import app.core.ui.components.LocalBottomBarRoom
import app.core.ui.components.LocalTabBarSpace
import app.core.ui.components.glassSource
import app.core.ui.theme.BarIcons
import app.core.ui.theme.SystemBarsOverride
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.tabTopInsets
import app.core.ui.components.TabBadge
import app.core.ui.components.TabItem
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DeckStyle
import app.core.ui.theme.TabBarStyle
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch

/** The three main tabs. The order is the bar's, start to end in the reading direction. */
enum class MainTab(@StringRes val label: Int, val icon: ImageVector, val selectedIcon: ImageVector) {
    DISCOVER(R.string.tab_discover, AppIcons.Discover, AppIcons.DiscoverSolid),
    LIKES(R.string.tab_likes, AppIcons.HeartLine, AppIcons.Heart),
    CHATS(R.string.tab_chats, AppIcons.Chat, AppIcons.ChatSolid),
}

/**
 * The signed-in app: the tab in front and the template's tab bar
 * ([AppTabBar]). Back from any tab but Discover goes to Discover first, then
 * leaves the app, as people expect of a bottom bar.
 *
 * A floating bar (neon) lies over the tab: the deck's photo runs under it
 * (the bar then blurs the photo), lists keep [app.core.ui.components.listBottomPadding]
 * free and the deck reads [LocalTabBarSpace]. A docked bar (white) lies
 * over the tab too: clear over the deck's photo, frosted glass over the
 * other tabs. Every tab but the deck starts under the
 * status bar; the deck places its own header.
 *
 * Discover is the deck, or Explore's lists by the switch in its header; Likes the
 * likes list, Chats the conversations
 * (feature/deck, feature/likes, feature/chat). A thread opens over the
 * tabs ([onOpenChat]; [onOpenFirst] with someone not matched yet); a match's
 * first message goes out through [LocalMatchMessages] and then opens its
 * thread. A notification that names a tab selects it ([tabRequests]).
 * One's own profile opens over the tabs too, from the round photo in each
 * one's header ([onOpenProfile]).
 */
@OptIn(ExperimentalCoroutinesApi::class)
@Composable
fun MainRoute(
    onOpenChat: (Id) -> Unit = {},
    onOpenFirst: (Id) -> Unit = {},
    tabRequests: Flow<MainTab> = emptyFlow(),
    onOpenProfile: () -> Unit = {},
    onOpenSocial: () -> Unit = {},
    onDeleteAccount: () -> Unit = {},
    onOpenStanding: () -> Unit = {},
) {
    var tab by rememberSaveable { mutableStateOf(MainTab.DISCOVER) }
    var exploring by rememberSaveable { mutableStateOf(false) }
    // The deck itself is in front: neither another tab nor Explore's lists.
    val deck = tab == MainTab.DISCOVER && !exploring
    val toDeck = {
        tab = MainTab.DISCOVER
        exploring = false
    }
    BackHandler(enabled = !deck) { if (tab != MainTab.DISCOVER) tab = MainTab.DISCOVER else exploring = false }
    LaunchedEffect(tabRequests) { tabRequests.collect { if (it == MainTab.DISCOVER) toDeck() else tab = it } }
    val chat: (Id?) -> Unit = { id -> if (id != null) onOpenChat(id) else tab = MainTab.CHATS }
    // An updated text to accept: a card over everything, the account's deletion still within reach.
    TermsUpdateGate(onDeleteAccount)
    WarningNotice(onOpenStanding)

    val t = AppTheme.template
    val graph = LocalAppGraph.current
    val floating = t.switches.tabBar == TabBarStyle.Floating
    val density = LocalDensity.current
    var barHeight by remember { mutableStateOf(0.dp) }
    var deckPhoto by remember { mutableStateOf(false) }
    val backdrop = rememberGlassBackdrop()
    // The tab in front runs to the bottom of the window, under the bar. The deck of a full-bleed template always
    // does, whatever it shows at the moment: its card must have its size from the first frame it is drawn in.
    val under = floating || !deck || t.switches.deck == DeckStyle.Bleed
    // What the docked bar's glass blurs on the other tabs: the page itself.
    val pages = rememberGlassBackdrop()
    val page = !floating && !deck
    if (!floating && !t.dark) SystemBarsOverride(BarIcons(lightStatus = false, lightNavigation = false, ownNavigationGround = true))

    // A plain dot on Chats while anything is unread (the count is said, not drawn).
    val unread by remember(graph) {
        graph.chat.sync.account.flatMapLatest { who ->
            if (who == null) flowOf(0)
            else combine(graph.chat.conversations.observeList(who), graph.chat.sync.requests.inbox, graph.chat.sync.seenFirsts) { list, inbox, seen ->
                list.sumOf { it.unread } + firstTalks(inbox.items, emptyList()).sumOf { it.unread(seen) }
            }
        }
    }.collectAsStateWithLifecycle(0)
    // The likes count on Likes: the total of the last likes page, or of a like since (app-wide, so one that came
    // while a thread was open counts too). Nothing is fetched for it (an app start reads nothing from the database).
    val likes by graph.likesFeed.total.collectAsStateWithLifecycle()
    val number = rememberNumbers()
    val tabs = MainTab.entries.map { item ->
        val badge = when {
            item == MainTab.CHATS && unread > 0 -> TabBadge.Dot(brandString(R.string.ui_unread, number(unread)))
            item == MainTab.LIKES -> likesBadge(likes, number)
            else -> null
        }
        TabItem(brandString(item.label), item.icon, item.selectedIcon, badge)
    }
    val messages = remember(graph) {
        MatchMessages { conversationId, text -> graph.appScope.launch { graph.chat.sync.send(conversationId, text) } }
    }

    // What floats over the tabs from outside (the store's prompts) keeps above the bar.
    val room = LocalBottomBarRoom.current
    LaunchedEffect(room, barHeight) { room.height = barHeight }
    DisposableEffect(room) { onDispose { room.height = 0.dp } }

    val own: OwnProfileModel = viewModel(factory = viewModelFactory { initializer { OwnProfileModel(graph.api, graph.api::cachedMe) } })
    val mine by own.state.collectAsStateWithLifecycle()
    // Back from the profile, too: its first photo may be another one now.
    LaunchedEffect(own) { own.refresh() }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { own.refresh() }
    val face = mine.me?.profile?.mainPhoto
    val profileButton: @Composable () -> Unit = {
        ProfileButton(onOpenProfile, face?.let { { OwnPhotoImage(it, Modifier.fillMaxSize().closerFace(), alignment = AvatarFocus) } })
    }

    val over = remember { OverTabs() }
    // What lies under it is out of reach for a finger; for TalkBack too.
    val covered = if (over.content != null) Modifier.clearAndSetSemantics {} else Modifier
    PagePhotoBox(Modifier.fillMaxSize()) {
        CompositionLocalProvider(
            LocalOverTabs provides over,
            LocalTabBarSpace provides if (under) barHeight else 0.dp,
            LocalMatchMessages provides messages,
            LocalProfileButton provides profileButton,
        ) {
            Box(covered.then(if (under) Modifier.fillMaxSize() else Modifier.fillMaxSize().padding(bottom = barHeight)).then(if (page) Modifier.glassSource(pages) else Modifier)) {
                // A start that lands on another tab (a notification's) counts as drawn there; the deck reports itself.
                if (!deck) ReportDrawn()
                when (tab) {
                    MainTab.DISCOVER -> if (exploring) {
                        ExploreRoute(
                            onOpenChat = chat,
                            onBrowse = toDeck,
                            top = { DiscoverHeader(exploring = true, onExploring = { exploring = it }) },
                        )
                    } else {
                        DeckRoute(
                            onOpenChat = chat,
                            onOpenProfile = onOpenProfile,
                            backdrop = backdrop,
                            onPhotoBehindBar = { deckPhoto = it },
                            onOpenSocial = onOpenSocial,
                            onOpenExplore = { exploring = true },
                        )
                    }
                    MainTab.LIKES -> LikesRoute(
                        onOpenChat = chat,
                        onBrowse = toDeck,
                        modifier = Modifier.tabTopInsets(),
                        onTotal = graph.likesFeed::listed,
                    )
                    MainTab.CHATS -> ConversationsRoute(
                        onOpen = onOpenChat,
                        onOpenFirst = onOpenFirst,
                        onBrowse = toDeck,
                        modifier = Modifier.tabTopInsets(),
                    )
                }
            }
        }
        AppTabBar(
            tabs = tabs,
            selected = tab.ordinal,
            onSelect = {
                val next = MainTab.entries[it]
                // Discover again, from Explore: back to the deck.
                if (next == tab && next == MainTab.DISCOVER) exploring = false
                tab = next
            },
            modifier = covered
                .align(Alignment.BottomCenter)
                .onSizeChanged { barHeight = with(density) { it.height.toDp() } },
            overPhoto = deck && deckPhoto,
            backdrop = if (page) pages else backdrop,
        )
        over.content?.invoke()
    }
}

/**
 * The Likes tab's count (`--badge-fill`): «۱۲», «۹۹+» past [LIKES_BADGE_MAX]
 * or when the server's count is capped, and nothing at 0 or while unknown.
 * TalkBack reads how many like the account.
 */
@Composable
fun likesBadge(total: LikesTotal?, number: (Int) -> String): TabBadge.Count? {
    val count = total?.count?.takeIf { it > 0 } ?: return null
    val plus = total.capped || count > LIKES_BADGE_MAX
    val shown = number(minOf(count, LIKES_BADGE_MAX)) + if (plus) "+" else ""
    val description = when {
        plus -> brandString(R.string.likes_count_plus, number(minOf(count, LIKES_BADGE_MAX)))
        count == 1 -> brandString(R.string.likes_count_one)
        else -> brandString(R.string.likes_count, number(count))
    }
    return TabBadge.Count(shown, description)
}

private const val LIKES_BADGE_MAX = 99
