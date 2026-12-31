package app.core.feature.deck

import androidx.activity.compose.ReportDrawnWhen
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.announce.UnfoldingBanner
import app.core.feature.announce.rememberPageBanner
import app.core.feature.boost.boostsLeft
import app.core.feature.card.DetailsNotice
import app.core.feature.card.DetailsSource
import app.core.feature.card.LikeTarget
import app.core.feature.card.ProfileDetailsDialog
import app.core.feature.card.isolate
import app.core.feature.card.rememberMiddle
import app.core.feature.card.rememberNumbers
import app.core.feature.card.rememberTimeOfDay
import app.core.feature.card.superlikeSpoken
import app.core.feature.chat.ReportSheet
import app.core.feature.match.MatchMomentDialog
import app.core.feature.requests.MessageLetter
import app.core.i18n.brandString
import app.core.media.LocalPhotoCache
import app.core.media.LocalUnmeteredNetwork
import app.core.media.rememberUnmetered
import app.core.model.AnnouncementPlace
import app.core.model.BoostKind
import app.core.model.BoostStarted
import app.core.model.Catalog
import app.core.model.DiscoveryPreferences
import app.core.model.Entitlements
import app.core.model.FieldDef
import app.core.model.Id
import app.core.model.Me
import app.core.model.PreferencesPatch
import app.core.model.ProfileCard
import app.core.model.PublicUid
import app.core.model.ReportReason
import app.core.model.ReportRequest
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.model.SwipeAction
import app.core.net.ServerApi
import app.core.net.internetAvailability
import app.core.sync.DeckStatus
import app.core.ui.components.AppDialog
import app.core.ui.components.AppSnackbar
import app.core.ui.components.DeckActions
import app.core.ui.components.DeckMiddle
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.LocalOverTabs
import app.core.ui.components.LocalTabBarSpace
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.glassSource
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.theme.AppTheme
import app.core.ui.theme.BarIcons
import app.core.ui.theme.DeckActionTokens
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.SystemBarsOverride
import java.io.File
import java.time.Instant
import kotlinx.coroutines.launch

/** Everything the deck screen can ask for. */
interface DeckActions {
    fun swiped(card: ProfileCard, action: SwipeAction)
    fun returnShown(id: String)
    fun openDetails(card: ProfileCard)
    fun closeDetails()
    fun fromDetails(action: SwipeAction)
    fun openItemLike(target: LikeTarget)
    fun sendItemLike(target: LikeTarget, comment: String)
    fun rewind()
    fun openFilters()
    fun applyFilters(patch: PreferencesPatch)
    fun widenDistance()
    fun widenAge()

    /** The end of the deck's «همه رو نشون بده»: the "active recently" filter lifted. */
    fun widenActive() {}
    fun boost()

    /** A choice made in [DeckSheet.BoostChoice]. */
    fun startBoost(kind: BoostKind) {}
    fun wakeUp()
    fun retry()
    fun dismissSheet()
    fun dismissMatch()
    fun messageShown(id: Long)
    fun openChat(conversationId: Id?)
    fun openProfile()

    /** Explore, from the header and at the end of the deck; null-op where the screen has none. */
    fun openExplore() {}

    /** Write to [card] before matching (a message request); null-op where the screen offers none. */
    fun writeTo(card: ProfileCard) {}

    /** The like-a-photo sheet's super like: the same item and note, sent as a super like. */
    fun sendItemSuperlike(target: LikeTarget, comment: String) {}

    /** A report on [card] from their profile; [block] blocks them too. */
    fun report(card: ProfileCard, reason: ReportReason, details: String?, block: Boolean) {}

    /** A report on one of [card]'s photos ([photoId]) from their profile; [block] blocks them too. */
    fun reportPhoto(card: ProfileCard, photoId: Id, reason: ReportReason, details: String?, block: Boolean) {}

    /** Blocks [card] from their profile. */
    fun block(card: ProfileCard) {}
}

