package app.core.ui.nav

import androidx.activity.compose.ReportDrawn
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.scene.Scene
import androidx.navigation3.ui.NavDisplay
import app.core.LocalAppGraph
import app.core.crash.CrashPlace
import app.core.feature.announce.AnnouncementPrompt
import app.core.feature.auth.AuthRoute
import app.core.feature.auth.DeleteAccountRoute
import app.core.feature.auth.MaintenanceScreen
import app.core.feature.auth.RestoreRoute
import app.core.feature.auth.RestrictedRoute
import app.core.feature.auth.ReviewRoute
import app.core.feature.auth.Root
import app.core.feature.auth.deletionUrl
import app.core.feature.chat.ChatRoute
import app.core.feature.chat.FirstChatRoute
import app.core.feature.hide.HiddenRoute
import app.core.feature.hide.rememberHideOffer
import app.core.feature.main.MainRoute
import app.core.feature.main.MainTab
import app.core.feature.onboarding.OnboardingRoute
import app.core.feature.onboarding.OnboardingStep
import app.core.feature.onboarding.SignUpGuest
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallHost
import app.core.feature.paywall.PaywallRequest
import app.core.feature.paywall.StorePrompts
import app.core.feature.poem.PoemRoute
import app.core.feature.profile.EditProfileRoute
import app.core.feature.referral.InviteCodeStep
import app.core.feature.referral.InviteRoute
import app.core.feature.safety.BlockedRoute
import app.core.feature.safety.MyReportsRoute
import app.core.feature.safety.SafetyRoute
import app.core.feature.safety.StandingRoute
import app.core.feature.settings.PhoneChangeRoute
import app.core.feature.settings.SettingsLinks
import app.core.feature.social.SocialRoute
import app.core.feature.social.SocialStart
import app.core.feature.splash.SplashRoute
import app.core.feature.splash.UpdateRequiredScreen
import app.core.feature.splash.updateRequired
import app.core.feature.support.HelpRoute
import app.core.feature.support.SupportRoute
import app.core.feature.support.SupportThreadRoute
import app.core.feature.verify.FaceCheckRoute
import app.core.feature.verify.LocalFaceCheckWay
import app.core.model.Config
import app.core.push.CampaignDestination
import app.core.push.CampaignLink
import app.core.push.OpenTarget
import app.core.ui.components.BottomBarRoom
import app.core.ui.components.LocalBottomBarRoom
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.serialization.Serializable

/**
 * Every place the shell can be, as Navigation 3 keys. `@Serializable` so the
 * back stack survives the process being killed in the background.
 *
 * Only screens that exist have a key: a key for a screen nobody has written
 * navigates to nothing.
 */
@Serializable data object SplashKey : NavKey

@Serializable data object AuthKey : NavKey

@Serializable data object OnboardingKey : NavKey

@Serializable data object MainKey : NavKey

@Serializable data object ReviewKey : NavKey

@Serializable data object RestrictedKey : NavKey

@Serializable data object RestoreKey : NavKey

/** One conversation's thread, over the tabs. */
@Serializable data class ChatKey(val conversationId: String) : NavKey

/** The thread with someone not matched yet, over the tabs: by who they are, or (a notification's) by what they sent. */
@Serializable data class FirstChatKey(val peerId: String? = null, val requestId: String? = null) : NavKey

@Serializable data object InviteKey : NavKey

/** Today's ghazal of Hafez, over the tabs. */
@Serializable data object PoemKey : NavKey

/** The face check, over the tabs or the profile editor. */
@Serializable data object FaceCheckKey : NavKey

/** Social, opened on its first view, or on the plans (a plan's notification). */
@Serializable data class SocialKey(val start: SocialStart = SocialStart.Home) : NavKey

/** The profile editor, over the tabs, or over the review screen when the team asked for changes. */
@Serializable data object EditProfileKey : NavKey

