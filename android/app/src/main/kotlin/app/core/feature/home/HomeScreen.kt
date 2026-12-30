package app.core.feature.home

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.announce.PageBanner
import app.core.feature.announce.UnfoldingBanner
import app.core.feature.announce.rememberPageBanner
import app.core.feature.boost.BoostHost
import app.core.feature.card.DetailsSource
import app.core.feature.card.ProfileDetailsDialog
import app.core.feature.card.isolate
import app.core.feature.card.rememberMiddle
import app.core.feature.explore.ExploreStatus
import app.core.feature.explore.exploreTabs
import app.core.feature.likes.HeartRefreshBox
import app.core.feature.likes.LikesSeen
import app.core.feature.likes.LikesSource
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesTotal
import app.core.feature.likes.LikesUiState
import app.core.feature.likes.PeopleOverlays
import app.core.feature.likes.likesActions
import app.core.feature.likes.likesList
import app.core.feature.likes.rememberPeopleSheets
import app.core.feature.onboarding.stepErrorText
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.feature.poem.DailyPoem
import app.core.feature.poem.PoemCard
import app.core.feature.profile.NextStep
import app.core.feature.profile.OwnProfileModel
import app.core.feature.profile.OwnProfileUi
import app.core.feature.profile.asSeenByOthers
import app.core.feature.profile.nextStep
import app.core.feature.season.SeasonHead
import app.core.feature.verify.FaceOffer
import app.core.feature.verify.FaceStrip
import app.core.feature.verify.LocalFaceCheckWay
import app.core.feature.verify.rememberFaceOffer
import app.core.i18n.brandString
import app.core.model.AnnouncementPlace
import app.core.model.Catalog
import app.core.model.Entitlements
import app.core.model.FieldDef
import app.core.model.Id
import app.core.model.LikeItem
import app.core.model.OwnProfile
import app.core.model.RealtimeEvent
import app.core.model.WalletItem
import app.core.net.internetAvailability
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppSnackbar
import app.core.ui.components.IconTile
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.LocalVerifiedBadges
import app.core.ui.components.SecondaryButton
import app.core.ui.components.ToTopOnTabAgain
import app.core.ui.components.listBottomPadding
import app.core.ui.components.rememberPhotoOrigin
import app.core.ui.components.skeleton
import app.core.ui.components.snackbarBottomPadding
import app.core.ui.components.tabTopInsets
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.season.LocalSeason
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch

/**
 * Home, the first tab: hello and the season's greeting, one's own photo as a
 * poster (the name on it, how complete the profile is, the editor and the
 * preview) over the profile's next step, who liked and who viewed it, the
 * day's ghazal ([onPoem] opens it), a few people to meet, what the account
 * has (the subscription, the messages, the boosts and the super likes,
 * [Store]) and the invites. The panel may order these another way and leave
 * some out ([AppControls.HomeParts]).
 *
 * The likes, the views and the people are the same lists the Likes tab and
 * Explore show ([likesList]): read once, whichever comes to the front first.
 * [onLikes], [onViews] and [onPeople] lead to them; a person opens here.
 */
