package app.core.feature.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.boost.BoostHost
import app.core.feature.boost.boostsLeft
import app.core.feature.boost.messagesLeft
import app.core.feature.boost.superlikesLeft
import app.core.feature.card.DetailsSource
import app.core.feature.card.ProfileDetailsDialog
import app.core.feature.card.isolate
import app.core.feature.card.nameAndAge
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.explore.ExploreStatus
import app.core.feature.explore.exploreTabs
import app.core.feature.likes.Faces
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
import app.core.feature.paywall.planName
import app.core.feature.profile.OwnPhotoImage
import app.core.feature.profile.OwnProfileModel
import app.core.feature.profile.OwnProfileUi
import app.core.feature.profile.asSeenByOthers
import app.core.feature.profile.mainPhoto
import app.core.feature.profile.nextStep
import app.core.feature.profile.nextStepText
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.PhotoImage
import app.core.model.Catalog
import app.core.model.Entitlements
import app.core.model.FieldDef
import app.core.model.Id
import app.core.model.LikeItem
import app.core.model.Me
import app.core.model.OwnProfile
import app.core.model.PlanKey
import app.core.model.RealtimeEvent
import app.core.model.WalletItem
import app.core.net.internetAvailability
import app.core.ui.components.AppSnackbar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.NameLine
import app.core.ui.components.PhotoScrimBottom
import app.core.ui.components.ProgressBar
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.components.TabTitle
import app.core.ui.components.TextAction
import app.core.ui.components.glassSource
import app.core.ui.components.listBottomPadding
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.components.skeleton
import app.core.ui.components.snackbarBottomPadding
import app.core.ui.components.tabTopInsets
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.launch