/** Deleting the account: over Settings, the restricted screen or the review screen. */
@Serializable data object DeleteAccountKey : NavKey

/** Adding or changing the account's phone number: over Settings. */
@Serializable data object PhoneNumberKey : NavKey

/** The reports this account filed: over Settings, or opened by a decided report's notification. */
@Serializable data object MyReportsKey : NavKey
@Serializable data object HelpKey : NavKey
/** Settings → Privacy and safety → «وضعیت حساب»: warnings, suspensions and bans, with their appeals. */
@Serializable data object StandingKey : NavKey

@Serializable data object BlockedKey : NavKey

/** Settings → Privacy and safety → «پنهان از آشناها»: the numbers that must not see this person. */
@Serializable data object HiddenKey : NavKey

/** The support requests: over Settings, or over the restricted screen. */
@Serializable data object SupportKey : NavKey

/** One support request's thread: over the requests, or opened by its push. */
@Serializable data class SupportThreadKey(val ticketId: String) : NavKey

/** The safety page (emergency numbers, date check-ins): over Settings, a thread, or opened by a check-in's notification. */
@Serializable data object SafetyKey : NavKey

/** The root key for each place [AuthGate] can put the app. */
private fun Root.key(): NavKey = when (this) {
    Root.Splash -> SplashKey
    Root.SignIn -> AuthKey
    Root.Onboarding -> OnboardingKey
    Root.Review -> ReviewKey
    Root.Restricted -> RestrictedKey
    Root.Restore -> RestoreKey
    Root.Main -> MainKey
}

/**
 * The root of the app: one back stack the app owns. The main tabs keep their
 * own state inside [MainRoute]; when detail screens arrive, each tab gets its
 * own stack.
 *
 * Which root is shown (sign-in, sign-up, review, restricted, restore, the
 * app) is [AuthGate]'s decision; this follows it. A build below the server's
 * minimum for its store (`GET /v1/config`, or a 426 from any request) sees
 * only [UpdateRequiredScreen]; maintenance shows [MaintenanceScreen]. Both
 * keep the way out: the web deletion page.
 */