/** The real server behind the deck screen's extra calls. */
class ServerDeckServices(private val api: ServerApi, private val photos: LocalPhotoCache? = null) : DeckServices {
    override suspend fun me(): Me = api.me().value
    override fun ownPhotoFile(id: Id): File? = photos?.file(id)
    override suspend fun updatePreferences(patch: PreferencesPatch): DiscoveryPreferences = api.updatePreferences(patch)
    override suspend fun updateSettings(patch: SettingsPatch): Settings = api.updateSettings(patch)
    override suspend fun boost(): BoostStarted = api.boost(BoostKind.Boost)
    override suspend fun spotlight(): BoostStarted = api.boost(BoostKind.Spotlight)
    override suspend fun report(request: ReportRequest) {
        api.report(request)
    }
    override suspend fun block(target: PublicUid) = api.block(target)
}

/**
 * The Discover tab. [onOpenChat] is "send a message" after a match (the
 * chat itself is another feature); [onOpenProfile] leads to the profile when
 * it is not finished. [backdrop] is what the tab bar's glass blurs (the
 * card's photo); [onPhotoBehindBar] says whether a photo runs under the bar,
 * and its last answer holds while another tab is in front.
 */
@Composable
fun DeckRoute(
    onOpenChat: (Id?) -> Unit,
    onOpenProfile: () -> Unit,
    modifier: Modifier = Modifier,
    backdrop: GlassBackdrop? = null,
    onPhotoBehindBar: (Boolean) -> Unit = {},
    onOpenSocial: () -> Unit = {},
    onOpenExplore: () -> Unit = {},
    onOpenInvite: () -> Unit = {},
) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val vm: DeckViewModel = viewModel {
        DeckViewModel(
            graph.deck,
            graph.entitlements,
            ServerDeckServices(graph.api, graph.photoCache),
            CoilPhotoFetcher(context),
            graph.paywall,
            quickPassMs = { graph.config.config.value?.limits?.quickPassMs ?: 0 },
        )
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()

    LifecycleStartEffect(vm) {
        vm.start()
        onStopOrDispose { vm.stop() }
    }
    // When the top card came on screen: a pass soon after is a quick one.
    val topId = state.deck.cards.firstOrNull()?.id
    LifecycleResumeEffect(vm, topId) {
        topId?.let(vm::topShown)
        onPauseOrDispose { vm.topHidden() }
    }
    LaunchedEffect(vm) {
        context.internetAvailability().collect { online -> if (online) vm.online() }
    }
    val unmetered = LocalUnmeteredNetwork.current ?: rememberUnmetered()
    LaunchedEffect(vm, unmetered) { vm.network(unmetered) }
    // The person is in another city now: why the deck starts over is said once.
    val movedTo by graph.homeFollows.moved.collectAsStateWithLifecycle()
    LaunchedEffect(vm, movedTo) {
        movedTo?.let {
            vm.movedTo(it.name)
            graph.homeFollows.said()
        }
    }

    val open by rememberUpdatedState(onOpenChat)
    val profile by rememberUpdatedState(onOpenProfile)
    val explore by rememberUpdatedState(onOpenExplore)
    // Whom the request is for survives the activity being made again (the sheet keeps its own text); looked up by id.
    var writingToId by rememberSaveable { mutableStateOf<String?>(null) }
    val actions = remember(vm) {
        object : DeckActions {
            override fun swiped(card: ProfileCard, action: SwipeAction) = vm.swiped(card, action)
            override fun returnShown(id: String) = vm.returnShown(id)
            override fun openDetails(card: ProfileCard) = vm.openDetails(card)
            override fun closeDetails() = vm.closeDetails()
            override fun fromDetails(action: SwipeAction) = vm.fromDetails(action)
            override fun openItemLike(target: LikeTarget) = vm.openItemLike(target)
            override fun sendItemLike(target: LikeTarget, comment: String) = vm.sendItemLike(target, comment)
            override fun sendItemSuperlike(target: LikeTarget, comment: String) = vm.sendItemLike(target, comment, SwipeAction.Superlike)
            override fun rewind() = vm.rewind()
            override fun openFilters() = vm.openFilters()
            override fun applyFilters(patch: PreferencesPatch) = vm.applyFilters(patch)
            override fun widenDistance() = vm.widenDistance()
            override fun widenAge() = vm.widenAge()
            override fun boost() = vm.boost()
            override fun startBoost(kind: BoostKind) = vm.start(kind)
            override fun wakeUp() = vm.wakeUp()
            override fun retry() = vm.retry()
            override fun dismissSheet() = vm.dismissSheet()
            override fun dismissMatch() = vm.dismissMatch()
            override fun messageShown(id: Long) = vm.messageShown(id)
            override fun openChat(conversationId: Id?) = open(conversationId)
            override fun openProfile() = profile()
            override fun openExplore() = explore()
            override fun widenActive() = vm.widenActive()
            override fun writeTo(card: ProfileCard) {
                writingToId = card.id
            }
            override fun report(card: ProfileCard, reason: ReportReason, details: String?, block: Boolean) = vm.report(card, reason, details, block)
            override fun reportPhoto(card: ProfileCard, photoId: Id, reason: ReportReason, details: String?, block: Boolean) =
                vm.report(card, reason, details, block, photoId = photoId)
            override fun block(card: ProfileCard) = vm.block(card)
        }
    }
    val announcement = rememberPageBanner(AnnouncementPlace.Discover)
    DeckScreen(
        state = state,
        catalog = config?.catalog ?: Catalog(),
        commentMax = config?.limits?.commentMax ?: DEFAULT_COMMENT_MAX,
        actions = actions,
        modifier = modifier,
        backdrop = backdrop,
        onPhotoBehindBar = onPhotoBehindBar,
        banner = { m, overPhoto -> UnfoldingBanner(announcement, m, overPhoto) },
        onSocial = onOpenSocial.takeIf { config?.social?.enabled == true },
        onInvite = onOpenInvite.takeIf { config?.referral?.enabled == true },
        verification = config?.verification?.enabled == true,
        writingTo = writingToId,
        onWriteEnd = { writingToId = null },
    )
}