@Composable
fun HomeRoute(
    onOpenChat: (Id?) -> Unit,
    onLikes: () -> Unit,
    onViews: () -> Unit,
    onPeople: () -> Unit,
    onOpenEdit: () -> Unit,
    onOpenInvite: () -> Unit,
    modifier: Modifier = Modifier,
    onTotal: (LikesTotal) -> Unit = {},
    onPoem: () -> Unit = {},
) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val paywall = LocalPaywall.current
    val scope = rememberCoroutineScope()
    val model: OwnProfileModel = viewModel(factory = viewModelFactory { initializer { OwnProfileModel(graph.api, graph.api::cachedMe) } })
    val own by model.state.collectAsStateWithLifecycle()
    val face = rememberFaceOffer(own.me?.profile)
    val config by graph.config.config.collectAsStateWithLifecycle()
    val entitlements by graph.entitlements.entitlements.collectAsStateWithLifecycle()
    val poem by graph.dailyPoem.state.collectAsStateWithLifecycle()
    val banner = rememberPageBanner(AnnouncementPlace.Home)

    val likes = likesList(LikesSource.Likes)
    val views = likesList(LikesSource.Views)
    val explore = exploreTabs()
    val likesState by likes.state.collectAsStateWithLifecycle()
    val viewsState by views.state.collectAsStateWithLifecycle()
    val exploreState by explore.state.collectAsStateWithLifecycle()
    val total by rememberUpdatedState(onTotal)
    LaunchedEffect(likesState.status, likesState.total, likesState.totalPlus) {
        if (likesState.status == LikesStatus.Ready) total(LikesTotal(likesState.total, likesState.totalPlus))
    }
    // What the Likes tab showed last: the rest of them is new.
    val account by graph.chat.sync.account.collectAsStateWithLifecycle()
    val seen = remember(context) { LikesSeen(context) }
    val before by remember(account) { account?.let(seen::totals) ?: flowOf(null) }.collectAsStateWithLifecycle(remember(account) { account?.let(seen::total) })
    val likeAt by graph.likesFeed.arrivedAt.collectAsStateWithLifecycle()
    LaunchedEffect(likes, likeAt) { likes.likesArrived(likeAt) }

    // Each time Home comes into view (back from the editor, too): the read is revalidated, so it is cheap. The
    // store's counts too: what was sent since, a new day's messages, a purchase elsewhere.
    LifecycleStartEffect(model) {
        model.refresh()
        likes.start()
        views.start()
        explore.start()
        scope.launch { graph.entitlements.refresh() }
        scope.launch { graph.dailyPoem.refresh() }
        onStopOrDispose { }
    }
    // A photo or a text the team decided on shows its new state at once.
    LaunchedEffect(model) { graph.realtime.events.filterIsInstance<RealtimeEvent.ProfileModerated>().collect { model.refresh() } }
    LaunchedEffect(model) {
        context.internetAvailability().collect { online ->
            if (online) {
                if (model.state.value.error != null) model.refresh()
                likes.online()
                views.online()
                explore.online()
            }
        }
    }

    val shelf = exploreState.lists().shown(null)
    val people = shelf?.let { likesList(LikesSource.Explore, it.id) }
    val peopleState = people?.state?.collectAsStateWithLifecycle()?.value
    if (people != null) {
        LifecycleStartEffect(people) {
            people.start()
            onStopOrDispose { }
        }
    }

    var preview by rememberSaveable { mutableStateOf(false) }
    val snackbar = remember { SnackbarHostState() }
    BoostHost(modifier) { boost ->
        HomeScreen(
            own = own,
            entitlements = entitlements,
            planNames = config?.planNames.orEmpty(),
            actions = HomeActions(
                onEdit = onOpenEdit,
                onPreview = { preview = true },
                onPlan = { paywall.plans(PaywallEntry.GENERAL) },
                onMessages = { paywall.packs(WalletItem.Dm, PaywallEntry.MESSAGES) },
                onBoost = boost.ask,
                onSuperlikes = { paywall.packs(WalletItem.Superlike, PaywallEntry.GENERAL) },
                onInvite = onOpenInvite.takeIf { config?.referral?.enabled == true },
                onLikes = onLikes,
                onViews = onViews,
                onPeople = onPeople,
                onPerson = { people?.open(it) },
                onPoem = onPoem,
                onFace = LocalFaceCheckWay.current.takeIf { LocalVerifiedBadges.current },
                onFaceLater = { scope.launch { graph.faceCheck.later() } },
                onRetry = model::refresh,
                onRefresh = {
                    model.refresh()
                    likes.refresh()
                    views.refresh()
                    people?.refresh()
                    scope.launch { graph.entitlements.refresh() }
                },
            ),
            fields = config?.catalog?.fields.orEmpty(),
            boostMinutes = boost.minutesLeft,
            likes = likesState,
            newLikes = before?.let { (likesState.total - it).coerceAtLeast(0) } ?: 0,
            views = viewsState,
            // Its place is kept while Explore is read for the first time, so the store does not move under a finger.
            people = peopleState ?: LikesUiState(source = LikesSource.Explore).takeIf { exploreState.status == ExploreStatus.Loading },
            peopleTitle = shelf?.label.orEmpty(),
            poem = poem.takeIf { config?.poems?.daily != false },
            banner = banner,
            face = face,
            refreshing = likesState.refreshing || viewsState.refreshing,
        )
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(start = Space.gutter, end = Space.gutter, bottom = snackbarBottomPadding)) { data ->
            AppSnackbar(data.visuals.message)
        }
    }

    if (people != null && peopleState != null) {
        val chat by rememberUpdatedState(onOpenChat)
        val more by rememberUpdatedState(onPeople)
        val actions = remember(people) { likesActions(people, { chat(it) }, { more() }) }
        PeopleOverlays(
            state = peopleState,
            catalog = config?.catalog ?: Catalog(),
            commentMax = config?.limits?.commentMax ?: 300,
            actions = actions,
            sheets = rememberPeopleSheets(),
            snackbar = snackbar,
        )
    }

    val profile = own.me?.profile
    if (preview && profile != null) {
        val card = remember(profile, config) { profile.asSeenByOthers(config?.catalog ?: Catalog(), graph.photoCache::link) }
        ProfileDetailsDialog(
            card = card,
            catalog = config?.catalog ?: Catalog(),
            source = DetailsSource.Preview,
            onDismiss = { preview = false },
            onPass = {},
            onLike = {},
            onSuperlike = null,
            onLikeItem = {},
            middle = rememberMiddle(ownsMessages = false),
        )
    }
}

