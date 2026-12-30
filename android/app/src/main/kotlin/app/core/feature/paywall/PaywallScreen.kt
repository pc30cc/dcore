package app.core.feature.paywall

import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.IntState
import androidx.compose.runtime.MutableIntState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import app.core.R
import app.core.billing.Catalogue
import app.core.billing.PlanGroup
import app.core.billing.PurchaseFailure
import app.core.billing.PurchaseStep
import app.core.billing.storePlan
import app.core.feature.auth.AuthInsets
import app.core.feature.auth.authSideInsets
import app.core.feature.auth.screenLanguage
import app.core.feature.card.isolate
import app.core.feature.card.messagesOffered
import app.core.i18n.AppLanguage
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.model.BillingPeriod
import app.core.model.PurchaseKind
import app.core.store.Store
import app.core.ui.components.BenefitList
import app.core.ui.components.PeriodChooser
import app.core.ui.components.PeriodOption
import app.core.ui.components.PlanSelector
import app.core.ui.components.PrimaryButton
import app.core.ui.components.SecondaryButton
import app.core.ui.components.TABS_MOST
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.largestFit
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Space
import app.core.ui.theme.outerShadow
import kotlin.math.roundToInt
import app.core.ui.components.PlanOption as PlanChoice

/** What the paywall and the packs sheet can be asked to do. */
interface StoreActions {
    fun close()
    fun selectPlan(plan: String)
    fun select(key: String)
    fun selectItem(item: app.core.model.WalletItem)
    fun selectPack(key: String)
    fun buy(key: String)
    fun restore()
    fun retry()

    /** The held-elsewhere line: read the entitlements and the store's list again. */
    fun checkAgain()
    fun stepShown()
    fun manage()
    fun openLink(url: String)
    fun installStore()
    fun openStore()
}

/** The links under the purchase button, from the config (else the build's). */
data class PaywallLinks(val termsUrl: String, val privacyUrl: String)

/** The paywall on the design's phone (dp). */
internal object PaywallLayout {
    /** The hero is never lower than this under the status bar, and on a tablet never higher than [heroMost]. */
    val heroLeast = 150.dp
    val heroMost = 460.dp
    val content = 560.dp

    /** A shorter window, or larger text, sends the links to the end of the page. */
    val linksPinnedFrom = 700.dp

    /** The same where the line under the button has an action of its own. */
    val linksPinnedWithAction = 810.dp

    val dockTopAlone = 20.dp
    val dockFade = 22.dp
    val underButton = 8.dp

    /** A text action's own padding, both sides. */
    val lineActionSides = 24.dp
    val linkGap = 8.dp
    val bottom = 14.dp

    val closeRow = 56.dp
    val closeInset = 8.dp
    val close = 48.dp
    val closeDisc = 40.dp
    val closeIcon = 22.dp

    val skeletonTile = 32.dp
    val skeletonLine = 14.dp
    val skeletonTabs = 52.dp
}

/**
 * How close the page draws its parts, so a phone shows all of them at once:
 * its [top] and [bottom] (where the chosen period's glow ends), the [gap]
 * between them, and how many [lines] of what a plan gives, each so tall
 * ([line]).
 */
private enum class PageFit(val top: Dp, val gap: Dp, val bottom: Dp, val line: Dp, val lines: Int) {
    Roomy(20.dp, 16.dp, 20.dp, 44.dp, MAX_BENEFITS),
    Close(20.dp, 16.dp, 20.dp, 40.dp, MAX_BENEFITS),
    Tight(16.dp, 12.dp, 16.dp, 36.dp, MAX_BENEFITS - 1),
    ;

    companion object {
        /** By the [height] of the window; with [large] text a line fewer is sooner. */
        fun of(height: Dp, large: Boolean): PageFit = when {
            height >= 820.dp -> Roomy
            large || height < 700.dp -> Tight
            else -> Close
        }
    }
}

/**
 * The paywall: a festive head that says why the person is here, then on a
 * page that lies over its edge the plans in their own colours, what the
 * chosen one gives (what they came for first), and its periods with the
 * store's prices. The button with the price on it, one store line and the
 * links stay at the bottom of the screen while the page scrolls. Every step
 * of a purchase, and a restore's answer, is said on the one line under the
 * button; when the catalogue cannot be shown, what happened is the page's
 * only title, with its one action. A purchase confirmed is a page of its own
 * ([PaywallDone]), whose button leads to what was paid for ([go]).
 */
