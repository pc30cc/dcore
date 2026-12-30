package app.core.feature.paywall

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.billing.Catalogue
import app.core.billing.PackOption
import app.core.billing.PurchaseStep
import app.core.feature.auth.brandPlural
import app.core.feature.auth.screenLanguage
import app.core.feature.boost.boostsLeft
import app.core.feature.boost.messagesLeft
import app.core.feature.boost.superlikesLeft
import app.core.feature.card.isolate
import app.core.i18n.AppLanguage
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.model.Entitlements
import app.core.model.PurchaseKind
import app.core.model.WalletItem
import app.core.ui.components.Celebration
import app.core.ui.components.CelebrationKind
import app.core.ui.components.EmptyState
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PackChoice
import app.core.ui.components.PackChooser
import app.core.ui.components.PrimaryButton
import app.core.ui.components.ToneTab
import app.core.ui.components.ToneTabs
import app.core.ui.components.aurora
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.delay

/** The packs sheet on the design's phone (dp). */
internal object PacksLayout {
    val bottom = 22.dp
    val head = 128.dp
    val headSide = 12.dp
    val headPadding = 18.dp
    val headMedal = 76.dp
    val headGap = 14.dp
    val leftTop = 10.dp
    val underHead = 14.dp
    val underTabs = 20.dp

    /** Clears the tag that stands on a card's upper edge. */
    val cardsTop = 22.dp
    val aboveButton = 16.dp
    val underButton = 10.dp

    val doneHead = 206.dp
    val doneMedal = 92.dp
    val doneTitle = 18.dp
}

/** The two items a sheet switches between (README m15): super likes and boosts. */
private val SWITCHED = listOf(WalletItem.Superlike, WalletItem.Boost)

/**
 * The switch's items: super likes and boosts when both are on sale (both
 * while the catalogue loads), and spotlights after them when this store sells
 * them. Empty when there is nothing to switch between.
 */
internal fun switchedItems(item: WalletItem, catalogue: Catalogue?): List<WalletItem> {
    val items = when {
        catalogue == null -> SWITCHED
        SWITCHED.all { catalogue.packsFor(it).isNotEmpty() } ->
            if (catalogue.packsFor(WalletItem.Spotlight).isNotEmpty()) SWITCHED + WalletItem.Spotlight else SWITCHED
        else -> emptyList()
    }
    return if (item in items) items else emptyList()
}

/**
 * The packs of one consumable (m15), in a bottom sheet over the screen that
 * ran out: a small festive head with the thing's medal, what it does and how
 * many the account has left; the switch between the things on sale, each in
 * its own colour; the packs as cards; the button with the chosen pack's
 * price, and one line of terms where the purchase's steps are said. Where a
 * small phone with large text cannot hold all of it, what is over the button
 * scrolls and the button stays.
 */
@Composable
fun PacksContent(state: StoreUiState, actions: StoreActions, modifier: Modifier = Modifier) {
    val language = screenLanguage()
    val fade = fadeMillis()
    val growth = growth()
    AnimatedContent(
        targetState = (state.step as? PurchaseStep.Done)?.takeIf { it.kind == PurchaseKind.Consumable },
        modifier = modifier.fillMaxWidth(),
        // The packs are gone before the thanks are read: the two are never seen through each other.
        transitionSpec = { fadeIn(tween(fade, delayMillis = Motion.INSTANT_MS)) togetherWith fadeOut(tween(Motion.INSTANT_MS)) using SizeTransform(clip = false) { _, _ -> growth } },
        label = "paid",
    ) { paid ->
        if (paid != null) Added(state.catalogue?.pack(paid.target), state.entitlements, language, actions) else OnSale(state, language, actions)
    }
}

/** What there is to buy: while it is read, on sale, or why there is nothing. The sheet takes the height of each in one soft move. */
@Composable
private fun OnSale(state: StoreUiState, language: AppLanguage, actions: StoreActions) {
    val storeName = brandString(R.string.store_name)
    val item = state.item
    val catalogue = state.catalogue
    val scroll = rememberScrollState()
    val packs = catalogue?.packsFor(item).orEmpty()
    val chosen = packs.firstOrNull { it.key == state.selectedPack } ?: packs.startPack()
    val stop = stopOf(state, chosen != null, R.string.packs_none, storeName, actions)
    Column(Modifier.fillMaxWidth().animateContentSize(growth())) {
        Column(Modifier.weight(1f, fill = false).verticalScroll(scroll)) {
            Head(item, state.entitlements?.left(item)?.takeIf { it > 0 })
            val switched = switchedItems(item, catalogue)
            Column(Modifier.padding(horizontal = Space.gutter)) {
                if (switched.isNotEmpty()) {
                    Spacer(Modifier.height(PacksLayout.underHead))
                    val fade = fadeMillis()
                    // A thing more to switch to, once the catalogue is read, comes in softly.
                    AnimatedContent(switched, transitionSpec = { fadeIn(tween(fade)) togetherWith fadeOut(tween(fade)) }, label = "switch") { items ->
                        ItemTabs(items, item, enabled = !state.busy, onSelect = actions::selectItem)
                    }
                }
                if (stop == null) {
                    Reveal(chosen != null, shapes = { LoadingPacks(item, language) }) {
                        if (chosen != null) Packs(packs, chosen, state, language, actions)
                    }
                } else {
                    EmptyState(stop.message, Modifier.rises(0), action = stop.action, onAction = stop.onAction)
                }
            }
        }
        if (stop == null) {
            Column(Modifier.fadesOver(AppTheme.template.colors.surfaceSheet) { scroll.maxValue - scroll.value }.padding(horizontal = Space.gutter)) {
                Buy(chosen, state, storeName, language, actions)
            }
        }
        Spacer(Modifier.height(PacksLayout.bottom))
    }
}