/** What Home's cards, buttons and rows do. */
class HomeActions(
    val onEdit: () -> Unit,
    val onPreview: () -> Unit,
    val onPlan: () -> Unit,
    val onMessages: () -> Unit,
    val onBoost: () -> Unit,
    val onSuperlikes: () -> Unit,
    /** Invite friends; null while invites are off. */
    val onInvite: (() -> Unit)? = null,
    val onLikes: () -> Unit = {},
    val onViews: () -> Unit = {},
    /** Everyone on the shelf: Explore. */
    val onPeople: () -> Unit = {},
    val onPerson: (LikeItem) -> Unit = {},
    /** The day's ghazal: the wish, or the page once it is open. */
    val onPoem: () -> Unit = {},
    /** The face check; null while it is off. */
    val onFace: (() -> Unit)? = null,
    /** Not now: the face check leaves Home for a while. */
    val onFaceLater: () -> Unit = {},
    val onRetry: () -> Unit = {},
    /** The page pulled down: everything on it is read again. */
    val onRefresh: () -> Unit = {},
)

/**
 * Home drawn from what was read so far: hello and the eye that shows the
 * profile as others see it, then the parts in the panel's order (the app's
 * own is [HomePart]'s). Each stands on its own, so one that is late or
 * failed keeps no other back, and one with nothing to show leaves no gap.
 * [fields] are the catalogue's, for the next step.
 *
 * The parts come in one after the other the first time ([HomeEntrance]).
 */