@Composable
fun PaywallScreen(
    state: StoreUiState,
    entry: PaywallEntry,
    store: Store,
    planNames: Map<String, String>,
    links: PaywallLinks,
    actions: StoreActions,
    modifier: Modifier = Modifier,
    likes: Int? = null,
    go: (PaywallGoal) -> Unit = {},
) {
    Box(modifier.fillMaxSize().background(AppTheme.template.colors.bg)) {
        val step = state.step
        Crossfade(
            targetState = (step as? PurchaseStep.Done)?.takeIf { it.kind == PurchaseKind.Subscription },
            animationSpec = tween(fadeMillis(), easing = Motion.Standard),
            label = "paid",
        ) { paid ->
            if (paid != null) PaywallDone(state, paid, entry, planNames, actions, go) else Offer(state, entry, likes, store, planNames, links, actions)
        }
    }
}

/** Why there is nothing to buy, and the one thing that helps. */
internal class Stop(val message: String, val action: String, val onAction: () -> Unit)

/** What keeps an offer from being shown; null while it is read and when it [sells] something. [nothing] is what is said where this store has none of it. */
@Composable
internal fun stopOf(state: StoreUiState, sells: Boolean, @StringRes nothing: Int, storeName: String, actions: StoreActions): Stop? {
    val again = brandString(R.string.action_try_again)
    return when (val load = state.load) {
        StoreLoad.Loading -> null
        is StoreLoad.Unavailable -> {
            val message = brandString(load.reason.message(), storeName)
            when (load.reason) {
                PurchaseFailure.STORE_MISSING -> Stop(message, brandString(R.string.paywall_store_missing_action, storeName), actions::installStore)
                PurchaseFailure.STORE_NOT_READY -> Stop(message, brandString(R.string.paywall_store_not_ready_action, storeName), actions::openStore)
                else -> Stop(message, again, actions::retry)
            }
        }
        StoreLoad.Offline -> Stop(brandString(R.string.error_offline), again, actions::retry)
        StoreLoad.Failed -> Stop(brandString(R.string.error_generic), again, actions::retry)
        is StoreLoad.Ready -> if (sells) null else Stop(brandString(nothing), again, actions::retry)
    }
}

/** The offer in its state: loading, the plans, or why there are none. One head for all of them, so it never starts again. */
@Composable
private fun Offer(
    state: StoreUiState,
    entry: PaywallEntry,
    likes: Int?,
    store: Store,
    planNames: Map<String, String>,
    links: PaywallLinks,
    actions: StoreActions,
) {
    val language = screenLanguage()
    val storeName = brandString(R.string.store_name)
    val catalogue = state.catalogue
    val group = catalogue?.let { shownPlan(it, state) }
    val looks = remember(catalogue) { planLooks(catalogue?.plans.orEmpty()) }
    val look = group?.let { looks[it.plan] } ?: OfferLook.Crown
    val stop = stopOf(state, group != null, R.string.paywall_none, storeName, actions)
    // A plan of this store keeps its way to the store's page on a page that cannot show the plans too.
    val storePlan = state.entitlements?.storePlan(store) == true
    val density = LocalDensity.current
    val top = with(density) { WindowInsets.statusBars.union(WindowInsets(top = AuthInsets.statusBar)).getTop(density).toDp() }
    val scroll = rememberScrollState()
    val heroHeight = remember { mutableIntStateOf(0) }
    // 1: with nothing to show on it, the page of the plans has gone down and left the head the whole room.
    val sunk = animateFloatAsState(if (stop != null) 1f else 0f, if (LocalReducedMotion.current) snap() else tween(Motion.LONG_MS, easing = Motion.Standard), label = "sunk")
    val paged by remember { derivedStateOf { sunk.value < 1f } }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val large = density.fontScale >= LARGE_TEXT
        val fit = PageFit.of(maxHeight, large)
        val linksPinned = stop != null || (!large && maxHeight >= if (state.asksUnderTheButton) PaywallLayout.linksPinnedWithAction else PaywallLayout.linksPinnedFrom)
        PaywallFrame(
            scroll = scroll,
            heroHeight = heroHeight,
            least = top + PaywallLayout.heroLeast,
            sunk = sunk::value,
            hero = {
                PaywallHero(if (stop != null) Headline(stop.message, null) else headline(entry, likes, language), top, scroll::value) { HeroScene(entry, look, it) }
            },
            page = if (stop != null && !paged) {
                null
            } else {
                {
                    Page(fit) {
                        Reveal(group != null, shapes = { LoadingPlans(fit, language) }) {
                            if (group != null) Plans(state, catalogue, group, looks, planNames, entry, language, fit, actions)
                        }
                        if (!linksPinned) LinksRow(state, links, actions, Modifier.padding(top = Space.sm))
                    }
                }
            },
            dock = {
                Dock(alone = stop != null, sunk = sunk::value, more = { scroll.maxValue - scroll.value }) {
                    if (stop != null) {
                        PrimaryButton(stop.action, stop.onAction, Modifier.rises(0))
                        Spacer(Modifier.height(PaywallLayout.underButton))
                        StatusLine(state, storeName, actions, fallback = null, plans = true, manage = storePlan)
                    } else {
                        Purchase(state, group, storePlan, storeName, language, actions)
                    }
                    if (linksPinned) LinksRow(state, links, actions)
                }
            },
        )
        CloseBar(scroll, heroHeight, top, actions::close)
    }
}