private const val DEFAULT_COMMENT_MAX = 300

/**
 * The deck screen for a given state: what every state looks like, with no
 * server behind it. The card's photo fills the window under the status bar
 * and the floating tab bar in every template; over it the glass header
 * ([DiscoverHeader]), the person's words on the photo, and the three actions
 * 16 dp above the bar. Out of cards, or when the deck cannot be shown, a
 * page of its own takes the photo's place ([DeckPane]), once the last card
 * has flown off.
 */
@Composable
fun DeckScreen(
    state: DeckUiState,
    catalog: Catalog,
    commentMax: Int,
    actions: DeckActions,
    modifier: Modifier = Modifier,
    backdrop: GlassBackdrop? = null,
    onPhotoBehindBar: (Boolean) -> Unit = {},
    banner: (@Composable (modifier: Modifier, overPhoto: Boolean) -> Unit)? = null,
    onSocial: (() -> Unit)? = null,
    /** To the invitation, from the page after the last card; null while invites are off. */
    onInvite: (() -> Unit)? = null,
    /** Face verification is offered: the filters show the verified-only switch. */
    verification: Boolean = false,
    /** Who is being written to, over their card or their open profile; [onWriteEnd] once the message sheet is gone. */
    writingTo: String? = null,
    onWriteEnd: () -> Unit = {},
) {
    val t = AppTheme.template
    val controller = remember { DeckController() }
    val snackbar = remember { SnackbarHostState() }
    val cards = state.deck.cards
    val facts = rememberFactSource(catalog, cards.firstOrNull()?.id)
    val number = rememberNumbers()
    val time = rememberTimeOfDay()
    val middle = rememberMiddle(state.entitlements)
    val rewinds = rememberControl(AppControls.DiscoverRewind)
    val standing = rememberStanding(state)
    val deckUp = standing == null
    val glass = backdrop ?: rememberGlassBackdrop()
    // The app's start counts as drawn once the deck shows its first card or the pane in its place.
    val drawn = rememberUpdatedState(deckHasContent(state))
    ReportDrawnWhen { drawn.value }

    // The bar is clear over the deck from the first moment: the page waits for its photo on the same dark ground.
    val report by rememberUpdatedState(onPhotoBehindBar)
    LaunchedEffect(deckUp) { report(deckUp) }

    // A notice while the full profile is up is drawn over it (its window covers this screen's).
    val overDetails = state.details != null
    val notice = state.message?.let { DetailsNotice(it.id, noticeText(it, time)) }
    // Written from the card: over the deck as it is, so the photo stays where it was. Whom it is for is kept even
    // if the deck is read again under the text. Written from the open profile, it is that one's to draw.
    val overProfile = remember(writingTo) { state.details != null }
    val written = remember(writingTo) { arrayOfNulls<ProfileCard>(1) }
    cards.firstOrNull { it.id == writingTo }?.let { written[0] = it }
    val letterTo = written[0].takeIf { writingTo != null && !overProfile && state.details == null }
    // A notice waits for the message sheet to go: it would come under it.
    if (notice != null && !overDetails && letterTo == null) {
        LaunchedEffect(notice.id) {
            snackbar.showSnackbar(notice.text)
            actions.messageShown(notice.id)
        }
    }

    val statusTop = maxOf(WindowInsets.statusBars.asPaddingValues().calculateTopPadding(), DeckLayout.statusBar)
    val navigation = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val barTop = LocalTabBarSpace.current ?: navigation
    val actionsBottom = barTop + DeckLayout.actionsGap
    val headerBottom = statusTop + DeckLayout.headerTop + DeckLayout.header

    val infoBottom = actionsBottom + DeckLayout.actionRow + DeckLayout.infoAboveActions
    val storyTop = statusTop + DeckLayout.storyBelowStatus

    // What stood in the deck's place stays under the first card until that has come in over it. A card that comes
    // while the last one still flies is simply there, under it, as every next card is.
    val empty = cards.isEmpty() && controller.flights.isEmpty()
    val comes = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.MEDIUM_MS
    val came = remember { Animatable(if (empty) 0f else 1f) }
    val coming by remember { derivedStateOf { came.value < 1f } }
    LaunchedEffect(empty) { if (empty) came.snapTo(0f) else came.animateTo(1f, tween(comes)) }
    val before = remember { arrayOfNulls<Standing>(1) }
    val wasDark = remember { booleanArrayOf(false) }
    val under = if (cards.isEmpty()) standing else before[0]
    SideEffect {
        before[0] = under
        wasDark[0] = deckUp
    }

    PagePhotoBox(modifier.fillMaxSize()) {
        // The clock and the battery sit on the photo's dark top, or on the dark it is waited for on: light, on a light template too.
        if (deckUp) SystemBarsOverride(BarIcons(lightStatus = true, lightNavigation = t.dark || (LocalTabBarSpace.current ?: 0.dp) > 0.dp))
        if (cards.isEmpty() || coming) {
            if (under == null) {
                // Not a glass source: each frame of its breath would re-render every blur drawn over it.
                CardWaiting(infoBottom, storyTop, Modifier.fillMaxSize())
            } else {
                Box(Modifier.fillMaxSize().outOfTheDark(from = wasDark[0])) {
                    DeckPane(under.page, under.asking, number, actions, Modifier.fillMaxSize().padding(top = headerBottom, bottom = barTop), onInvite)
                }
            }
        }
        // Over the page that comes after it, until the last card is out of sight.
        if (cards.isNotEmpty() || controller.flights.isNotEmpty()) {
            Box(Modifier.fillMaxSize().glassSource(glass).graphicsLayer { alpha = came.value }) {
                CardStack(
                    cards = cards,
                    returning = state.deck.returning,
                    number = number,
                    controller = controller,
                    onSwiped = actions::swiped,
                    onOpenDetails = actions::openDetails,
                    onReturnShown = actions::returnShown,
                    covered = state.details != null || letterTo != null,
                    modifier = Modifier.fillMaxSize(),
                    facts = facts,
                    infoBottom = infoBottom,
                    storyTop = storyTop,
                )
            }
        }
        if (deckUp) ActionRow(state, controller, actions, glass, middle, number, Modifier.align(Alignment.BottomCenter).padding(bottom = actionsBottom))
        DiscoverHeader(
            exploring = false,
            onExploring = { if (it) actions.openExplore() },
            glass = deckUp,
            backdrop = glass,
            // Small, and only once someone was passed; whose plan has the way back keeps it whatever the panel says.
            onRewind = actions::rewind.takeIf { state.deck.rewindable != null && (rewinds || state.entitlements?.features?.rewind == true) },
            onFilters = actions::openFilters,
            onSocial = onSocial,
            boost = if (boostStands(state.entitlements)) rememberHeaderBoost(state, number, actions, snackbar) else null,
        )
        banner?.invoke(Modifier.padding(top = headerBottom + DeckLayout.bannerGap, start = Space.gutter, end = Space.gutter), deckUp)
        SnackbarHost(
            snackbar,
            Modifier
                .align(Alignment.BottomCenter)
                .padding(start = Space.gutter, end = Space.gutter, bottom = actionsBottom + DeckLayout.actionRow + DeckLayout.snackbarGap),
        ) { data -> AppSnackbar(data.visuals.message) }
    }

    // Who is being reported or blocked survives the activity being made again; the card is looked up by id.
    var reportingId by rememberSaveable { mutableStateOf<String?>(null) }
    var reportingPhoto by rememberSaveable { mutableStateOf<String?>(null) }
    var blockingId by rememberSaveable { mutableStateOf<String?>(null) }
    fun known(id: String?): ProfileCard? = id?.let { wanted -> state.details?.takeIf { it.id == wanted } ?: cards.firstOrNull { it.id == wanted } }
    val overTabs = LocalOverTabs.current
    val writeEnd by rememberUpdatedState(onWriteEnd)
    val letter: (@Composable () -> Unit)? = remember(letterTo?.id, glass, actions) {
        letterTo?.let { card ->
            {
                val dark = AppTheme.template.dark
                MessageLetter(
                    card,
                    glass,
                    onClosed = { writeEnd() },
                    onOpenChat = actions::openChat,
                    bars = BarIcons(lightStatus = true, lightNavigation = dark, ownNavigationGround = true),
                )
            }
        }
    }
    if (overTabs != null) {
        SideEffect { overTabs.content = letter }
        DisposableEffect(overTabs) { onDispose { overTabs.content = null } }
    } else {
        letter?.invoke()
    }
    // The profile it was written from closed under it, or the deck came back without them: nobody left to write to.
    val stray = writingTo != null && letterTo == null && state.details == null && (overProfile || cards.isNotEmpty())
    if (stray) LaunchedEffect(writingTo) { writeEnd() }
    val reporting = known(reportingId)
    val blocking = known(blockingId)
    state.details?.let { card ->
        ProfileDetailsDialog(
            card = card,
            catalog = catalog,
            source = DetailsSource.Deck,
            onDismiss = actions::closeDetails,
            // Decided on the page, seen on the card: the page closes and the card flies off as from a finger.
            onPass = { controller.swipe(card, SwipeAction.Pass) { actions.fromDetails(SwipeAction.Pass) } },
            onLike = { controller.swipe(card, SwipeAction.Like) { actions.fromDetails(SwipeAction.Like) } },
            onSuperlike = { controller.swipe(card, SwipeAction.Superlike) { actions.fromDetails(SwipeAction.Superlike) } },
            middle = middle,
            superlikesLeft = state.superlikesLeft,
            onLikeItem = actions::openItemLike,
            onMessage = { actions.writeTo(card) },
            onReport = {
                reportingId = card.id
                reportingPhoto = null
            },
            onReportPhoto = { photo ->
                reportingId = card.id
                reportingPhoto = photo.id
            },
            onBlock = { blockingId = card.id },
            notice = notice,
            onNoticeShown = actions::messageShown,
            startPhoto = controller.photoIndexes[card.id] ?: 0,
            onPhoto = { controller.photoIndexes[card.id] = it },
            writing = writingTo == card.id,
            onWriteEnd = onWriteEnd,
            onOpenChat = actions::openChat,
        )
    }
    reporting?.let { card ->
        val photoId = reportingPhoto
        ReportSheet(
            name = card.name,
            catalog = catalog,
            withMessage = false,
            onDismiss = { reportingId = null },
            onSend = { reason, details, block ->
                reportingId = null
                if (photoId != null) actions.reportPhoto(card, photoId, reason, details, block) else actions.report(card, reason, details, block)
            },
            // A profile report carries no messages (none were sent): the sheet says what the team looks at.
            evidenceNote = brandString(if (photoId != null) R.string.report_photo_note else R.string.report_profile_note),
        )
    }
    blocking?.let { card ->
        AppDialog(
            title = brandString(R.string.chat_block_title, isolate(card.name)),
            body = null,
            confirm = brandString(R.string.profile_block),
            onConfirm = {
                blockingId = null
                actions.block(card)
            },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = { blockingId = null },
        )
    }

    when (val sheet = state.sheet) {
        is DeckSheet.OutOfQuota -> QuotaSheet(sheet.action, sheet.resetsAt, actions::dismissSheet)
        // On its own below: it stays until it has gone down.
        DeckSheet.Filters -> Unit
        DeckSheet.BoostChoice -> BoostChoiceSheet(
            spotlights = state.entitlements?.wallet?.spotlight ?: 0,
            number = number,
            onChoose = actions::startBoost,
            onDismiss = actions::dismissSheet,
        )
        is DeckSheet.LikeItem -> ItemLikeSheet(
            target = sheet.target,
            state = state.itemLike,
            commentMax = commentMax,
            onSend = { comment ->
                controller.expect(sheet.target.card.id, SwipeAction.Like)
                actions.sendItemLike(sheet.target, comment)
            },
            onDismiss = actions::dismissSheet,
            superlikesLeft = state.superlikesLeft,
            // Offered once the plan is known: an unknown quota is not "no limit".
            onSuperlike = if (state.entitlements != null) {
                { comment ->
                    controller.expect(sheet.target.card.id, SwipeAction.Superlike)
                    actions.sendItemSuperlike(sheet.target, comment)
                }
            } else {
                null
            },
        )
        null -> Unit
    }
    val filtering = state.sheet == DeckSheet.Filters
    var filtersUp by remember { mutableStateOf(false) }
    LaunchedEffect(filtering) { if (filtering) filtersUp = true }
    if (filtering || filtersUp) {
        FiltersSheet(
            preferences = state.preferences,
            saving = state.saving,
            onApply = actions::applyFilters,
            onDismiss = {
                filtersUp = false
                if (filtering) actions.dismissSheet()
            },
            advanced = state.entitlements?.features?.advancedFilters == true,
            advancedFields = advancedFilterFields(catalog),
            country = state.country,
            catalog = catalog,
            verification = verification,
            leaving = !filtering,
        )
    }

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
 * The catalogue's filters (paid and free, [FieldDef.premium]), as the
 * filters sheet lists them: the choice fields (education, …) first, then the
 * ranges (height), each in the catalogue's order. A range needs its bounds.
 */
fun advancedFilterFields(catalog: Catalog): List<FieldDef> {
    val choices = catalog.fields.filter { it.filterable && it.kind in CHOICE_KINDS && it.options.isNotEmpty() }
    val ranges = catalog.fields.filter { it.filterable && it.kind == RANGE_KIND && it.min != null && it.max != null && it.min < it.max }
    return choices + ranges
}

private val CHOICE_KINDS = setOf("single", "multi")

/** Pass, what the panel has in the [middle], and like under the card; the buttons sit under the gesture they repeat. */
@Composable
private fun ActionRow(state: DeckUiState, controller: DeckController, actions: DeckActions, backdrop: GlassBackdrop, middle: DeckMiddle, number: (Int) -> String, modifier: Modifier) {
    val top = state.deck.cards.firstOrNull()
    DeckActions(
        onPass = { controller.swipe(SwipeAction.Pass) },
        onMessage = { top?.let(actions::writeTo) },
        onLike = { controller.swipe(SwipeAction.Like) },
        modifier = modifier,
        onSuperlike = { controller.swipe(SwipeAction.Superlike) },
        middle = middle,
        backdrop = backdrop,
        enabled = top != null,
        progress = { controller.progress },
        rising = { controller.rising },
        clear = true,
        liked = controller.liked,
        starred = controller.starred,
        superlikeSpoken = superlikeSpoken(state.superlikesLeft, number),
    )
}

/** Whether the header has a boost: the panel's word, and whoever has one to start, or running, keeps it. */
@Composable
private fun boostStands(entitlements: Entitlements?): Boolean {
    if (rememberControl(AppControls.DiscoverBoost)) return true
    val running = boostMinutesLeft(entitlements?.boostEndsAt) != null
    return running || entitlements?.let { it.boostsLeft() != 0 || it.wallet.spotlight > 0 } == true
}

/**
 * The header's boost. One that would be spent is asked about first; with
 * spotlights in the wallet, or nothing left, the deck's own question or the
 * packs come ([DeckActions.boost]). While one runs a tap says how long it
 * still does.
 */
@Composable
private fun rememberHeaderBoost(state: DeckUiState, number: (Int) -> String, actions: DeckActions, snackbar: SnackbarHostState): HeaderBoost {
    val scope = rememberCoroutineScope()
    var asks by rememberSaveable { mutableStateOf(false) }
    val minutes = boostMinutesLeft(state.entitlements?.boostEndsAt)
    val running = minutes?.let { boostRunning(state.entitlements?.boostKind, number(it)) }
    if (asks) {
        AppDialog(
            title = brandString(R.string.deck_boost),
            body = brandString(R.string.deck_boost_choice_boost_line),
            confirm = brandString(R.string.ui_boost),
            onConfirm = {
                asks = false
                actions.boost()
            },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = { asks = false },
            destructive = false,
        )
    }
    return HeaderBoost(
        label = running ?: brandString(R.string.ui_boost),
        left = minutes?.let { it / BOOST_MINUTES },
        onClick = {
            val wallet = state.entitlements
            when {
                running != null -> scope.launch { snackbar.showSnackbar(running) }
                wallet != null && (wallet.wallet.spotlight > 0 || wallet.boostsLeft() == 0) -> actions.boost()
                else -> asks = true
            }
        },
    )
}

/** What a boost or a spotlight lasts. */
private const val BOOST_MINUTES = 30f

/** «بوستت تا ۱۳ دقیقه‌ی دیگه روشنه». */
@Composable
internal fun boostRunning(kind: BoostKind?, minutes: String): String =
    brandString(if (kind == BoostKind.Spotlight) R.string.deck_spotlight_active else R.string.deck_boost_active, minutes)

/** A page in the deck's place, and whether more was asked for from it. */
private class Standing(val page: DeckUiState, val asking: Boolean)

/**
 * The page that stands in the deck's place, or null: there are cards, or the
 * first are waited for in the dark ([CardWaiting]). Asked for more from such
 * a page, it waits for the answer itself: the dark would only flash between
 * the page and the same page again.
 */
@Composable
private fun rememberStanding(state: DeckUiState): Standing? {
    val stood = remember { arrayOfNulls<DeckStatus>(1) }
    val deck = state.deck
    val standing = when {
        deck.cards.isNotEmpty() -> null
        deck.status != DeckStatus.Loading && deck.status != DeckStatus.Ready -> Standing(state, asking = false)
        else -> stood[0]?.let { Standing(state.copy(deck = deck.copy(status = it)), asking = true) }
    }
    SideEffect { stood[0] = standing?.page?.deck?.status }
    return standing
}

/** Lightens up [from] the dark the cards stand on: the page after them, while the last one still flies off over it. */
@Composable
private fun Modifier.outOfTheDark(from: Boolean): Modifier {
    val dark = remember { Animatable(if (from) 1f else 0f) }
    val takes = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.LONG_MS
    LaunchedEffect(dark) { dark.animateTo(0f, tween(takes)) }
    return drawWithContent {
        drawContent()
        if (dark.value > 0f) drawRect(CARDS_GROUND, alpha = dark.value)
    }
}

/** What a notice says. */
@Composable
private fun noticeText(message: DeckMessage, time: (Instant) -> String): String = when (message.notice) {
    DeckNotice.LikeOffline -> brandString(R.string.deck_like_offline)
    DeckNotice.LikeFailed -> brandString(R.string.deck_like_failed)
    DeckNotice.RateLimited -> brandString(R.string.deck_rate_limited)
    DeckNotice.RewindNothing -> brandString(R.string.deck_rewind_nothing)
    DeckNotice.Offline -> brandString(R.string.error_offline)
    DeckNotice.BoostStarted -> brandString(R.string.deck_boost_started, message.at?.let(time) ?: "")
    DeckNotice.BoostNotShown -> brandString(R.string.deck_boost_not_shown)
    DeckNotice.BoostFailed -> brandString(R.string.error_generic)
    DeckNotice.BoostNone -> brandString(R.string.deck_boost_none)
    DeckNotice.SpotlightStarted -> brandString(R.string.deck_spotlight_started, message.at?.let(time) ?: "")
    DeckNotice.SpotlightNone -> brandString(R.string.deck_spotlight_none)
    DeckNotice.FiltersFailed -> brandString(R.string.filters_failed)
    DeckNotice.FiltersLimit -> brandString(R.string.filters_limit)
    DeckNotice.SnoozeFailed -> brandString(R.string.deck_snooze_failed)
    DeckNotice.Reported -> brandString(R.string.deck_reported)
    DeckNotice.Blocked -> brandString(R.string.deck_blocked, isolate(message.name.orEmpty()))
    DeckNotice.SafetyFailed -> brandString(R.string.deck_safety_failed)
    DeckNotice.Moved -> brandString(R.string.deck_moved, isolate(message.name.orEmpty()))
}

/**
 * The deck shows something of its own: a card, or what stands in for the
 * deck (out of cards, offline, a failure, blocked); not the placeholder of a
 * first page on its way.
 */
internal fun deckHasContent(state: DeckUiState): Boolean {
    val status = state.deck.status
    return state.deck.cards.isNotEmpty() || (status != DeckStatus.Loading && status != DeckStatus.Ready)
}

/** The deck's layout, from the design's 412 × 892 board (status bar 32 dp, the floating bar 20 + 66 dp). */
internal object DeckLayout {
    /** The name block's tap target (it opens the profile). */
    val infoTarget = 48.dp

    /** The design's status bar; a phone's own is used when it is taller. */
    val statusBar = 32.dp
    val header = 48.dp
    val headerTop = 18.dp
    val storyBelowStatus = 8.dp
    val storyInset = 12.dp

    /** Between the header and an announcement's banner under it. */
    val bannerGap = 4.dp
    val actionRow = DeckActionTokens.message
    val actionsGap = 16.dp
    val infoAboveActions = 18.dp
    val snackbarGap = 12.dp
}

/** The deck header's way into Social mode (shown while the panel has it open). */
const val SOCIAL_TAG = "deck.social"