@Composable
fun AppNavHost(config: Config?) {
    val gate = LocalAppGraph.current.auth
    LaunchedEffect(gate) { gate.start() }
    val root by gate.root.collectAsStateWithLifecycle()
    val upgrade by gate.upgrade.collectAsStateWithLifecycle()
    val maintenance by gate.maintenance.collectAsStateWithLifecycle()

    // The config is asked for this build's store, so its minimum is this store's.
    if (updateRequired(config, upgrade)) {
        ReportDrawn()
        UpdateRequiredScreen(deleteUrl = deletionUrl(config))
        return
    }
    if (config?.maintenance?.enabled == true || maintenance != null) {
        ReportDrawn()
        MaintenanceScreen(maintenance ?: config?.maintenance?.message, deleteUrl = deletionUrl(config))
        return
    }

    val backStack = rememberNavBackStack(SplashKey)
    LaunchedEffect(root) {
        val key = root.key()
        if (root != Root.Splash && backStack.firstOrNull() != key) backStack.replaceAll(key)
    }
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val reducedMotion = LocalReducedMotion.current

    // A notification tap, once the app is in: the thread or the requests
    // over the tabs, or a tab.
    val graph = LocalAppGraph.current
    val links = graph.push.links
    // A tab asked for before the tabs are on screen (the root just moved to them) waits here until they take it.
    val tabs = remember { kotlinx.coroutines.channels.Channel<MainTab>(kotlinx.coroutines.channels.Channel.CONFLATED) }
    val tabRequests = remember(tabs) { tabs.receiveAsFlow() }
    // An invite code kept on the phone is claimed once the account is in (sign-up finished) and invites are open.
    val referralKept by graph.referrals.kept.collectAsStateWithLifecycle()
    val invitesOpen = config?.referral?.enabled == true
    LaunchedEffect(root, referralKept, invitesOpen) { if (root == Root.Main && invitesOpen) graph.referrals.claimPending() }
    LaunchedEffect(root) {
        if (root != Root.Main && root != Root.Restricted && root != Root.Review) return@LaunchedEffect
        fun openCampaignDestination(destination: CampaignDestination) {
            when (destination) {
                CampaignDestination.Discover -> { backStack.backToMain(); tabs.trySend(MainTab.DISCOVER) }
                CampaignDestination.Likes -> { backStack.backToMain(); tabs.trySend(MainTab.LIKES) }
                CampaignDestination.Chats -> { backStack.backToMain(); tabs.trySend(MainTab.CHATS) }
                CampaignDestination.Profile -> { backStack.backToMain(); tabs.trySend(MainTab.HOME) }
                CampaignDestination.EditProfile -> backStack.openOver(EditProfileKey)
                is CampaignDestination.Plans -> {
                    backStack.backToMain()
                    graph.paywall.open(PaywallRequest.Plans(PaywallEntry.GENERAL, plan = destination.plan))
                }
            }
        }
        links.pending.collect { target ->
            target ?: return@collect
            if (root == Root.Restricted || root == Root.Review) {
                // A suspended or banned account, or a profile in review, reaches support only: other places wait for the app.
                if (target is OpenTarget.Support) {
                    backStack.openOverRoot(root.key(), target.ticketId?.let(::SupportThreadKey) ?: SupportKey)
                    links.taken(target)
                }
                // The emergency numbers are never held back.
                if (target is OpenTarget.Safety) {
                    backStack.openOverRoot(root.key(), SafetyKey)
                    links.taken(target)
                }
                return@collect
            }
            when (target) {
                is OpenTarget.Thread -> backStack.openOver(ChatKey(target.conversationId))
                is OpenTarget.FirstMessage -> backStack.openOver(FirstChatKey(requestId = target.requestId))
                OpenTarget.Chats -> { backStack.backToMain(); tabs.trySend(MainTab.CHATS) }
                OpenTarget.Likes -> { backStack.backToMain(); tabs.trySend(MainTab.LIKES) }
                OpenTarget.Profile -> { backStack.backToMain(); tabs.trySend(MainTab.HOME) }
                OpenTarget.FaceCheck ->
                    if (graph.config.config.value?.verification?.enabled == true) {
                        backStack.openOver(FaceCheckKey)
                    } else {
                        // Switched off since: the own profile.
                        backStack.backToMain()
                        tabs.trySend(MainTab.HOME)
                    }

                // content

                // growth
                is OpenTarget.Offer -> {
                    // Reported in the background, once per tap and only with the push's proof; the destination opens at once.
                    graph.campaignOpens.opened(target.campaignId, target.openSig)
                    openCampaignDestination(CampaignLink.of(target.deeplink))
                }
                is OpenTarget.InApp -> openCampaignDestination(CampaignLink.of(target.deeplink))
                OpenTarget.Invite -> backStack.openOver(InviteKey)
                is OpenTarget.Social -> backStack.openOver(SocialKey(if (target.planId == null) SocialStart.Waves else SocialStart.MyPlans))

                // app

                // support
                is OpenTarget.Support -> backStack.openOver(target.ticketId?.let(::SupportThreadKey) ?: SupportKey)
                OpenTarget.Safety -> backStack.openOver(SafetyKey)
                OpenTarget.MyReports -> {
                    // Already open: it reads again instead.
                    graph.reportNews.tryEmit(Unit)
                    backStack.openOver(MyReportsKey)
                }

                else -> backStack.backToMain()
            }
            links.taken(target)
        }
    }

    // The start counts as drawn once it is past the splash, on whatever screen is on top, but the tabs: they report
    // from their own screens (the deck once it has its first card or the pane in its place). A notification's screen
    // opened over the tabs, or a restored stack, is on top without the tabs ever being drawn.
    val top = backStack.lastOrNull()
    if (top != null && top != SplashKey && top != MainKey) ReportDrawn()
    CrashPlace(top)

    // The paywall and the packs sheets open over whatever screen asked for them; the store's prompts ride along.
    val bottomBar = remember { BottomBarRoom() }
    val toFaceCheck = remember(backStack) { { backStack.goTo(FaceCheckKey) } }
    PaywallHost(config) {
        CompositionLocalProvider(LocalBottomBarRoom provides bottomBar, LocalFaceCheckWay provides toFaceCheck) {
            Box(Modifier.fillMaxSize()) {
                NavDisplay(
                    backStack = backStack,
                    onBack = { backStack.removeLastOrNull() },
                    entryDecorators = listOf(
                        rememberSaveableStateHolderNavEntryDecorator(),
                        rememberViewModelStoreNavEntryDecorator(),
                    ),
                    transitionSpec = { throughTheDoor(reducedMotion) ?: forward(rtl, reducedMotion) },
                    popTransitionSpec = { backward(rtl, reducedMotion) },
                    predictivePopTransitionSpec = { backward(rtl, reducedMotion) },
                    entryProvider = entryProvider {
                        entry<SplashKey>(metadata = mapOf(DOOR to true)) { SplashRoute() }
                        entry<AuthKey>(metadata = mapOf(DOOR to true)) { AuthRoute() }
                        entry<OnboardingKey>(metadata = mapOf(DOOR to true)) {
                            val hide = rememberHideOffer()
                            OnboardingRoute(
                                guests = buildList {
                                    hide?.let(::add)
                                    if (invitesOpen) add(SignUpGuest("invite", before = OnboardingStep.Guidelines) { done -> InviteCodeStep(done) })
                                },
                            )
                        }
                        entry<ReviewKey> {
                            ReviewRoute(
                                onEdit = { backStack.push(EditProfileKey) },
                                onDelete = { backStack.push(DeleteAccountKey) },
                                onSupport = { backStack.push(SupportKey) },
                            )
                        }
                        entry<RestrictedKey> {
                            RestrictedRoute(onDelete = { backStack.push(DeleteAccountKey) }, onSupport = { backStack.push(SupportKey) })
                        }
                        entry<RestoreKey> { RestoreRoute() }
                        entry<MainKey> {
                            MainRoute(
                                onOpenChat = { id -> backStack.push(ChatKey(id)) },
                                onOpenFirst = { peer -> backStack.push(FirstChatKey(peerId = peer)) },
                                tabRequests = tabRequests,
                                firstTab = { tabs.tryReceive().getOrNull() },
                                onOpenEdit = { backStack.push(EditProfileKey) },
                                onOpenInvite = { backStack.push(InviteKey) },
                                onOpenPoem = { backStack.push(PoemKey) },
                                onOpenSocial = { backStack.push(SocialKey()) },
                                onDeleteAccount = { backStack.push(DeleteAccountKey) },
                                onOpenStanding = { backStack.push(StandingKey) },
                                settings = SettingsLinks(
                                    onDelete = { backStack.push(DeleteAccountKey) },
                                    onSupport = { backStack.push(SupportKey) },
                                    onSafety = { backStack.push(SafetyKey) },
                                    onPhone = { backStack.push(PhoneNumberKey) },
                                    onReports = { backStack.push(MyReportsKey) },
                                    onHidden = { backStack.push(HiddenKey) },
                                    onBlocked = { backStack.push(BlockedKey) },
                                    onStanding = { backStack.push(StandingKey) },
                                    onQuestions = { backStack.push(HelpKey) },
                                ),
                            )
                        }
                        entry<PoemKey> { PoemRoute(onBack = { backStack.pop(PoemKey) }) }
                        entry<FaceCheckKey> { FaceCheckRoute(onBack = { backStack.pop(FaceCheckKey) }, onPhotos = { backStack.goTo(EditProfileKey) }) }
                        entry<InviteKey> { InviteRoute(onBack = { backStack.pop(InviteKey) }) }
                        entry<SocialKey> { key -> SocialRoute(onBack = { backStack.pop(key) }, onOpenChat = { id -> backStack.push(ChatKey(id)) }, start = key.start, onOpenSafety = { backStack.push(SafetyKey) }) }
                        entry<HelpKey> { HelpRoute(onBack = { backStack.pop(HelpKey) }, onContact = { backStack.push(SupportKey) }) }
                        entry<MyReportsKey> { MyReportsRoute(onBack = { backStack.pop(MyReportsKey) }) }
                        entry<HiddenKey> { HiddenRoute(onBack = { backStack.pop(HiddenKey) }) }
                        entry<BlockedKey> { BlockedRoute(onBack = { backStack.pop(BlockedKey) }) }
                        entry<StandingKey> { StandingRoute(onBack = { backStack.pop(StandingKey) }) }
                        entry<PhoneNumberKey> { PhoneChangeRoute(onBack = { backStack.pop(PhoneNumberKey) }) }
                        entry<EditProfileKey> { EditProfileRoute(onBack = { backStack.pop(EditProfileKey) }) }
                        entry<DeleteAccountKey> { DeleteAccountRoute(onBack = { backStack.pop(DeleteAccountKey) }) }
                        entry<ChatKey> { key -> ChatRoute(key.conversationId, onBack = { backStack.pop(key) }, onOpenSafety = { backStack.push(SafetyKey) }) }
                        entry<FirstChatKey> { key ->
                            FirstChatRoute(
                                peerId = key.peerId,
                                requestId = key.requestId,
                                onBack = { backStack.pop(key) },
                                onOpenChat = { id ->
                                    Snapshot.withMutableSnapshot {
                                        if (backStack.lastOrNull() == key) backStack.removeLastOrNull()
                                        backStack.push(ChatKey(id))
                                    }
                                },
                            )
                        }

                        // content

                        // growth

                        // app

                        // support
                        entry<SupportKey> {
                            SupportRoute(onBack = { backStack.pop(SupportKey) }, onOpenThread = { id -> backStack.push(SupportThreadKey(id)) })
                        }
                        entry<SafetyKey> { SafetyRoute(onBack = { backStack.pop(SafetyKey) }) }
                        entry<SupportThreadKey> { key ->
                            SupportThreadRoute(
                                key.ticketId,
                                onBack = { backStack.pop(key) },
                                // A new request from a closed one's thread takes its place.
                                onOpenThread = { id -> backStack.replaceTop(key, SupportThreadKey(id)) },
                            )
                        }
                    },
                )
                StorePrompts(root, config, Modifier.align(Alignment.BottomCenter))
                AnnouncementPrompt(active = root == Root.Main)
            }
        }
    }
}