/** The things on sale side by side, each in its own colour, the one whose packs are shown marked. */
@Composable
private fun ItemTabs(items: List<WalletItem>, shown: WalletItem, enabled: Boolean, onSelect: (WalletItem) -> Unit) {
    val tints = AppTheme.template.tints
    val tabs = items.map { ToneTab(brandString(it.packsTab()), it.look.icon, it.look.tone(tints)) }
    ToneTabs(tabs, items.indexOf(shown), { onSelect(items[it]) }, enabled = enabled)
}

/** The sheet's festive head: what it is and does, how many are [left] (none and no limit say nothing), and its medal. */
@Composable
private fun Head(item: WalletItem, left: Int?) {
    val t = AppTheme.template
    Box(Modifier.padding(horizontal = PacksLayout.headSide).fillMaxWidth().clip(RoundedCornerShape(t.radii.xl)).aurora().wordsShade()) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = PacksLayout.head).padding(PacksLayout.headPadding),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(PacksLayout.headGap),
        ) {
            Column(Modifier.weight(1f)) {
                AuroraTitle(brandString(item.packsTitle()), t.type.h2, TextAlign.Start, Modifier.semantics { heading() })
                AuroraLine(brandString(item.packsLine()), t.type.bodySm, TextAlign.Start)
                if (left != null) LeftPill(left, Modifier.padding(top = PacksLayout.leftTop))
            }
            TurningMedal(item.look.metal, item.look.icon, PacksLayout.headMedal)
        }
    }
}

/** The packs as cards, the [chosen] one framed. */
@Composable
private fun Packs(packs: List<PackOption>, chosen: PackOption, state: StoreUiState, language: AppLanguage, actions: StoreActions) {
    val currency = brandString(R.string.paywall_currency)
    val best = StorePrices.bestPack(packs)
    val bestLabel = brandString(R.string.packs_best)
    val look = packs.first().item.look
    val choices = packs.map { pack ->
        val what = brandPlural(pack.item.quantity(), pack.quantity, Numerals.format(pack.quantity, language))
        val price = StorePrices.display(pack.product, language, currency)
        val each = pack.quantity.takeIf { it > 1 }?.let { StorePrices.share(pack.product, it, language, currency) }
        // Toman stands on the price right over it already.
        val eachShort = each?.let { brandString(R.string.packs_each, if (it.unit == currency) it.amount else it.full) }
        val spoken = listOfNotNull(price.full, each?.let { brandString(R.string.packs_each, it.full) }, bestLabel.takeIf { pack == best })
            .fold(what) { said, next -> brandString(R.string.packs_buy_a11y, said, next) }
        PackChoice(
            id = pack.key,
            count = Numerals.format(pack.quantity, language),
            price = if (price.unit == null) isolate(price.full) else price.full,
            description = spoken,
            each = eachShort,
            tag = bestLabel.takeIf { pack == best },
        )
    }
    Spacer(Modifier.height(PacksLayout.cardsTop))
    PackChooser(choices, chosen.key, actions::selectPack, look.icon, tint = look.tone(AppTheme.template.tints).tint, enabled = !state.busy)
    Spacer(Modifier.height(PacksLayout.aboveButton))
}

/** The button that buys the [chosen] pack at its price (a shape while the packs are read; before the store sells anything, it says so), and the line under it. */
@Composable
private fun Buy(chosen: PackOption?, state: StoreUiState, storeName: String, language: AppLanguage, actions: StoreActions) {
    val step = state.step
    Reveal(chosen != null, shapes = { PayButtonShape() }) {
        if (chosen != null && state.preview) {
            SoonButton()
        } else if (chosen != null) {
            val price = StorePrices.display(chosen.product, language, brandString(R.string.paywall_currency))
            // The purchase under way keeps its button in the accent, at work.
            val working = state.busy && step.target == chosen.key
            // «{price} Toman’a satın al» fits a toman price only; any other is said without a suffix.
            val label = if (StorePrices.toman(chosen.price) != null) R.string.packs_buy else R.string.packs_buy_store_price
            PayButton(
                label = brandString(label, if (price.unit == null) isolate(price.full) else price.full),
                amount = price.amount,
                onClick = { actions.buy(chosen.key) },
                enabled = working || (!state.busy && step !is PurchaseStep.Pending && step !is PurchaseStep.Queued),
                loading = working,
                icon = chosen.item.look.icon,
            )
        }
    }
    Spacer(Modifier.height(PacksLayout.underButton))
    StatusLine(state, storeName, actions, fallback = soonLine(state, storeName) ?: brandString(R.string.packs_terms), plans = false)
}