/**
 * Home, the first tab: hello, one's own profile as a card (the photo with the
 * name on it, how complete it is, the editor and the preview), who liked and
 * who viewed it, a few people to meet, and what the account has: the
 * subscription, the messages, the boosts and the super likes ([Store]), the
 * next step of the profile and the invites.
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
) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val paywall = LocalPaywall.current
    val scope = rememberCoroutineScope()
    val model: OwnProfileModel = viewModel(factory = viewModelFactory { initializer { OwnProfileModel(graph.api, graph.api::cachedMe) } })
    val own by model.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    val entitlements by graph.entitlements.entitlements.collectAsStateWithLifecycle()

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
                onRetry = model::refresh,
            ),
            fields = config?.catalog?.fields.orEmpty(),
            boostMinutes = boost.minutesLeft,
            likes = likesState,
            views = viewsState,
            // Its place is kept while Explore is read for the first time, so the store does not move under a finger.
            people = peopleState ?: LikesUiState(source = LikesSource.Explore).takeIf { exploreState.status == ExploreStatus.Loading },
            peopleTitle = shelf?.label.orEmpty(),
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
            source = DetailsSource.Match,
            onDismiss = { preview = false },
            onPass = {},
            onLike = {},
            onSuperlike = null,
            onLikeItem = {},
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
    val onRetry: () -> Unit = {},
)

/**
 * Home drawn from what was read so far; each part stands on its own, so one
 * that is late or failed keeps no other back. [fields] are the catalogue's,
 * for the completeness row's next step.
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
    views: LikesUiState? = null,
    people: LikesUiState? = null,
    peopleTitle: String = "",
) {
    val t = AppTheme.template
    val profile = own.me?.profile
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).tabTopInsets().padding(bottom = listBottomPadding),
        verticalArrangement = Arrangement.spacedBy(HomeLayout.gap),
    ) {
        TabTitle(profile?.name?.let { brandString(R.string.home_hello, isolate(it)) } ?: brandString(R.string.tab_home), Modifier.padding(horizontal = Space.gutter))
        val inset = Modifier.padding(horizontal = Space.gutter)
        when {
            profile != null -> ProfileCard(own.me, profile, actions, inset)
            own.loading -> Box(inset.fillMaxWidth().height(HomeLayout.card).skeleton(RoundedCornerShape(t.radii.card)))
            else -> Unread(stepErrorText(own.error) ?: brandString(R.string.error_generic), actions.onRetry, inset)
        }
        Row(inset.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(HomeLayout.tileGap)) {
            Interest(AppIcons.Heart, brandString(R.string.home_likes), likes, actions.onLikes)
            Interest(AppIcons.Eye, brandString(R.string.home_views), views, actions.onViews)
        }
        if (people != null) Shelf(peopleTitle, people, actions)
        Store(entitlements, planNames, boostMinutes, actions)
        if (profile != null) Rows(profile.completeness, nextStepText(profile.completeness, nextStep(profile, fields)), actions)
    }
}

/** One's own photo with the name, the city and the job on it, how complete the profile is, the editor and the preview. A tap shows it as others see it. */
@Composable
private fun ProfileCard(me: Me?, profile: OwnProfile, actions: HomeActions, modifier: Modifier) {
    val t = AppTheme.template
    val c = t.colors
    val language = screenLanguage()
    val meta = listOfNotNull(profile.city?.name ?: me?.location?.city?.name, profile.job?.takeIf { it.isNotBlank() }).joinToString(brandString(R.string.profile_list_separator))
    val glass = rememberGlassBackdrop()
    val percent = profile.completeness.coerceIn(0, 100)
    Box(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(t.radii.card))
            // A finger may tap the photo itself; TalkBack has the button that says so.
            .pointerInput(actions) { detectTapGestures { actions.onPreview() } }
            .heightIn(min = HomeLayout.card),
        contentAlignment = Alignment.BottomStart,
    ) {
        Box(Modifier.matchParentSize().glassSource(glass).background(c.photoPlaceholder)) {
            profile.mainPhoto?.let { OwnPhotoImage(it, Modifier.fillMaxSize(), alignment = HomeLayout.focus) }
            // Large text writes higher up the photo: the shade under it rises with it.
            val shade = (HomeLayout.SCRIM * LocalDensity.current.fontScale).coerceIn(HomeLayout.SCRIM, 1f)
            PhotoScrimBottom(Modifier.align(Alignment.BottomCenter).fillMaxHeight(shade))
        }
        if (percent < 100) {
            GlassBox(CircleShape, GlassStyle.photoChip(), Modifier.align(Alignment.TopStart).padding(Space.md), glass) {
                Text(
                    brandString(R.string.home_complete, Numerals.percent(percent, language)),
                    style = t.type.chipStrong,
                    color = c.onPhoto,
                    modifier = Modifier.padding(horizontal = Space.md, vertical = Space.sm),
                )
            }
        }
        Column(Modifier.fillMaxWidth().padding(start = Space.lg, end = Space.lg, bottom = Space.lg, top = HomeLayout.cardTop)) {
            NameLine(profile.name, profile.age?.let { Numerals.format(it, language) }, verified = profile.verified)
            if (meta.isNotBlank()) Text(meta, style = t.type.body, color = c.onPhoto2, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(Space.md))
            TwoButtons(
                first = { PhotoButton(AppIcons.Pencil, brandString(R.string.me_edit), glass, actions.onEdit) },
                second = { PhotoButton(AppIcons.Eye, brandString(R.string.me_preview), glass, actions.onPreview) },
            )
        }
    }
}

/** A glass button on the photo. */
@Composable
private fun PhotoButton(icon: ImageVector, label: String, backdrop: GlassBackdrop, onClick: () -> Unit) {
    val t = AppTheme.template
    GlassBox(CircleShape, GlassStyle.photoChip(), Modifier.clip(CircleShape).clickable(role = Role.Button, onClick = onClick), backdrop) {
        Row(
            Modifier.heightIn(min = HomeLayout.button).padding(horizontal = Space.md),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.sm),
        ) {
            Icon(icon, contentDescription = null, tint = t.colors.onPhoto, modifier = Modifier.size(HomeLayout.buttonIcon))
            Text(label, style = t.type.chipStrong, color = t.colors.onPhoto)
        }
    }
}

