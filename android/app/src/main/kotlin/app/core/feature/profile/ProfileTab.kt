package app.core.feature.profile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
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
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.onboarding.stepErrorText
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.planName
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.Catalog
import app.core.model.Entitlements
import app.core.model.FieldDef
import app.core.model.Me
import app.core.model.PlanKey
import app.core.model.RealtimeEvent
import app.core.model.WalletItem
import app.core.ui.components.AppIconButton
import app.core.ui.components.Avatar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.closerFace
import app.core.ui.components.EmptyState
import app.core.ui.components.IconButtonKind
import app.core.ui.components.NameLine
import app.core.ui.components.PhotoScrimTop
import app.core.ui.components.PrimaryButton
import app.core.ui.components.ProgressBar
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.components.skeleton
import app.core.ui.components.tabTopInsets
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.HeroStyle
import app.core.ui.theme.Space
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.launch

/**
 * One's own profile (m16), over the tabs: the account as its holder sees it, by the
 * template's hero switch. Bleed (neon): the main photo as a 420 dp header
 * under the status bar with the top scrim, fading into the page, the glass
 * settings button at the top end, the name in `--type-h1` at 384 dp. Framed
 * (white): «پروفایل» with the settings icon at its end, a 112 dp round
 * photo in the middle, the name and the line centred, nothing fading.
 *
 * Then «ویرایش پروفایل» (primary) and «پیش‌نمایش» (secondary) side by
 * side, the store ([Store]: the subscription, and what is left of the
 * messages, the boosts and the super likes), and one group: completion (a
 * thin bar and the percentage) and the invites. Nothing else: no task list,
 * no icons on rows. Face verification has its row once there is a
 * flow to open from it (the badge after the name shows a verified account).
 *
 * Settings stays reachable whatever `GET /v1/me` answers: while it loads and
 * when it fails, the header keeps its settings button (signing out and
 * deleting the account live there).
 */
@Composable
fun ProfileRoute(onBack: () -> Unit, onOpenSettings: () -> Unit, onOpenEdit: () -> Unit, onOpenInvite: () -> Unit) {
    val graph = LocalAppGraph.current
    val paywall = LocalPaywall.current
    val model: OwnProfileModel = viewModel(factory = viewModelFactory { initializer { OwnProfileModel(graph.api, graph.api::cachedMe) } })
    val state by model.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    val entitlements by graph.entitlements.entitlements.collectAsStateWithLifecycle()
    // Each time the page comes into view (back from editing, too): the read is revalidated, so it is cheap.
    LaunchedEffect(Unit) { model.refresh() }
    // A photo or a text the team decided on shows its new state at once; so does what changed while the app was away.
    LaunchedEffect(model) { graph.realtime.events.filterIsInstance<RealtimeEvent.ProfileModerated>().collect { model.refresh() } }
    val scope = rememberCoroutineScope()
    // The store's counts too: what was sent since, a new day's messages, a purchase elsewhere.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        model.refresh()
        scope.launch { graph.entitlements.refresh() }
    }
    var preview by rememberSaveable { mutableStateOf(false) }

    val me = state.me
    BoostHost(Modifier.background(AppTheme.template.colors.bg)) { boost ->
        val actions = MyProfileActions(
            onSettings = onOpenSettings,
            onEdit = onOpenEdit,
            onPreview = { preview = true },
            onPlan = { paywall.plans(PaywallEntry.GENERAL) },
            onMessages = { paywall.packs(WalletItem.Dm, PaywallEntry.MESSAGES) },
            onBoost = boost.ask,
            onSuperlikes = { paywall.packs(WalletItem.Superlike, PaywallEntry.GENERAL) },
            onInvite = onOpenInvite.takeIf { config?.referral?.enabled == true },
            onBack = onBack,
        )
        when {
            me?.profile != null -> MyProfile(me, entitlements, config?.planNames.orEmpty(), actions, fields = config?.catalog?.fields.orEmpty(), boostMinutes = boost.minutesLeft)
            state.loading -> MyProfileSkeleton(onBack, onOpenSettings)
            else -> MyProfileFailed(stepErrorText(state.error) ?: brandString(R.string.error_generic), onRetry = model::refresh, onOpenSettings = onOpenSettings, onBack = onBack)
        }
    }

    val profile = me?.profile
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