@Composable
fun HomeScreen(
    own: OwnProfileUi,
    entitlements: Entitlements?,
    planNames: Map<String, String>,
    actions: HomeActions,
    fields: List<FieldDef> = emptyList(),
    boostMinutes: Int? = null,
    likes: LikesUiState? = null,
    /** How many of the likes came since the Likes tab was last looked at. */
    newLikes: Int = 0,
    views: LikesUiState? = null,
    people: LikesUiState? = null,
    peopleTitle: String = "",
    /** The day's ghazal; null while it is read, and while it is taken off. */
    poem: DailyPoem.Today? = null,
    /** What the panel has to say here, under hello. */
    banner: PageBanner? = null,
    /** What the face check has to say here; null for nothing. */
    face: FaceOffer? = null,
    /** Whether the page is being read again after a pull. */
    refreshing: Boolean = false,
) {
    val profile = own.me?.profile
    val scroll = rememberScrollState()
    val entrance = rememberHomeEntrance()
    val origin = rememberPhotoOrigin()
    val origins = LocalPhotoOrigins.current
    // The poster flies into the page it opens, from a tap on it and from the eye.
    val preview = {
        origins.leaveFrom(origin)
        actions.onPreview()
    }
    ToTopOnTabAgain { scroll.animateScrollTo(0) }
    val season = LocalSeason.current
    val points = profile?.takeIf { it.completeness < 100 }?.let { nextStep(it, fields) }
    val step = when {
        profile == null || face == FaceOffer.Soon -> null
        face == FaceOffer.Try -> nextStep(profile, fields, face = true)
        else -> points
    }
    val somebody = people != null && (people.status == LikesStatus.Loading || people.items.any { it.liker != null })
    val parts = rememberControl(AppControls.HomeParts).filter {
        when (it) {
            HomePart.Season -> season?.greeting != null
            HomePart.NextStep -> step != null || face == FaceOffer.Yes || face == FaceOffer.Soon || (profile == null && own.loading)
            HomePart.Poem -> poem != null
            HomePart.Shelf -> somebody
            HomePart.Invite -> actions.onInvite != null
            HomePart.Poster, HomePart.Interests, HomePart.Store -> true
        }
    }
    // What stands over the poster scrolls away first; only then does it linger.
    var overPoster by remember { mutableFloatStateOf(0f) }
    val first = with(LocalDensity.current) { HomeLayout.gap(null, HomePart.Poster).toPx() }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val poster = (maxHeight * HeroLayout.SHARE).coerceIn(HeroLayout.least, HeroLayout.most)
        val inset = Modifier.padding(horizontal = Space.gutter)
        HeartRefreshBox(refreshing, actions.onRefresh, Modifier.fillMaxSize(), below = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()) {
            Column(Modifier.fillMaxSize().verticalScroll(scroll).tabTopInsets().padding(bottom = listBottomPadding)) {
                Greeting(profile?.name, preview.takeIf { profile != null }, Modifier.enters(entrance, 0))
                Column(Modifier.fillMaxWidth()) {
                    UnfoldingBanner(banner, Modifier.enters(entrance, 0).then(inset).padding(top = Space.sm, bottom = Space.xs))
                    // Whether the parts have stood here with the account on them: what turns up after that comes in softly.
                    var stood by remember { mutableStateOf(false) }
                    LaunchedEffect(profile != null) { stood = profile != null }
                    parts.forEachIndexed { index, part ->
                        key(part) {
                            val gap = HomeLayout.gap(parts.getOrNull(index - 1), part)
                            // The next step folds away with its gap.
                            if (part != HomePart.NextStep) Spacer(Modifier.height(gap))
                            val place = Modifier.enters(entrance, index + 1).then(if (part == HomePart.Shelf) Modifier else inset)
                            when (part) {
                                HomePart.Season -> season?.let { SeasonHead(it, place) }
                                HomePart.Poster -> Poster(own, poster, actions.onRetry, Modifier.onPlaced { overPoster = it.positionInParent().y - first }.then(place)) { current ->
                                    HomeHero(own.me, current, poster, { (scroll.value - overPoster).coerceAtLeast(0f) }, origin, entrance::ring, actions.onEdit, preview, onBadge = actions.onFace)
                                }
                                HomePart.NextStep -> NextUp(profile, step, face, alone = points == null, late = stood, actions, Modifier.padding(top = gap).then(place))
                                HomePart.Interests -> Interests(likes, newLikes, views, actions, place)
                                HomePart.Poem -> poem?.let { PoemCard(it, actions.onPoem, place) }
                                HomePart.Shelf -> people?.let { Shelf(peopleTitle, it, actions, place) }
                                HomePart.Store -> Store(entitlements, planNames, boostMinutes, actions, place)
                                HomePart.Invite -> actions.onInvite?.let { InviteRow(it, place) }
                            }
                        }
                    }
                }
            }
        }
        UnderStatusBar(scroll)
    }
}

/** Whether one's own account is read, on its way, or could not be. */
private enum class Own { Read, Loading, Failed }