/** The account could not be read: why, and another try. The rest of Home stays. */
@Composable
private fun Unread(text: String, onRetry: () -> Unit, modifier: Modifier) {
    val t = AppTheme.template
    Column(
        modifier.fillMaxWidth().background(t.colors.surface2, RoundedCornerShape(t.radii.card)).padding(Space.lg),
        verticalArrangement = Arrangement.spacedBy(Space.md),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text, style = t.type.body, color = t.colors.text, textAlign = TextAlign.Center)
        SecondaryButton(brandString(R.string.action_try_again), onRetry, medium = true)
    }
}

/** How many liked or viewed the profile, with the faces of the last ones (blurred until the plan opens them). Nothing is said until it is read. */
@Composable
private fun RowScope.Interest(icon: ImageVector, label: String, list: LikesUiState?, onClick: () -> Unit) {
    val t = AppTheme.template
    val read = list?.takeIf { it.status == LikesStatus.Ready }
    val count = read?.let { Numerals.format(it.total, screenLanguage()) + if (it.totalPlus) "+" else "" }
        ?: "–".takeIf { list?.status == LikesStatus.Offline || list?.status == LikesStatus.Failed }
    Column(
        Modifier
            .weight(1f)
            .fillMaxHeight()
            .clip(RoundedCornerShape(t.radii.card))
            .background(t.colors.surface2)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(Space.lg)
            .semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Space.sm),
    ) {
        Row(Modifier.fillMaxWidth().height(HomeLayout.face), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = null, tint = t.colors.like, modifier = Modifier.size(HomeLayout.icon))
            Spacer(Modifier.weight(1f))
            Faces(read?.items.orEmpty(), HomeLayout.face, t.colors.surface2)
        }
        Text(count.orEmpty(), style = t.type.h1, color = t.colors.text)
        Text(label, style = t.type.bodySm, color = t.colors.text2)
    }
}

/** A few people to meet, side by side; «همه» leads to all of them. Left out when there is nobody. */
@Composable
private fun Shelf(title: String, people: LikesUiState, actions: HomeActions) {
    val t = AppTheme.template
    val number = rememberNumbers()
    val shown = people.items.filter { it.liker != null }.take(SHELF)
    val loading = people.status == LikesStatus.Loading
    if (shown.isEmpty() && !loading) return
    Column(verticalArrangement = Arrangement.spacedBy(Space.sm)) {
        Row(Modifier.fillMaxWidth().padding(start = Space.gutter, end = HomeLayout.allEnd), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = t.type.h2, color = t.colors.text, modifier = Modifier.weight(1f).semantics { heading() })
            val all = brandString(R.string.home_all)
            TextAction(all, actions.onPeople, Modifier.semantics { contentDescription = "$all, $title" })
        }
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = Space.gutter),
            horizontalArrangement = Arrangement.spacedBy(HomeLayout.tileGap),
        ) {
            val shape = RoundedCornerShape(t.radii.card)
            if (shown.isEmpty()) repeat(3) { Box(Modifier.size(HomeLayout.personWidth, HomeLayout.personHeight).skeleton(shape)) }
            for (item in shown) {
                val card = item.liker ?: continue
                val name = nameAndAge(card, number)
                Box(
                    Modifier
                        .size(HomeLayout.personWidth, HomeLayout.personHeight)
                        .clip(shape)
                        .background(t.colors.photoPlaceholder)
                        .clickable(role = Role.Button) { actions.onPerson(item) }
                        .semantics(mergeDescendants = true) { contentDescription = name },
                ) {
                    PhotoImage(card.photos.firstOrNull(), null, Modifier.fillMaxSize(), alignment = AvatarFocus)
                    PhotoScrimBottom(Modifier.align(Alignment.BottomCenter).fillMaxHeight(0.5f))
                    Text(
                        name,
                        style = t.type.chipStrong,
                        color = t.colors.onPhoto,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.align(Alignment.BottomStart).padding(Space.md).clearAndSetSemantics {},
                    )
                }
            }
        }
    }
}

private const val SHELF = 10

/**
 * Two buttons side by side, each half the width, while both labels fit
 * their half; one under the other when one would not (large text): a label
 * is never cut short.
 */