/**
 * Opens [key] unless it is already on top: a second tap during the forward
 * transition does not stack the same screen twice.
 */
private fun NavBackStack<NavKey>.push(key: NavKey) {
    if (lastOrNull() != key) add(key)
}

/**
 * Closes the screen [key] names, only while it is the one on top: a second
 * back during the transition never closes the screen under it (or empties
 * the stack).
 */
private fun NavBackStack<NavKey>.pop(key: NavKey) {
    if (size > 1 && lastOrNull() == key) removeLastOrNull()
}

/** Opens [key] over the main tabs, replacing whatever is already open over them. */
private fun NavBackStack<NavKey>.openOver(key: NavKey) {
    if (lastOrNull() == key) return
    Snapshot.withMutableSnapshot {
        removeAll { it.isOverMain() }
        add(key)
    }
}

/** Opens [key] over a root screen of its own (the restricted or the review screen; a notification tap), replacing what is open over it. */
private fun NavBackStack<NavKey>.openOverRoot(root: NavKey, key: NavKey) {
    if (lastOrNull() == key) return
    Snapshot.withMutableSnapshot {
        removeAll { it != root }
        add(key)
    }
}

/** [next] in place of [current], while [current] is the screen on top. */
private fun NavBackStack<NavKey>.replaceTop(current: NavKey, next: NavKey) {
    if (lastOrNull() != current) return
    Snapshot.withMutableSnapshot {
        removeLastOrNull()
        if (lastOrNull() != next) add(next)
    }
}