/** One's own poster ([hero]) as soon as the account is read; its place until then, and why when it could not be. */
@Composable
private fun Poster(own: OwnProfileUi, height: Dp, onRetry: () -> Unit, modifier: Modifier, hero: @Composable (OwnProfile) -> Unit) {
    val profile = own.me?.profile
    AnimatedContent(
        targetState = if (profile != null) Own.Read else if (own.loading) Own.Loading else Own.Failed,
        transitionSpec = { fadeIn(tween(Motion.SHORT_MS)) togetherWith fadeOut(tween(Motion.SHORT_MS)) using null },
        label = "own",
        modifier = modifier,
    ) { read ->
        when {
            read == Own.Failed -> Unread(stepErrorText(own.error) ?: brandString(R.string.error_generic), onRetry)
            read == Own.Loading || profile == null -> Box(Modifier.fillMaxWidth().height(height).skeleton(RoundedCornerShape(HeroLayout.radius)))
            else -> hero(profile)
        }
    }
}

/**
 * The one thing to do next: a yes that came, the face check, or the
 * profile's own next step ([step]); its place until the account is read.
 * One that turns up while the page is looked at ([late]) unfolds. Sent away,
 * the face check gives way to the step behind it, and folds up where there
 * is none ([alone]).
 */
@Composable
private fun NextUp(profile: OwnProfile?, step: NextStep?, face: FaceOffer?, alone: Boolean, late: Boolean, actions: HomeActions, modifier: Modifier) {
    val offer = face.takeIf { it == FaceOffer.Yes || step?.kind == NextStep.Kind.Face }
    val time = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.SHORT_MS
    val there = remember { MutableTransitionState(!late).apply { targetState = true } }
    if (!there.targetState && there.isIdle) LaunchedEffect(Unit) { actions.onFaceLater() }
    AnimatedVisibility(
        there,
        enter = fadeIn(tween(time)) + expandVertically(tween(time, easing = Motion.EmphasizedDecelerate)),
        exit = fadeOut(tween(time)) + shrinkVertically(tween(time, easing = Motion.EmphasizedDecelerate)),
    ) {
        AnimatedContent(
            targetState = offer to step,
            contentKey = { (offer, step) -> offer ?: (step != null) },
            transitionSpec = { fadeIn(tween(time)) togetherWith fadeOut(tween(time)) },
            label = "next",
            modifier = modifier,
        ) { (offer, step) ->
            when {
                offer != null -> FaceStrip(offer, { actions.onFace?.invoke() }, { if (alone) there.targetState = false else actions.onFaceLater() })
                step != null && profile != null -> NextStepStrip(profile.completeness, step, actions.onEdit)
                else -> Box(Modifier.fillMaxWidth().height(HeroLayout.strip).skeleton(RoundedCornerShape(AppTheme.template.radii.card)))
            }
        }
    }
}

/** Hello by name, and the round eye that shows the profile as others see it. */
@Composable
private fun Greeting(name: String?, onPreview: (() -> Unit)?, modifier: Modifier) {
    val t = AppTheme.template
    Row(
        modifier.fillMaxWidth().padding(start = Space.gutter, end = HomeLayout.eyeEnd, top = HomeLayout.helloTop).heightIn(min = HomeLayout.hello),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            name?.let { brandString(R.string.home_hello, isolate(it)) } ?: brandString(R.string.tab_home),
            style = t.type.h1,
            color = t.colors.text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).semantics { heading() },
        )
        if (onPreview != null) {
            // A disc of the page's own glass: white with a soft lift, or dark with a fine edge.
            Box(contentAlignment = Alignment.Center) {
                Box(Modifier.size(HomeLayout.eye).templateCard(CircleShape))
                AppIconButton(AppIcons.Eye, brandString(R.string.me_preview), onPreview, size = HomeLayout.eye, iconSize = 22.dp)
            }
        }
    }
}

/** The account could not be read: why, and another try. The rest of Home stays. */
@Composable
private fun Unread(text: String, onRetry: () -> Unit) {
    val t = AppTheme.template
    Column(
        Modifier.fillMaxWidth().templateCard(RoundedCornerShape(t.radii.card)).padding(Space.xl),
        verticalArrangement = Arrangement.spacedBy(Space.md),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text, style = t.type.body, color = t.colors.text, textAlign = TextAlign.Center)
        SecondaryButton(brandString(R.string.action_try_again), onRetry, medium = true)
    }
}