/** What the page's buttons and rows do. */
class MyProfileActions(
    val onSettings: () -> Unit,
    val onEdit: () -> Unit,
    val onPreview: () -> Unit,
    val onPlan: () -> Unit,
    val onMessages: () -> Unit,
    val onBoost: () -> Unit,
    val onSuperlikes: () -> Unit,
    /** Invite friends; null while invites are off. */
    val onInvite: (() -> Unit)? = null,
    val onBack: (() -> Unit)? = null,
)

/**
 * The page drawn from [me] (its profile is there), [entitlements] and the plans' names: see [ProfileRoute].
 * [fields] are the catalogue's, for the completeness row's next step.
 */
@Composable
fun MyProfile(me: Me, entitlements: Entitlements?, planNames: Map<String, String>, actions: MyProfileActions, fields: List<FieldDef> = emptyList(), boostMinutes: Int? = null) {
    val t = AppTheme.template
    val profile = me.profile ?: return
    val language = screenLanguage()
    val separator = brandString(R.string.profile_list_separator)
    val city = profile.city?.name ?: me.location?.city?.name
    val meta = listOfNotNull(city, profile.job?.takeIf { it.isNotBlank() }).joinToString(separator)
    val age = profile.age?.let { Numerals.format(it, language) }
    val bleed = t.switches.hero == HeroStyle.Bleed
    val statusTop = maxOf(WindowInsets.statusBars.asPaddingValues().calculateTopPadding(), MeLayout.statusBar)
    val extra = statusTop - MeLayout.statusBar

    // The glass button sits over the photo at the top end: TalkBack reaches it first, as the eye does.
    Box(Modifier.fillMaxSize().semantics { isTraversalGroup = true }) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            if (bleed) {
                Box(Modifier.fillMaxWidth()) {
                    Box(Modifier.fillMaxWidth().height(MeLayout.headerHeight + extra)) {
                        val photo = profile.mainPhoto
                        if (photo != null) {
                            OwnPhotoImage(photo, Modifier.fillMaxSize(), alignment = MeLayout.headerFocus)
                        } else {
                            Box(Modifier.fillMaxSize().background(t.colors.photoPlaceholder))
                        }
                        PhotoScrimTop()
                        Box(
                            Modifier
                                .align(Alignment.BottomCenter)
                                .fillMaxWidth()
                                .height(MeLayout.headerFade)
                                .background(t.paints.headerFade),
                        )
                    }
                    Identity(
                        name = profile.name,
                        age = age,
                        verified = profile.verified,
                        meta = meta,
                        centred = false,
                        actions = actions,
                        modifier = Modifier.padding(top = MeLayout.nameTopBleed + extra),
                    )
                }
                Spacer(Modifier.height(MeLayout.rowsGapBleed))
            } else {
                Column(Modifier.fillMaxWidth().tabTopInsets()) {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(start = if (actions.onBack != null) MeLayout.backStart else Space.gutter, end = MeLayout.headerEnd, top = MeLayout.titleTop)
                            .heightIn(min = MeLayout.titleHeight),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        actions.onBack?.let { AppIconButton(AppIcons.Back, brandString(R.string.ui_back), it) }
                        Text(
                            brandString(R.string.tab_profile),
                            style = t.type.h1,
                            color = t.colors.text,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f).semantics { heading() },
                        )
                        AppIconButton(AppIcons.Settings, brandString(R.string.settings_title), actions.onSettings)
                    }
                    Spacer(Modifier.height(MeLayout.avatarTop))
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                        val photo = profile.mainPhoto
                        Avatar(MeLayout.avatar, photo = photo?.let { { OwnPhotoImage(it, Modifier.fillMaxSize().closerFace(), alignment = AvatarFocus) } })
                    }
                    Identity(
                        name = profile.name,
                        age = age,
                        verified = profile.verified,
                        meta = meta,
                        centred = true,
                        actions = actions,
                        modifier = Modifier.padding(top = MeLayout.nameTopFramed),
                    )
                }
                Spacer(Modifier.height(MeLayout.rowsGapFramed))
            }
            Store(entitlements, planNames, boostMinutes, actions)
            Spacer(Modifier.height(MeLayout.storeBottom))
            Rows(profile.completeness, nextStepText(profile.completeness, nextStep(profile, fields)), actions)
            Spacer(Modifier.height(Space.lg + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()))
        }
        if (bleed) {
            AppIconButton(
                AppIcons.Settings,
                brandString(R.string.settings_title),
                actions.onSettings,
                kind = IconButtonKind.Glass,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(top = statusTop + MeLayout.titleTop, end = MeLayout.glassEnd)
                    .semantics { traversalIndex = -1f },
            )
            actions.onBack?.let { back ->
                AppIconButton(
                    AppIcons.Back,
                    brandString(R.string.ui_back),
                    back,
                    kind = IconButtonKind.Glass,
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(top = statusTop + MeLayout.titleTop, start = MeLayout.glassEnd)
                        .semantics { traversalIndex = -2f },
                )
            }
        }
    }
}