/**
 * The head and the page scroll together over the [dock], which stays. The
 * head takes the room the page leaves ([least] at least), so on most phones
 * nothing has to scroll. As the [page] goes down behind the dock ([sunk], 0
 * to 1; then there is none) the head takes its room too, and the dock comes
 * to lie over its lower edge. [heroHeight] is told how tall it came out.
 */
@Composable
private fun PaywallFrame(scroll: ScrollState, heroHeight: MutableIntState, least: Dp, sunk: () -> Float, hero: @Composable () -> Unit, page: (@Composable () -> Unit)?, dock: @Composable () -> Unit) {
    Layout(
        contents = listOf(
            {
                Layout(contents = listOf(hero, page ?: {}), modifier = Modifier.verticalScroll(scroll)) { (heads, pages), constraints ->
                    val width = constraints.maxWidth
                    // The scroll gives its own height as the least one.
                    val room = constraints.minHeight
                    val below = pages.firstOrNull()?.measure(Constraints.fixedWidth(width))
                    val up = 1f - sunk()
                    val shown = ((below?.height ?: 0) * up).roundToInt()
                    // The head is behind the page's round corners all the way down.
                    val overlap = if (below == null) 0 else HERO_OVERLAP.roundToPx()
                    val most = lerp(room, maxOf(PaywallLayout.heroMost.roundToPx(), least.roundToPx()), up)
                    val head = heads.first().measure(Constraints(width, width, minHeight = minOf(room, room - shown + overlap).coerceIn(minOf(least.roundToPx(), most), most)))
                    heroHeight.intValue = head.height
                    layout(width, maxOf(room, head.height - overlap + shown)) {
                        head.place(0, 0)
                        below?.place(0, head.height - overlap)
                    }
                }
            },
            dock,
        ),
        modifier = Modifier.fillMaxSize(),
    ) { (scrolled, docks), constraints ->
        val width = constraints.maxWidth
        val height = constraints.maxHeight
        val docked = docks.first().measure(Constraints(width, width, maxHeight = height))
        val overlap = (HERO_OVERLAP.toPx() * sunk()).roundToInt()
        val view = scrolled.first().measure(Constraints.fixed(width, (height - docked.height + overlap).coerceAtLeast(0)))
        layout(width, height) {
            view.place(0, 0)
            docked.place(0, height - docked.height)
        }
    }
}

/** The ground of what lies over the head: the page's colour, round at its top, with a soft shade of its own. */
@Composable
private fun Modifier.overHero(): Modifier {
    return outerShadow(OVER_SHAPE, OVER_SHADOW).background(AppTheme.template.colors.bg, OVER_SHAPE)
}

/** The page over the head's lower edge. A plan with more to choose from makes it taller in one soft move, and the head gives way with it. */
@Composable
private fun Page(fit: PageFit, content: @Composable ColumnScope.() -> Unit) {
    Box(Modifier.fillMaxWidth().overHero(), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = PaywallLayout.content).fillMaxWidth().animateContentSize(growth()).authSideInsets().padding(top = fit.top, bottom = fit.bottom), content = content)
    }
}