@Composable
private fun TwoButtons(first: @Composable () -> Unit, second: @Composable () -> Unit) {
    val gap = HomeLayout.tileGap
    Layout(content = { first(); second() }, modifier = Modifier.fillMaxWidth()) { measurables, constraints ->
        val gapPx = gap.roundToPx()
        val width = constraints.maxWidth
        val half = (width - gapPx) / 2
        val sideBySide = measurables.all { it.maxIntrinsicWidth(Constraints.Infinity) <= half }
        if (sideBySide) {
            val placed = measurables.map { it.measure(Constraints.fixedWidth(half)) }
            val height = placed.maxOf { it.height }
            layout(width, height) {
                placed[0].placeRelative(0, (height - placed[0].height) / 2)
                placed[1].placeRelative(half + gapPx, (height - placed[1].height) / 2)
            }
        } else {
            val placed = measurables.map { it.measure(Constraints.fixedWidth(width)) }
            layout(width, placed.sumOf { it.height } + gapPx) {
                placed[0].placeRelative(0, 0)
                placed[1].placeRelative(0, placed[0].height + gapPx)
            }
        }
    }
}

/** Completion with the one step that adds the most («یه قدم تا …») and why it matters, until it is complete; and the invites. */
@Composable
private fun Rows(completeness: Int, step: String?, actions: HomeActions) {
    val t = AppTheme.template
    val percent = completeness.coerceIn(0, 100)
    val language = screenLanguage()
    if (percent == 100 && actions.onInvite == null) return
    SettingsGroup(Modifier.padding(horizontal = Space.gutter)) {
        if (percent < 100) {
            SettingsRow(
                brandString(R.string.me_complete),
                icon = AppIcons.Sparkle,
                value = Numerals.percent(percent, language),
                subtitle = step,
                minHeight = HomeLayout.row,
                below = {
                    Spacer(Modifier.height(Space.sm))
                    ProgressBar(percent / 100f)
                    Text(brandString(R.string.me_complete_why), style = t.type.bodySm, color = t.colors.text3, modifier = Modifier.padding(top = HomeLayout.whyTop))
                },
                onClick = actions.onEdit,
            )
        }
        actions.onInvite?.let { invite ->
            SettingsRow(brandString(R.string.invite_row), icon = AppIcons.People, divider = percent < 100, minHeight = HomeLayout.row, onClick = invite)
        }
    }
}

/**
 * The store: the subscription as one large card
 * (the plan and its date to someone who has one; an offer to someone who
 * does not), and under it what is left of the messages, the boosts and the
 * super likes, each a way to more. Nothing is said until the entitlements
 * are read: a paying account never sees «رایگان» on the way.
 */
@Composable
private fun Store(entitlements: Entitlements?, planNames: Map<String, String>, boostMinutes: Int?, actions: HomeActions) {
    val t = AppTheme.template
    val c = t.colors
    val language = screenLanguage()
    val shape = RoundedCornerShape(t.radii.card)
    val paid = entitlements?.let { PlanKey.isPaid(it.plan) } == true
    val line = if (paid) planDateLine(entitlements) else brandString(R.string.me_store_line).takeIf { entitlements != null }
    Column(Modifier.fillMaxWidth().padding(horizontal = Space.gutter), verticalArrangement = Arrangement.spacedBy(HomeLayout.tileGap)) {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .background(t.paints.moneyFill)
                .clickable(role = Role.Button, onClick = actions.onPlan)
                .heightIn(min = HomeLayout.planCard)
                .padding(Space.lgx)
                .semantics(mergeDescendants = true) {},
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            Column(Modifier.weight(1f)) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), itemVerticalAlignment = Alignment.CenterVertically) {
                    Text(brandString(R.string.me_plan), style = t.type.h2, color = c.onLike)
                    planValue(entitlements, planNames)?.let { Text(it, style = t.type.label, color = c.onLike) }
                }
                if (line != null) Text(line, style = t.type.bodySm, color = c.onLike, modifier = Modifier.padding(top = Space.xs))
            }
            if (paid || entitlements == null) {
                Icon(AppIcons.ChevronEnd, contentDescription = null, tint = c.onLike, modifier = Modifier.size(HomeLayout.chevron))
            } else {
                Text(
                    brandString(R.string.me_store_see),
                    style = t.type.chipStrong,
                    color = c.like,
                    maxLines = 1,
                    modifier = Modifier.background(c.onLike, CircleShape).padding(horizontal = Space.lg, vertical = Space.sm),
                )
            }
        }
        val unlimited = brandString(R.string.me_unlimited)
        val said: (Int?) -> String = { it?.let { n -> Numerals.format(n, language) } ?: unlimited }
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(HomeLayout.tileGap)) {
            StoreTile(AppIcons.Message, brandString(R.string.me_store_messages), entitlements?.let { said(it.messagesLeft()) }, actions.onMessages)
            StoreTile(
                AppIcons.Bolt,
                brandString(R.string.ui_boost),
                boostMinutes?.let { brandString(R.string.me_boost_minutes, Numerals.format(it, language)) } ?: entitlements?.let { said(it.boostsLeft()) },
                actions.onBoost,
            )
            StoreTile(AppIcons.Star, brandString(R.string.deck_action_superlike), entitlements?.let { said(it.superlikesLeft()) }, actions.onSuperlikes)
        }
    }
}