/** Name, age and badge; the city and the job; the two buttons. */
@Composable
private fun Identity(
    name: String,
    age: String?,
    verified: Boolean,
    meta: String,
    centred: Boolean,
    actions: MyProfileActions,
    modifier: Modifier = Modifier,
) {
    val t = AppTheme.template
    Column(
        modifier.fillMaxWidth().padding(horizontal = Space.gutter),
        horizontalAlignment = if (centred) Alignment.CenterHorizontally else Alignment.Start,
    ) {
        NameLine(name, age, verified = verified, onPhoto = false)
        if (meta.isNotBlank()) {
            Text(
                meta,
                style = t.type.body,
                color = t.colors.text2,
                textAlign = if (centred) TextAlign.Center else TextAlign.Start,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(Modifier.height(MeLayout.buttonsTop))
        TwoButtons(
            first = { PrimaryButton(brandString(R.string.me_edit), actions.onEdit, medium = true) },
            second = { SecondaryButton(brandString(R.string.me_preview), actions.onPreview, medium = true) },
        )
    }
}

/**
 * Two buttons side by side, each half the width, while both labels fit
 * their half; one under the other when one would not (large text): a label
 * is never cut short.
 */
@Composable
private fun TwoButtons(first: @Composable () -> Unit, second: @Composable () -> Unit) {
    val gap = MeLayout.buttonGap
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

/**
 * Completion (with the one step that adds the most, «یه قدم تا …», until
 * 100) and the invites. Under the completion bar, until 100, one line on
 * why completion matters.
 */
@Composable
private fun Rows(completeness: Int, step: String?, actions: MyProfileActions) {
    val t = AppTheme.template
    val language = screenLanguage()
    SettingsGroup(Modifier.padding(horizontal = Space.gutter)) {
        val percent = completeness.coerceIn(0, 100)
        SettingsRow(
            brandString(R.string.me_complete),
            value = Numerals.percent(percent, language),
            subtitle = step,
            minHeight = MeLayout.row,
            below = {
                Spacer(Modifier.height(MeLayout.barTop))
                ProgressBar(percent / 100f)
                if (percent < 100) {
                    Text(
                        brandString(R.string.me_complete_why),
                        style = t.type.bodySm,
                        color = t.colors.text3,
                        modifier = Modifier.padding(top = MeLayout.whyTop),
                    )
                }
            },
            onClick = actions.onEdit,
        )
        actions.onInvite?.let { invite ->
            SettingsRow(
                brandString(R.string.invite_row),
                divider = true,
                minHeight = MeLayout.row,
                onClick = invite,
            )
        }
    }
}

/**
 * The store at the top of the profile: the subscription as one large card
 * (the plan and its date to someone who has one; an offer to someone who
 * does not), and under it what is left of the messages, the boosts and the
 * super likes, each a way to more. Nothing is said until the entitlements
 * are read: a paying account never sees «رایگان» on the way.
 */
@Composable
private fun Store(entitlements: Entitlements?, planNames: Map<String, String>, boostMinutes: Int?, actions: MyProfileActions) {
    val t = AppTheme.template
    val c = t.colors
    val language = screenLanguage()
    val shape = RoundedCornerShape(t.radii.card)
    val paid = entitlements?.let { PlanKey.isPaid(it.plan) } == true
    val line = if (paid) planDateLine(entitlements) else brandString(R.string.me_store_line).takeIf { entitlements != null }
    Column(Modifier.fillMaxWidth().padding(horizontal = Space.gutter), verticalArrangement = Arrangement.spacedBy(MeLayout.buttonGap)) {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .background(t.paints.likeFill)
                .clickable(role = Role.Button, onClick = actions.onPlan)
                .heightIn(min = MeLayout.planCard)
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
                Icon(AppIcons.ChevronEnd, contentDescription = null, tint = c.onLike, modifier = Modifier.size(MeLayout.chevron))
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
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(MeLayout.buttonGap)) {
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
        Icon(icon, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(MeLayout.tileIcon))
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

/** The header row while there is no profile to draw (loading, failed): the way back, and the settings button at its end. */
@Composable
private fun SettingsHeader(onBack: (() -> Unit)?, onOpenSettings: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(start = MeLayout.backStart, end = MeLayout.headerEnd, top = MeLayout.titleTop)
            .heightIn(min = MeLayout.titleHeight),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) AppIconButton(AppIcons.Back, brandString(R.string.ui_back), onBack)
        Spacer(Modifier.weight(1f))
        AppIconButton(AppIcons.Settings, brandString(R.string.settings_title), onOpenSettings)
    }
}

/** The account could not be read: why, «دوباره امتحان کن», and the settings button where it always is. */
@Composable
internal fun MyProfileFailed(text: String, onRetry: () -> Unit, onOpenSettings: () -> Unit, onBack: (() -> Unit)? = null) {
    Column(Modifier.fillMaxSize().tabTopInsets()) {
        SettingsHeader(onBack, onOpenSettings)
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
            EmptyState(title = text, action = brandString(R.string.action_try_again), onAction = onRetry)
        }
    }
}

/** While the first read is on its way: the frame with grey blocks where the name and the rows go. */
@Composable
private fun MyProfileSkeleton(onBack: () -> Unit, onOpenSettings: () -> Unit) {
    val t = AppTheme.template
    Column(Modifier.fillMaxSize().tabTopInsets()) {
        SettingsHeader(onBack, onOpenSettings)
        Column(Modifier.fillMaxWidth().padding(horizontal = Space.gutter)) {
            Spacer(Modifier.height(MeLayout.avatarTop))
            Box(Modifier.align(Alignment.CenterHorizontally).size(MeLayout.avatar).clip(CircleShape).skeleton(CircleShape))
            Spacer(Modifier.height(MeLayout.nameTopFramed))
            Box(Modifier.align(Alignment.CenterHorizontally).size(MeLayout.skeletonNameWidth, MeLayout.skeletonNameHeight).skeleton(CircleShape))
            Spacer(Modifier.height(MeLayout.skeletonRowsTop))
            Box(Modifier.fillMaxWidth().height(MeLayout.row * 3).skeleton(RoundedCornerShape(t.radii.card)))
        }
    }
}

/** The design's own profile (dp from the screen's top on a phone with a 32 dp status bar). */
private object MeLayout {
    val statusBar: Dp = 32.dp
    val headerHeight: Dp = 420.dp
    val headerFade: Dp = 150.dp
    /** The photo's subject sits near its top (`50% 8%`). */
    val headerFocus = BiasAlignment(0f, -0.84f)
    val nameTopBleed: Dp = 384.dp
    val glassEnd: Dp = 12.dp
    val titleTop: Dp = 12.dp
    val titleHeight: Dp = 52.dp
    val headerEnd: Dp = 8.dp
    val avatarTop: Dp = 12.dp
    val avatar: Dp = 112.dp
    val nameTopFramed: Dp = 16.dp
    val buttonsTop: Dp = 18.dp
    val buttonGap: Dp = 10.dp
    val rowsGapBleed: Dp = 24.dp
    val rowsGapFramed: Dp = 22.dp
    val row: Dp = 58.dp
    val backStart: Dp = 4.dp
    val storeBottom: Dp = 16.dp
    val planCard: Dp = 96.dp
    val chevron: Dp = 20.dp
    val tileIcon: Dp = 24.dp
    val barTop: Dp = 8.dp
    /** Between the completion bar and the line under it. */
    val whyTop: Dp = 6.dp
    val skeletonNameWidth: Dp = 140.dp
    val skeletonNameHeight: Dp = 22.dp
    /** The name line, the meta line and the buttons a skeleton stands in for. */
    val skeletonRowsTop: Dp = 82.dp
}