/** How a part of an offer takes the height of what it now says: in one soft move, or at once with reduced motion. */
@Composable
internal fun growth(): FiniteAnimationSpec<IntSize> = if (LocalReducedMotion.current) snap() else tween(Motion.MEDIUM_MS, easing = Motion.EmphasizedDecelerate)

/** How long one part of an offer takes to dissolve into another. */
@Composable
internal fun fadeMillis(): Int = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.MEDIUM_MS

/**
 * What stays at the bottom of the screen: the page fades out over it while
 * there is [more] of it to scroll to (in pixels), and ends whole. As the page
 * goes down behind it ([sunk], 0 to 1) it takes the page's round top and its
 * shade, and then stands [alone] under the head.
 */
@Composable
private fun Dock(alone: Boolean, sunk: () -> Float, more: () -> Int, content: @Composable ColumnScope.() -> Unit) {
    val bg = AppTheme.template.colors.bg
    Box(Modifier.fillMaxWidth().fadesOver(bg, more), contentAlignment = Alignment.TopCenter) {
        Box(
            Modifier
                .matchParentSize()
                .graphicsLayer {
                    alpha = sunk()
                    // The shade is drawn outside this box: a layer of its own would cut it.
                    compositingStrategy = CompositingStrategy.ModulateAlpha
                }
                .outerShadow(OVER_SHAPE, OVER_SHADOW),
        )
        Box(
            Modifier.matchParentSize().drawBehind {
                // Round at the top only: the lower corners are under the end of the window.
                val round = HERO_OVERLAP.toPx() * sunk()
                drawRoundRect(bg, size = Size(size.width, size.height + round), cornerRadius = CornerRadius(round))
            },
        )
        Column(
            Modifier
                .widthIn(max = PaywallLayout.content)
                .fillMaxWidth()
                .authSideInsets()
                .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets(bottom = PaywallLayout.bottom)).only(WindowInsetsSides.Bottom))
                .padding(start = Space.gutter, end = Space.gutter, top = if (alone) PaywallLayout.dockTopAlone else 0.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            content = content,
        )
    }
}

/** What scrolls over this part fades into the [ground] they share while there is [more] of it to scroll to (in pixels), and ends whole. */
internal fun Modifier.fadesOver(ground: Color, more: () -> Int): Modifier = drawWithCache {
    val fade = PaywallLayout.dockFade.toPx()
    val over = Brush.verticalGradient(listOf(ground.copy(alpha = 0f), ground), startY = -fade, endY = 0f)
    onDrawBehind {
        val rest = (more() / fade).coerceIn(0f, 1f)
        if (rest > 0f) drawRect(over, Offset(0f, -fade), Size(size.width, fade), alpha = rest)
    }
}

/**
 * The way out, always in its corner: white glass on the head, and on the
 * page's own ground once the head has scrolled away. The clock above it is
 * white on the head and the template's own on the page.
 */
@Composable
private fun BoxScope.CloseBar(scroll: ScrollState, heroHeight: IntState, top: Dp, onClose: () -> Unit) {
    val t = AppTheme.template
    val density = LocalDensity.current
    val bar = top + PaywallLayout.closeRow
    // 0 on the head, 1 on the page: read while drawing, so a scroll composes nothing.
    val solid: () -> Float = remember(density, bar) {
        val run = with(density) { PaywallLayout.closeRow.toPx() }
        val edge = with(density) { (HERO_OVERLAP + bar).toPx() }
        return@remember { if (heroHeight.intValue == 0) 0f else ((scroll.value - (heroHeight.intValue - edge)) / run).coerceIn(0f, 1f) }
    }
    val onPage by remember(solid) { derivedStateOf { solid() > 0.5f } }
    BarIcons(statusOnDark = !onPage || t.dark, navigationOnDark = t.dark)
    Box(
        Modifier.fillMaxWidth().height(bar).drawBehind {
            val at = solid()
            if (at > 0f) drawRect(t.colors.bg, alpha = at)
        },
    )
    val close = brandString(R.string.paywall_close)
    val icon = rememberVectorPainter(AppIcons.Close)
    Box(
        Modifier
            .align(Alignment.TopStart)
            .authSideInsets()
            .padding(start = PaywallLayout.closeInset, top = top + (PaywallLayout.closeRow - PaywallLayout.close) / 2)
            .size(PaywallLayout.close)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClose)
            .semantics { contentDescription = close }
            .drawBehind {
                val at = solid()
                val r = PaywallLayout.closeDisc.toPx() / 2
                drawCircle(lerp(Color.White.copy(alpha = 0.2f), t.colors.actFill, at), r)
                drawCircle(lerp(Color.White.copy(alpha = 0.42f), t.colors.actLine, at), r - 0.5.dp.toPx(), style = Stroke(1.dp.toPx()))
                val side = PaywallLayout.closeIcon.toPx()
                translate((size.width - side) / 2, (size.height - side) / 2) {
                    with(icon) { draw(Size(side, side), colorFilter = ColorFilter.tint(lerp(Color.White, t.colors.text, at))) }
                }
            },
    )
}