@Composable
private fun InviteRow(onClick: () -> Unit, modifier: Modifier) {
    val t = AppTheme.template
    Row(
        modifier
            .fillMaxWidth()
            .templateCard(RoundedCornerShape(t.radii.card))
            .clip(RoundedCornerShape(t.radii.card))
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 68.dp)
            .padding(horizontal = Space.md, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        IconTile(AppIcons.People, t.tints.violet, size = 44.dp)
        Text(brandString(R.string.invite_row), style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.weight(1f))
        Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(20.dp))
    }
}

/** The page's colour behind the clock once the page is scrolled, so no photo runs under it. */
@Composable
private fun UnderStatusBar(scroll: ScrollState) {
    val ground = AppTheme.template.colors.bg
    val bar = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    Box(
        Modifier.fillMaxWidth().height(bar + HomeLayout.barFade).drawBehind {
            val on = (scroll.value / HomeLayout.barFade.toPx()).coerceIn(0f, 1f)
            if (on > 0f) drawRect(Brush.verticalGradient(0f to ground.copy(alpha = 0.94f * on), (bar.toPx() / size.height) to ground.copy(alpha = 0.8f * on), 1f to ground.copy(alpha = 0f)))
        },
    )
}

/**
 * Home's parts coming in the first time it is seen: each 30 ms after the
 * one before it, 12 dp up into its place, and the ring filling. Coming back
 * to the tab finds everything where it was.
 */
@Stable
private class HomeEntrance(private val clock: Animatable<Float, AnimationVector1D>) {
    fun part(place: Int): Float = Motion.EmphasizedDecelerate.transform(((clock.value - place * STEP) / PART).coerceIn(0f, 1f))

    fun ring(): Float = Motion.EmphasizedDecelerate.transform(((clock.value - RING_FROM) / RING).coerceIn(0f, 1f))

    companion object {
        const val STEP = 30f
        const val PART = 320f
        const val RING_FROM = 220f
        const val RING = 700f
        const val END = RING_FROM + RING
    }
}

/** One of Home's parts comes into its [place] with [entrance]. */
private fun Modifier.enters(entrance: HomeEntrance, place: Int): Modifier = graphicsLayer {
    val p = entrance.part(place)
    alpha = p
    translationY = HomeLayout.rise.toPx() * (1f - p)
}

@Composable
private fun rememberHomeEntrance(): HomeEntrance {
    var seen by rememberSaveable { mutableStateOf(false) }
    val still = LocalReducedMotion.current
    val clock = remember { Animatable(if (seen || still) HomeEntrance.END else 0f) }
    LaunchedEffect(Unit) {
        seen = true
        clock.animateTo(HomeEntrance.END, tween((HomeEntrance.END - clock.value).toInt(), easing = LinearEasing))
    }
    return remember(clock) { HomeEntrance(clock) }
}

/** Home's layout. */
private object HomeLayout {
    val helloTop = 12.dp
    val hello = 52.dp

    /** The eye's disc in its larger target: its edge on the page's gutter. */
    val eye = 44.dp
    val eyeEnd = 18.dp

    /** Between two parts of the page; a heading's own target is this much taller than its words. */
    val section = 28.dp
    val heading = 12.dp

    /** Over [part], under [before] (null: under the greeting). What belongs together stands closer. */
    fun gap(before: HomePart?, part: HomePart): Dp = when {
        before == null -> Space.sm
        TOGETHER.any { before in it && part in it } -> Space.md
        part == HomePart.Shelf -> section - heading
        else -> section
    }

    private val TOGETHER = listOf(setOf(HomePart.Poster, HomePart.NextStep), setOf(HomePart.Season, HomePart.Poster), setOf(HomePart.Store, HomePart.Invite))

    /** How far a part comes up into its place. */
    val rise = 12.dp
    val barFade = 16.dp
}