/**
 * A pack paid for: the medal again with paper around it, and how many there
 * are now, rolling up from what there was ([Entitlements.left]; nothing is
 * counted where the plan has no limit), then what was added.
 */
@Composable
private fun Added(pack: PackOption?, entitlements: Entitlements?, language: AppLanguage, actions: StoreActions) {
    val t = AppTheme.template
    val leave = LocalSheetClose.current
    val what = pack?.let { brandPlural(it.item.quantity(), it.quantity, Numerals.format(it.quantity, language)) }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = PacksLayout.bottom)) {
        AddedHead(pack, entitlements, language)
        Column(Modifier.padding(horizontal = Space.gutter), horizontalAlignment = Alignment.CenterHorizontally) {
            Spacer(Modifier.height(PacksLayout.underTabs))
            Text(
                if (what != null) brandString(R.string.packs_done, what) else brandString(R.string.packs_done_any),
                style = t.type.h2,
                color = t.colors.text,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().semantics {
                    heading()
                    liveRegion = LiveRegionMode.Polite
                },
            )
            Spacer(Modifier.height(PacksLayout.underTabs))
            PrimaryButton(brandString(R.string.paywall_done_action), { leave { actions.stepShown(); actions.close() } })
        }
    }
}

/** The sheet's head as it says thanks: the medal lands, and the count under it rolls up a moment later. */
@Composable
private fun AddedHead(pack: PackOption?, entitlements: Entitlements?, language: AppLanguage) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val still = LocalReducedMotion.current
    val look = (pack?.item ?: WalletItem.Superlike).look
    val now = pack?.let { entitlements?.left(it.item) }?.takeIf { it > 0 }
    var counted by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        if (counted) return@LaunchedEffect
        haptics(Touch.Success)
        delay(COUNT_AFTER_MS)
        counted = true
    }
    val landed by animateFloatAsState(if (counted || still) 1f else 0.94f, tween(Motion.MEDIUM_MS), label = "landed")
    Box(Modifier.padding(horizontal = PacksLayout.headSide).fillMaxWidth().clip(RoundedCornerShape(t.radii.xl)).aurora().wordsShade()) {
        Column(
            Modifier.fillMaxWidth().heightIn(min = PacksLayout.doneHead).padding(PacksLayout.headPadding),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(PacksLayout.doneTitle, Alignment.CenterVertically),
        ) {
            Medal(look.metal, look.icon, PacksLayout.doneMedal, Modifier.graphicsLayer { scaleX = landed; scaleY = landed })
            if (now != null) {
                val shown = Numerals.format(if (counted || still) now else (now - pack.quantity).coerceAtLeast(0), language)
                val spoken = brandPlural(R.plurals.packs_balance, now, Numerals.format(now, language))
                RollingSentence(
                    brandPlural(R.plurals.packs_balance, now, shown),
                    shown,
                    t.type.h1,
                    Color.White,
                    Modifier.clearAndSetSemantics { text = AnnotatedString(spoken) },
                )
            }
        }
        Celebration(CelebrationKind.Burst(0.5f, 0.36f), Modifier.matchParentSize())
    }
}

/** Three packs' shapes while the catalogue is read, where theirs will stand: cut to a price about as long as theirs, never shown. */
@Composable
private fun LoadingPacks(item: WalletItem, language: AppLanguage) {
    val loading = brandString(R.string.ui_loading)
    val pack = PackChoice(
        id = "",
        count = Numerals.format(LIKELY_QUANTITY, language),
        price = PriceText(Numerals.format(LIKELY_PACK_PRICE, language), brandString(R.string.paywall_currency)).full,
        description = "",
        each = brandString(R.string.packs_each, Numerals.format(LIKELY_PACK_PRICE / LIKELY_QUANTITY, language)),
    )
    Box(Modifier.padding(top = PacksLayout.cardsTop, bottom = PacksLayout.aboveButton).semantics { contentDescription = loading }) {
        PackChooser(List(LIKELY_PACKS) { pack }, null, {}, item.look.icon, shapes = true)
    }
}

private const val LIKELY_PACKS = 3
private const val LIKELY_QUANTITY = 10
private const val LIKELY_PACK_PRICE = 200_000

/** How many of [item] the account can use, its plan's and its packs' together; null where the plan has no limit. */
internal fun Entitlements.left(item: WalletItem): Int? = when (item) {
    WalletItem.Superlike -> superlikesLeft()
    WalletItem.Boost -> boostsLeft()
    WalletItem.Dm -> messagesLeft()
    WalletItem.Spotlight -> wallet.spotlight
    WalletItem.Unknown -> 0
}

/** The count stands for a moment as it was before it rolls to what it is. */
private const val COUNT_AFTER_MS = 520L
