package app.core.feature.main

import androidx.activity.compose.BackHandler
import androidx.activity.compose.ReportDrawn
import androidx.annotation.StringRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.crash.CrashTab
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.ConversationsRoute
import app.core.feature.chat.KnownCards
import app.core.feature.deck.DeckRoute
import app.core.feature.deck.DiscoverHeader
import app.core.feature.explore.ExploreRoute
import app.core.feature.home.HomeRoute
import app.core.feature.likes.LikesRoute
import app.core.feature.likes.LikesTotal
import app.core.feature.match.LocalMatchMessages
import app.core.feature.match.MatchMessages
import app.core.feature.settings.SettingsLinks
import app.core.feature.settings.SettingsRoute
import app.core.i18n.brandString
import app.core.model.Id
import app.core.model.ProfileCard
import app.core.model.WireEnum
import app.core.sync.firstTalks
import app.core.ui.components.AppTabBar
import app.core.ui.components.LocalBottomBarRoom
import app.core.ui.components.LocalOverTabs
import app.core.ui.components.LocalTabAgain
import app.core.ui.components.LocalTabBarSpace
import app.core.ui.components.OverTabs
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.TabBadge
import app.core.ui.components.TabItem
import app.core.ui.components.glassSource
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.components.tabTopInsets
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.BarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.SystemBarsOverride
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch

/**
 * The five main tabs, in the app's own order of the bar, start to end in the
 * reading direction. The panel may order them another way, take the likes
 * out of the bar and choose the tab the app opens with
 * ([AppControls.TabsOrder], [AppControls.TabsFirst]).
 */
enum class MainTab(override val wire: String, @StringRes val label: Int, val icon: ImageVector, val selectedIcon: ImageVector) : WireEnum {
    HOME("home", R.string.tab_home, AppIcons.Home, AppIcons.HomeSolid),
    DISCOVER("discover", R.string.tab_discover, AppIcons.Discover, AppIcons.DiscoverSolid),
    LIKES("likes", R.string.tab_likes, AppIcons.HeartLine, AppIcons.Heart),
    CHATS("chats", R.string.tab_chats, AppIcons.Chat, AppIcons.ChatSolid),
    SETTINGS("settings", R.string.settings_title, AppIcons.Settings, AppIcons.SettingsSolid),
}

/**
 * The signed-in app: the tab in front and the template's tab bar
 * ([AppTabBar]). Back from any tab but the one the app opens with goes to
 * that one first (from Explore to the deck before that), then leaves the
 * app, as people expect of a bottom bar.
 *
 * The bar floats over the tab, and every tab runs under it to the bottom of
 * the window: over the deck its glass bends the photo, over the others the
 * page itself. Lists keep [app.core.ui.components.listBottomPadding] free and
 * the deck reads [LocalTabBarSpace]. Every tab but the deck starts under the
 * status bar; the deck places its own header.
 *
 * Home is one's own profile, its news and the store (feature/home); Discover
 * the deck, or Explore's lists by the switch in its header; Likes the likes
 * list, Chats the conversations, Settings the settings (feature/deck,
 * feature/likes, feature/chat, feature/settings), whose screens open through
 * [settings]. A thread opens over the
 * tabs ([onOpenChat]; [onOpenFirst] with someone not matched yet); a match's
 * first message goes out through [LocalMatchMessages] and then opens its
 * thread. A notification that names a tab selects it ([tabRequests]); one
 * named before the tabs are on screen is the first they show ([firstTab]).
 */