/** The dialog window's own bar icons, each light where its ground is dark. */
@Composable
internal fun BarIcons(statusOnDark: Boolean, navigationOnDark: Boolean) {
    val view = LocalView.current
    SideEffect {
        val window = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).run {
            isAppearanceLightStatusBars = !statusOnDark
            isAppearanceLightNavigationBars = !navigationOnDark
        }
    }
}

/** Whether the line under the button carries an action of its own ([StatusLine]). */
private val StoreUiState.asksUnderTheButton: Boolean
    get() = heldElsewhere || (step as? PurchaseStep.Failed)?.reason.let { it == PurchaseFailure.STORE_MISSING || it == PurchaseFailure.STORE_NOT_READY }

private fun shownPlan(catalogue: Catalogue, state: StoreUiState): PlanGroup? =
    state.plan?.let(catalogue::plan) ?: catalogue.plans.firstOrNull()

/** The plans, what the chosen one gives, and its periods. */
@Composable
private fun Plans(
    state: StoreUiState,
    catalogue: Catalogue,
    group: PlanGroup,
    looks: Map<String, OfferLook>,
    planNames: Map<String, String>,
    entry: PaywallEntry,
    language: AppLanguage,
    fit: PageFit,
    actions: StoreActions,
) {
    val t = AppTheme.template
    val plans = catalogue.plans
    val tones = remember(looks, t) { looks.mapValues { it.value.tone(t.tints) } }
    if (plans.size > 1) {
        PlanSelector(
            plans = plans.map { PlanChoice(it.plan, planName(it.plan, planNames, it.name), looks[it.plan]?.icon, tones[it.plan]) },
            selectedId = group.plan,
            onSelect = actions::selectPlan,
            // Tabs keep to the page's margins; a rail runs off its edges.
            modifier = Modifier.padding(horizontal = if (plans.size <= TABS_MOST) Space.gutter else 0.dp),
            contentPadding = PaddingValues(horizontal = if (plans.size <= TABS_MOST) 0.dp else Space.gutter),
            enabled = !state.busy,
        )
        Spacer(Modifier.height(fit.gap))
    }
    val messages = messagesOffered(state.entitlements)
    val given = plans.associate { it.plan to benefitLines(it, plans, planNames, language, entry.need, fit.lines, messages) }
    val most = given.values.maxOf { it.size }
    AnimatedContent(
        targetState = group.plan,
        transitionSpec = { fadeIn(tween(Motion.SHORT_MS, delayMillis = 40)) togetherWith fadeOut(tween(Motion.INSTANT_MS)) },
        label = "gives",
        modifier = Modifier.padding(horizontal = Space.gutter),
    ) { plan ->
        BenefitList(given[plan].orEmpty(), tint = tones[plan]?.tint ?: t.tints.violet, lines = most, line = fit.line)
    }
    Spacer(Modifier.height(fit.gap))
    PeriodChooser(periodsOf(group, state, language), state.selected, actions::select, Modifier.padding(horizontal = Space.gutter), enabled = !state.busy)
}