@Composable
private fun RowScope.StoreTile(icon: ImageVector, label: String, left: String?, onClick: () -> Unit) {
    val t = AppTheme.template
    Column(
        Modifier
            .weight(1f)
            .fillMaxHeight()
            .clip(RoundedCornerShape(t.radii.card))
            .background(t.colors.surface2)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = Space.sm, vertical = Space.md)
            .semantics(mergeDescendants = true) {},
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.xs),
    ) {
        Icon(icon, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(HomeLayout.tileIcon))
        // The number's place is kept while it is not known, so the tile does not grow under a finger.
        Text(left.orEmpty(), style = t.type.h3, color = t.colors.text, textAlign = TextAlign.Center, minLines = 1)
        Text(label, style = t.type.bodySm, color = t.colors.text2, textAlign = TextAlign.Center)
    }
}

/** The plan's name, «رایگان» on the free plan, nothing while the entitlements are not read yet. */
@Composable
internal fun planValue(entitlements: Entitlements?, planNames: Map<String, String>): String? {
    entitlements ?: return null
    val plan = entitlements.plan.takeIf(PlanKey::isPaid)
    return plan?.let { planName(it, planNames) } ?: brandString(R.string.me_free)
}

/**
 * Under a paid plan with an end: «تمدید خودکار در ۲۲ دی» while it renews,
 * «پایان در ۲۲ دی» once it will not (a cancelled subscription, a grant);
 * nothing for the free plan or a plan without an end.
 */
@Composable
internal fun planDateLine(entitlements: Entitlements?): String? {
    val e = entitlements ?: return null
    val ends = e.planExpiresAt?.takeIf { PlanKey.isPaid(e.plan) } ?: return null
    val clock = rememberChatClock()
    val today = rememberToday(rememberMinuteNow())
    val day = clock.day(clock.date(ends), today)
    return brandString(if (e.autoRenew == true) R.string.me_plan_renews else R.string.me_plan_ends, day)
}

/** Home's layout. */
private object HomeLayout {
    val gap = 14.dp
    val tileGap = 10.dp
    val card = 320.dp
    /** Room over the name for the completion chip, when large text fills the card. */
    val cardTop = 72.dp
    /** The photo's subject sits near its top. */
    val focus = BiasAlignment(0f, -0.7f)
    const val SCRIM = 0.62f
    val button = 44.dp
    val buttonIcon = 18.dp
    val icon = 24.dp
    val face = 32.dp
    val allEnd = 8.dp
    val personWidth = 124.dp
    val personHeight = 164.dp
    val row = 58.dp
    val planCard = 96.dp
    val chevron = 20.dp
    val tileIcon = 24.dp
    /** Between the completion bar and the line under it. */
    val whyTop = 6.dp
}