/** Opens [key]; if it is open already, what lies over it closes instead (the profile editor and the face check lead to each other). */
private fun NavBackStack<NavKey>.goTo(key: NavKey) {
    val at = indexOf(key)
    if (at < 0) return push(key)
    Snapshot.withMutableSnapshot { while (lastIndex > at) removeLastOrNull() }
}

/** Back to the tabs, closing what is open over them. */
private fun NavBackStack<NavKey>.backToMain() {
    Snapshot.withMutableSnapshot { removeAll { it.isOverMain() } }
}

/** The screens that open over the main tabs. */
private fun NavKey.isOverMain(): Boolean =
    this is ChatKey || this is FirstChatKey || this is EditProfileKey || this is DeleteAccountKey ||
        this is PhoneNumberKey || this is MyReportsKey || this is HelpKey || this is BlockedKey || this is StandingKey ||
        this is SupportKey || this is SupportThreadKey || this is InviteKey || this is SocialKey || this is SafetyKey ||
        this is PoemKey || this is FaceCheckKey || this is HiddenKey

/** Makes [key] the only entry, in one snapshot so no frame sees the stack empty. */
private fun NavBackStack<NavKey>.replaceAll(key: NavKey) {
    Snapshot.withMutableSnapshot {
        add(key)
        removeAll { it != key }
    }
}