@OptIn(ExperimentalCoroutinesApi::class)
@Composable
fun MainRoute(
    onOpenChat: (Id) -> Unit = {},
    onOpenFirst: (Id) -> Unit = {},
    tabRequests: Flow<MainTab> = emptyFlow(),
    firstTab: () -> MainTab? = { null },
    onOpenEdit: () -> Unit = {},
    onOpenInvite: () -> Unit = {},
    onOpenPoem: () -> Unit = {},
    onOpenSocial: () -> Unit = {},
    onDeleteAccount: () -> Unit = {},
    onOpenStanding: () -> Unit = {},
    settings: SettingsLinks = SettingsLinks(onDelete = onDeleteAccount),
) {
    val bar = rememberControl(AppControls.TabsOrder)
    // The tab the app opens with, and the last one Back comes to.
    val start = rememberControl(AppControls.TabsFirst).takeIf { it in bar } ?: bar.first()
    var chosen by rememberSaveable { mutableStateOf(firstTab()) }
    val tab = chosen ?: start
    // Likes opened from Home's «views» tile starts on who viewed the profile.
    var viewsFirst by rememberSaveable { mutableStateOf(false) }
    var exploring by rememberSaveable { mutableStateOf(false) }
    // The deck itself is in front: neither another tab nor Explore's lists.
    val deck = tab == MainTab.DISCOVER && !exploring
    CrashTab(
        when {
            deck -> "Deck"
            tab == MainTab.DISCOVER -> "Explore"
            else -> tab.wire.replaceFirstChar(Char::uppercaseChar)
        },
    )
    val toDeck = {
        chosen = MainTab.DISCOVER
        exploring = false
    }
    // Opened from Home's own tiles: Back leads straight back to it.
    var fromHome by rememberSaveable { mutableStateOf(false) }
    // The Likes tab starts over (its own list, not the views) when it is come to again.
    var likesAsked by rememberSaveable { mutableIntStateOf(0) }
    // The tab in front was chosen again: its page goes back to its top.
    val again = remember { MutableSharedFlow<Unit>(extraBufferCapacity = 1) }
    // Home and Settings keep where they were scrolled to while another tab is in front.
    val kept = rememberSaveableStateHolder()
    BackHandler(enabled = tab != start || (tab == MainTab.DISCOVER && exploring)) {
        if (tab == MainTab.DISCOVER && exploring && !fromHome) {
            exploring = false
        } else {
            exploring = false
            chosen = if (fromHome) MainTab.HOME else start
        }
        fromHome = false
        viewsFirst = false
    }
    val inFront by rememberUpdatedState(tab)
    LaunchedEffect(tabRequests) {
        tabRequests.collect {
            viewsFirst = false
            fromHome = false
            likesAsked += 1
            // What was open over the tab it leaves is closed with it.
            if (it != inFront) kept.removeState(inFront)
            if (it == MainTab.DISCOVER) toDeck() else chosen = it
        }
    }
    val chat: (Id?) -> Unit = { id -> if (id != null) onOpenChat(id) else chosen = MainTab.CHATS }
    // An updated text to accept: a card over everything, the account's deletion still within reach.
    TermsUpdateGate(onDeleteAccount)
    HomeFollowsPhone()
    WarningNotice(onOpenStanding)

    val t = AppTheme.template
    val graph = LocalAppGraph.current
    val density = LocalDensity.current
    var barHeight by remember { mutableStateOf(0.dp) }
    var deckPhoto by remember { mutableStateOf(false) }
    val backdrop = rememberGlassBackdrop()
    // What the bar's glass bends on the other tabs: the page itself. The tab in front always runs to the bottom of
    // the window, under the bar: the deck's card must have its size from the first frame it is drawn in.
    val pages = rememberGlassBackdrop()
    if (!t.dark) SystemBarsOverride(BarIcons(lightStatus = false, lightNavigation = false, ownNavigationGround = true))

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
    // while a thread was open counts too). Home reads that page, so an app start knows it.
    val likes by graph.likesFeed.total.collectAsStateWithLifecycle()
    val support by graph.support.unread.collectAsStateWithLifecycle()
    val number = rememberNumbers()
    val tabs = bar.map { item ->
        val badge = when {
            item == MainTab.CHATS && unread > 0 -> TabBadge.Dot(brandString(R.string.ui_unread, number(unread)))
            item == MainTab.LIKES -> likesBadge(likes, number)
            // An answer from support not seen yet.
            item == MainTab.SETTINGS && support -> TabBadge.Dot(brandString(R.string.support_unread))
            else -> null
        }
        TabItem(brandString(item.label), item.icon, item.selectedIcon, badge)
    }
    val messages = remember(graph) {
        object : MatchMessages {
            override fun send(conversationId: Id, text: String) {
                graph.appScope.launch { graph.chat.sync.send(conversationId, text) }
            }

            override fun met(their: ProfileCard) {
                graph.chat.sync.account.value?.let { me -> KnownCards.shared.keep(me, their) }
            }

            override fun offered(conversationId: Id, words: List<String>) {
                graph.appScope.launch { graph.quietMatches.keep(conversationId, words) }
            }
        }
    }

    // What floats over the tabs from outside (the store's prompts) keeps above the bar.
    val room = LocalBottomBarRoom.current
    LaunchedEffect(room, barHeight) { room.height = barHeight }
    DisposableEffect(room) { onDispose { room.height = 0.dp } }

    val over = remember { OverTabs() }
    // What lies under it is out of reach for a finger; for TalkBack too.
    val covered = if (over.content != null) Modifier.clearAndSetSemantics {} else Modifier
    PagePhotoBox(Modifier.fillMaxSize()) {
        CompositionLocalProvider(
            LocalOverTabs provides over,
            LocalTabBarSpace provides barHeight,
            LocalTabAgain provides again,
            LocalMatchMessages provides messages,
        ) {
            Box(covered.fillMaxSize().then(if (deck) Modifier else Modifier.glassSource(pages)).comingIn(tab)) {
                // A start that lands on another tab (a notification's) counts as drawn there; the deck reports itself.
                if (!deck) ReportDrawn()
                when (tab) {
                    MainTab.HOME -> kept.SaveableStateProvider(MainTab.HOME) {
                        HomeRoute(
                            onOpenChat = chat,
                            onLikes = {
                                viewsFirst = false
                                fromHome = true
                                chosen = MainTab.LIKES
                            },
                            onViews = {
                                viewsFirst = true
                                fromHome = true
                                chosen = MainTab.LIKES
                            },
                            onPeople = {
                                chosen = MainTab.DISCOVER
                                exploring = true
                                fromHome = true
                            },
                            onOpenEdit = onOpenEdit,
                            onOpenInvite = onOpenInvite,
                            onPoem = onOpenPoem,
                            onTotal = graph.likesFeed::listed,
                        )
                    }
                    MainTab.DISCOVER -> if (exploring) {
                        ExploreRoute(
                            onOpenChat = chat,
                            onBrowse = toDeck,
                            top = { DiscoverHeader(exploring = true, onExploring = { exploring = it }) },
                        )
                    } else {
                        DeckRoute(
                            onOpenChat = chat,
                            onOpenProfile = onOpenEdit,
                            backdrop = backdrop,
                            onPhotoBehindBar = { deckPhoto = it },
                            onOpenSocial = onOpenSocial,
                            onOpenExplore = { exploring = true },
                            onOpenInvite = onOpenInvite,
                        )
                    }
                    MainTab.LIKES -> key(likesAsked) {
                        LikesRoute(
                            onOpenChat = chat,
                            onBrowse = toDeck,
                            modifier = Modifier.tabTopInsets(),
                            onTotal = graph.likesFeed::listed,
                            viewsFirst = viewsFirst,
                        )
                    }
                    MainTab.CHATS -> ConversationsRoute(
                        onOpen = onOpenChat,
                        onOpenFirst = onOpenFirst,
                        onBrowse = toDeck,
                        modifier = Modifier.tabTopInsets(),
                    )
                    MainTab.SETTINGS -> kept.SaveableStateProvider(MainTab.SETTINGS) { SettingsRoute(settings) }
                }
            }
        }
        AppTabBar(
            tabs = tabs,
            selected = bar.indexOf(tab),
            onSelect = {
                val next = bar[it]
                if (next == tab) again.tryEmit(Unit)
                // Discover again, from Explore: back to the deck.
                if (next == tab && next == MainTab.DISCOVER) exploring = false
                viewsFirst = false
                fromHome = false
                if (next == MainTab.LIKES && next != tab) likesAsked += 1
                chosen = next
            },
            modifier = covered
                .align(Alignment.BottomCenter)
                .onSizeChanged { barHeight = with(density) { it.height.toDp() } },
            overPhoto = deck && deckPhoto,
            backdrop = if (deck) backdrop else pages,
        )
        over.content?.invoke()
    }
}

/** A tab's page comes in softly when it is chosen, at its full size from the start, so nothing on it jumps. The first one is simply there. */
@Composable
private fun Modifier.comingIn(tab: MainTab): Modifier {
    if (LocalReducedMotion.current) return this
    val started = remember { booleanArrayOf(false) }
    val shown = remember(tab) { Animatable(if (started[0]) COMING_FROM else 1f) }
    LaunchedEffect(shown) {
        started[0] = true
        shown.animateTo(1f, tween(Motion.SHORT_MS, easing = Motion.Standard))
    }
    return graphicsLayer { alpha = shown.value }
}

private const val COMING_FROM = 0.3f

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