/** The periods of [group] with the store's prices: a month's share large, the whole small, and our pick marked. */
@Composable
private fun periodsOf(group: PlanGroup, state: StoreUiState, language: AppLanguage): List<PeriodOption> {
    val currency = brandString(R.string.paywall_currency)
    val current = brandString(R.string.paywall_option_current)
    val total = brandString(R.string.paywall_total)
    val pickLabel = brandString(R.string.paywall_pick)
    val pick = StorePrices.pick(group)?.key
    return group.options.map { option ->
        val months = option.period.months
        val price = StorePrices.display(option.product, language, currency)
        val share = months?.takeIf { it > 1 }?.let { StorePrices.share(option.product, it, language, currency) }
        val shown = share ?: price
        val monthly = months == 1 || share != null
        PeriodOption(
            id = option.key,
            title = periodLabel(option.period, language),
            price = shown.amount,
            unit = when {
                !monthly -> shown.unit.orEmpty()
                shown.unit == null -> brandString(R.string.paywall_month)
                else -> brandString(R.string.paywall_unit_month, shown.unit)
            },
            saving = StorePrices.savingPercent(option, group)?.takeIf { option.key != state.current }?.let { brandString(R.string.paywall_save, Numerals.percent(it, language)) },
            note = current.takeIf { option.key == state.current },
            total = if (share != null) price.full.takeIf { price.unit == null } ?: price.amount else null,
            totalLabel = total,
            tag = pickLabel.takeIf { option.key == pick && option.key != state.current },
        )
    }
}

/** The page's shapes while the catalogue is read, each where its own will stand and as large, so nothing moves when it is there. */
@Composable
private fun LoadingPlans(fit: PageFit, language: AppLanguage) {
    val t = AppTheme.template
    val loading = brandString(R.string.ui_loading)
    Column(Modifier.fillMaxWidth().padding(horizontal = Space.gutter).semantics(mergeDescendants = true) { contentDescription = loading }) {
        Box(Modifier.fillMaxWidth().height(PaywallLayout.skeletonTabs).skeleton(RoundedCornerShape(t.radii.button)))
        Spacer(Modifier.height(fit.gap))
        SKELETON_LINES.take(fit.lines).forEach { share ->
            Row(Modifier.height(fit.line), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
                Box(Modifier.size(PaywallLayout.skeletonTile).skeleton(RoundedCornerShape(11.dp)))
                Box(Modifier.fillMaxWidth(share).height(PaywallLayout.skeletonLine).skeleton(CircleShape))
            }
        }
        Spacer(Modifier.height(fit.gap))
        val period = PeriodOption(
            id = "",
            title = periodLabel(LIKELY_PERIOD, language),
            price = Numerals.format(LIKELY_PRICE, language),
            unit = brandString(R.string.paywall_unit_month, brandString(R.string.paywall_currency)),
            saving = brandString(R.string.paywall_save, Numerals.percent(LIKELY_SAVING, language)),
            total = Numerals.format(LIKELY_TOTAL, language),
            totalLabel = brandString(R.string.paywall_total),
        )
        PeriodChooser(List(LIKELY_PERIODS) { period }, null, {}, shapes = true)
    }
}

private val SKELETON_LINES = listOf(0.58f, 0.44f, 0.66f, 0.5f)

/** What the shapes are cut to while the store has not answered: about as long as its periods and prices are, and never shown. */
private val LIKELY_PERIOD = BillingPeriod.ThreeMonths
private const val LIKELY_PERIODS = 3
private const val LIKELY_PRICE = 150_000
private const val LIKELY_TOTAL = 1_500_000
private const val LIKELY_SAVING = 15

/** What was read takes the place of the [shapes] that stood for it: they dissolve over it once it is [ready]. What was there from the start just stands there. */
@Composable
internal fun Reveal(ready: Boolean, shapes: @Composable () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val at = animateFloatAsState(if (ready) 1f else 0f, tween(fadeMillis(), easing = Motion.Standard), label = "reveal")
    val shaped by remember { derivedStateOf { at.value < 1f } }
    Box(Modifier.fillMaxWidth()) {
        if (ready) {
            Column(
                Modifier.fillMaxWidth().graphicsLayer {
                    alpha = at.value
                    // A layer of its own would cut the glow of what is in it.
                    compositingStrategy = CompositingStrategy.ModulateAlpha
                },
                content = content,
            )
        }
        if (shaped) Box(Modifier.fillMaxWidth().graphicsLayer { alpha = 1f - at.value }) { shapes() }
    }
}

/**
 * The button with the price and the one store line; while the plans are
 * read ([group] is not known yet) both are shapes. The period the
 * person is on is marked and not sold again: its button opens the store's
 * own page, as it does while Cafe Bazaar keeps another subscription from
 * being sold and while the plan is held on another store account. A plan
 * from this store ([storePlan]) keeps a way to that page whatever is chosen:
 * «مدیریت اشتراک» under the line when the button sells something else (on
 * Play, a plan change), or when the plan held is no longer sold. Before the
 * store sells anything ([StoreUiState.preview]) the page is the same, and the
 * button and its line say that buying has not begun.
 */