/**
 * Forward is toward the end of the line: right to left in English, left to
 * right in Persian, so a new screen always comes in from the reading
 * direction's far side. With "remove animations" on, a plain cut-fade.
 */
private fun AnimatedContentTransitionScope<Scene<NavKey>>.forward(rtl: Boolean, reduced: Boolean): ContentTransform =
    if (reduced) {
        fadeIn(tween(Motion.SHORT_MS)) togetherWith fadeOut(tween(Motion.SHORT_MS))
    } else {
        val sign = if (rtl) -1 else 1
        slideInHorizontally(Motion.screen) { width -> sign * width } togetherWith
            slideOutHorizontally(Motion.screen) { width -> -sign * width / 4 } + fadeOut(tween(Motion.MEDIUM_MS))
    }

/**
 * From the mark the app starts with, out of sign-in and out of sign-up: what
 * comes next comes up over the page that stands there, which stays whole
 * behind it. They are places, not pages in a row, and nothing pale shows
 * between them. Null from anywhere else.
 */
private fun AnimatedContentTransitionScope<Scene<NavKey>>.throughTheDoor(reduced: Boolean): ContentTransform? {
    if (DOOR !in initialState.metadata) return null
    return fadeIn(tween(if (reduced) Motion.SHORT_MS else Motion.EMPHASIZED_MS)) togetherWith ExitTransition.KeepUntilTransitionsFinished
}

private const val DOOR = "door"

private fun AnimatedContentTransitionScope<Scene<NavKey>>.backward(rtl: Boolean, reduced: Boolean): ContentTransform =
    if (reduced) {
        fadeIn(tween(Motion.SHORT_MS)) togetherWith fadeOut(tween(Motion.SHORT_MS))
    } else {
        val sign = if (rtl) -1 else 1
        slideInHorizontally(Motion.screen) { width -> -sign * width / 4 } + fadeIn(tween(Motion.MEDIUM_MS)) togetherWith
            slideOutHorizontally(Motion.screen) { width -> sign * width }
    }