@Composable
private fun Purchase(state: StoreUiState, group: PlanGroup?, storePlan: Boolean, storeName: String, language: AppLanguage, actions: StoreActions) {
    val currency = brandString(R.string.paywall_currency)
    val step = state.step
    val option = group?.options?.firstOrNull { it.key == state.selected }
    val isCurrent = option != null && option.key == state.current
    val manageButton = group != null && ((state.heldElsewhere && step is PurchaseStep.Idle) || (storePlan && (isCurrent || state.subscriptionLocked)))
    Reveal(group != null, shapes = { PayButtonShape() }) {
        when {
            manageButton -> SecondaryButton(brandString(R.string.manage_subscription), actions::manage)
            state.preview -> SoonButton()
            option != null -> {
                val price = StorePrices.display(option.product, language, currency)
                // The purchase under way keeps its button in the accent, at work; anything else waits greyed.
                val working = state.busy && step.target == option.key
                PayButton(
                    label = brandString(R.string.paywall_cta, if (price.unit == null) isolate(price.full) else price.full),
                    amount = price.amount,
                    onClick = { actions.buy(option.key) },
                    enabled = working || (!state.busy && !state.heldElsewhere && step !is PurchaseStep.Pending && step !is PurchaseStep.Queued),
                    loading = working,
                )
            }
        }
    }
    Spacer(Modifier.height(PaywallLayout.underButton))
    StatusLine(
        state,
        storeName,
        actions,
        fallback = soonLine(state, storeName) ?: (option?.period ?: LIKELY_PERIOD.takeIf { group == null })?.let { renewalLine(it, storeName, language) },
        plans = true,
        manage = storePlan && !manageButton,
        read = group != null,
    )
}

/**
 * The line under a purchase button: the purchase's step when there is
 * one, else a restore under way or its answer, else, for [plans], a
 * payment still waiting for the server or what keeps a subscription from
 * being sold here, else [fallback] (the store's renewal terms, or the
 * packs' one-time line; while it is not [read] yet, a shape of its size).
 * While the button can still buy (a failed step, a restore's answer, a
 * payment waiting), the terms stay as a second line under that text, and
 * the button is lifted softly for it. Only what changes as the person acts
 * is said aloud as it changes; the terms are not. A stop the person can act
 * on carries that one action; [manage] adds the store's subscription page.
 */
@Composable
internal fun StatusLine(state: StoreUiState, storeName: String, actions: StoreActions, fallback: String?, plans: Boolean, manage: Boolean = false, read: Boolean = true) {
    val t = AppTheme.template
    val step = state.step
    // Two lines of about the same length: no word is left alone under the button.
    val style = t.type.legal.copy(lineBreak = LineBreak.Heading)
    var error = false
    var announced = true
    // What the line says while nothing happens; kept under another text, where the button still buys.
    val usual = fallback.takeIf { read }
    var terms: String? = null
    val notice = state.restoreNotice
    val text = when (step) {
        is PurchaseStep.Verifying -> brandString(R.string.paywall_step_verifying, storeName)
        is PurchaseStep.Restoring -> brandString(R.string.paywall_step_restoring)
        is PurchaseStep.Pending -> brandString(R.string.paywall_step_pending)
        is PurchaseStep.Queued -> brandString(R.string.paywall_step_queued)
        is PurchaseStep.Failed -> {
            error = step.reason != PurchaseFailure.ALREADY_CURRENT
            terms = usual
            brandString(step.reason.message(), storeName)
        }
        else -> when {
            state.restoring -> brandString(R.string.paywall_restoring)
            notice != null -> {
                error = notice.isError
                terms = usual
                brandString(notice.message(), storeName)
            }
            !plans -> usual.also { announced = false }
            state.waiting > 0 -> {
                terms = usual
                brandString(R.string.paywall_waiting)
            }
            state.heldElsewhere -> brandString(R.string.paywall_held_elsewhere, storeName)
            usual == null -> null
            state.subscriptionLocked && state.selected != state.current -> brandString(R.string.paywall_locked)
            else -> usual.also { announced = false }
        }
    }
    val idle = step is PurchaseStep.Idle && !state.restoring
    val action: Pair<String, () -> Unit>? = when {
        step is PurchaseStep.Failed && step.reason == PurchaseFailure.STORE_MISSING ->
            brandString(R.string.paywall_store_missing_action, storeName) to actions::installStore
        step is PurchaseStep.Failed && step.reason == PurchaseFailure.STORE_NOT_READY ->
            brandString(R.string.paywall_store_not_ready_action, storeName) to actions::openStore
        plans && idle && state.waiting == 0 && state.heldElsewhere ->
            brandString(R.string.paywall_check_again) to actions::checkAgain
        plans && idle && manage -> brandString(R.string.manage_subscription) to actions::manage
        else -> null
    }
    Column(Modifier.fillMaxWidth().animateContentSize(growth()), horizontalAlignment = Alignment.CenterHorizontally) {
        if (text != null || !read) {
            Reveal(text != null, shapes = { LineShape(fallback.orEmpty(), style) }) {
                if (text != null) {
                    Text(
                        text,
                        style = style,
                        color = if (error) t.colors.error else t.colors.text3,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().then(if (announced) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier),
                    )
                }
            }
        }
        terms?.takeIf { it != text }?.let { kept ->
            Text(kept, style = style, color = t.colors.text3, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
        }
        if (action != null) LineAction(action.first, action.second, enabled = !(plans && state.heldElsewhere && (state.checking || state.busy)))
    }
}

/** The shape of a line, or of the two that [words] take in this [style]. */
@Composable
private fun LineShape(words: String, style: TextStyle) {
    Box(Modifier.fillMaxWidth().clearAndSetSemantics { }, contentAlignment = Alignment.Center) {
        // Laid out for its height only.
        Text(words, style = style, textAlign = TextAlign.Center, modifier = Modifier.alpha(0f))
        Box(Modifier.fillMaxWidth(LINE_SHAPE_SHARE).height(PaywallLayout.skeletonLine).skeleton(CircleShape))
    }
}

/** The one thing to do about what the line says, on one line at the size that fits. */
@Composable
private fun LineAction(text: String, onClick: () -> Unit, enabled: Boolean) {
    BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        val style = AppTheme.template.type.legalLink
        val size = largestFit(listOf(text), style, maxWidth - PaywallLayout.lineActionSides, LINE_ACTION_LEAST_SP)
        TextAction(text, onClick, style = if (size != null) style.copy(fontSize = size) else style, enabled = enabled)
    }
}

/** A restore's answer that says something went wrong, drawn in `--error` (here and under Settings' row). */
internal val RestoreNotice.isError: Boolean
    get() = this == RestoreNotice.OFFLINE || this == RestoreNotice.FAILED || this == RestoreNotice.STORE_UNAVAILABLE || this == RestoreNotice.OTHER_ACCOUNT

/**
 * «بازیابی خرید»، «قوانین»، «حریم خصوصی»: 48 dp tall, 8 dp apart, in
 * `--type-legal-link`; a link that no longer fits (large text, a narrow
 * phone) moves to a second line instead of being cut.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LinksRow(state: StoreUiState, links: PaywallLinks, actions: StoreActions, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    FlowRow(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PaywallLayout.linkGap, Alignment.CenterHorizontally)) {
        TextAction(brandString(R.string.paywall_restore), actions::restore, kind = TextActionKind.Neutral, enabled = !state.busy, style = t.type.legalLink)
        if (links.termsUrl.isNotBlank()) {
            TextAction(brandString(R.string.paywall_terms), { actions.openLink(links.termsUrl) }, kind = TextActionKind.Neutral, style = t.type.legalLink)
        }
        if (links.privacyUrl.isNotBlank()) {
            TextAction(brandString(R.string.paywall_privacy), { actions.openLink(links.privacyUrl) }, kind = TextActionKind.Neutral, style = t.type.legalLink)
        }
    }
}

/** What lies over the head's lower edge is round at its top. */
private val OVER_SHAPE = RoundedCornerShape(topStart = HERO_OVERLAP, topEnd = HERO_OVERLAP)

/** The shade of what lies over the head, upwards. */
private val OVER_SHADOW = listOf(ShadowLayer(0.dp, (-6).dp, 24.dp, 0.dp, Color(0xFF1B0638).copy(alpha = 0.28f)))

/** From this text size on, the links leave the bottom of the screen for the end of the page. */
private const val LARGE_TEXT = 1.3f

private const val LINE_SHAPE_SHARE = 0.62f

/** The least the words of the line's action step down to. */
private const val LINE_ACTION_LEAST_SP = 9f
