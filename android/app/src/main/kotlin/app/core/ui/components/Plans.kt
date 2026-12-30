package app.core.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.IntrinsicMeasurable
import androidx.compose.ui.layout.IntrinsicMeasureScope
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.layout.MultiContentMeasurePolicy
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.isSpecified
import androidx.compose.ui.unit.sp
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Tint
import app.core.ui.theme.Touch
import app.core.ui.theme.outerShadow
import app.core.ui.theme.rememberHaptics
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.first

/** The pieces of an offer (dp). */
private object PlansLayout {
    val tab = 52.dp
    val tabInset = 4.dp
    val tabPadding = 8.dp
    val tabIcon = 18.dp
    val tabIconGap = 6.dp

    val railCard = 132.dp
    val railCardHeight = 92.dp
    val railGap = 8.dp
    val railPadding = 12.dp
    val railIcon = 24.dp

    val benefit = 44.dp
    val benefitTile = 32.dp
    val benefitGap = 12.dp

    val choiceGap = 8.dp
    val tag = 22.dp
    val tagPadding = 10.dp

    /** Under the tag that hangs into a card's top, and between its longest text and its edges. */
    val underTag = 5.dp
    val cardSide = 4.dp
    val totalGap = 4.dp
    val cardBottom = 10.dp
    val packSide = 8.dp

    val rowSide = 16.dp
    val rowGap = 12.dp
    val row = 68.dp
    val rowRadio = 24.dp
    val lineGap = 10.dp
    val lineBelow = 4.dp

    val saving = 20.dp
    val savingPadding = 8.dp
}

/**
 * The colours one plan, or one thing sold by the pack, wears: a soft [tint]
 * for its lines and its tab at rest, and the pair its chosen tab is painted
 * with ([fill]) under [onFill].
 */
@Immutable
data class OfferTone(val tint: Tint, val fill: Pair<Color, Color>, val onFill: Color)

/** What wears no colour of its own: the template's accent. */
@Composable
private fun plainTone(): OfferTone {
    val t = AppTheme.template
    return OfferTone(t.tints.violet, t.colors.primary to t.colors.primary, t.colors.onPrimary)
}

/** How a choice moves to the next one: a short spring, or at once with reduced motion. */
@Composable
private fun slide(): FiniteAnimationSpec<Float> = if (LocalReducedMotion.current) snap() else spring(dampingRatio = 0.8f, stiffness = 420f)

/** One tab of [ToneTabs]: its word, its small mark and its colours. */
@Immutable
data class ToneTab(val label: String, val icon: ImageVector? = null, val tone: OfferTone? = null)

/**
 * Two to four tabs (52 dp), each in a colour of its own: the ground runs
 * softly from one to the next, and the chosen one is a pill in its strong
 * colours that slides over and changes them on its way. All words at one
 * size, the largest at which the longest fits; where it does not fit beside
 * its mark, and with large text, the marks give their room to the words.
 */
@Composable
fun ToneTabs(tabs: List<ToneTab>, selected: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    if (tabs.isEmpty()) return
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.button)
    val plain = plainTone()
    val tones = remember(tabs, plain) { tabs.map { it.tone ?: plain } }
    val index = selected.coerceIn(tabs.indices)
    // Read where the pill is placed and painted, so its way there composes nothing.
    val at = animateFloatAsState(index.toFloat(), slide(), label = "tab")
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val ground = remember(tones, rtl) {
        // Each tab stands on its own colour; only over the border of two do they run into each other.
        val drawn = if (rtl) tones.reversed() else tones
        val stops = drawn.flatMapIndexed { i, tone -> listOf((i + TAB_BLEND) / tones.size to tone.tint.fill, (i + 1 - TAB_BLEND) / tones.size to tone.tint.fill) }
        Brush.horizontalGradient(*stops.toTypedArray())
    }
    val haptics = rememberHaptics()
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val cell = (maxWidth - PlansLayout.tabInset * 2) / tabs.size
        val words = tabs.map(ToneTab::label)
        val room = cell - PlansLayout.tabPadding * 2
        val beside = largestFit(words, t.type.chipStrong, room - PlansLayout.tabIcon - PlansLayout.tabIconGap, TAB_MIN_SP)
        val marks = beside != null && LocalDensity.current.fontScale < LARGE_TEXT && tabs.all { it.icon != null }
        val style = t.type.chipStrong.copy(fontSize = beside.takeIf { marks } ?: fitted(words, t.type.chipStrong, room))
        Box(Modifier.fillMaxWidth().height(PlansLayout.tab).background(ground, shape)) {
            Box(
                Modifier
                    .padding(PlansLayout.tabInset)
                    .offset { IntOffset((cell.toPx() * at.value).roundToInt(), 0) }
                    .width(cell)
                    .fillMaxHeight()
                    .outerShadow(shape, t.shadows.segShadow)
                    .tonePill(shape, tones, at),
            )
            Row(Modifier.fillMaxWidth().fillMaxHeight().padding(horizontal = PlansLayout.tabInset).selectableGroup()) {
                tabs.forEachIndexed { i, tab ->
                    val on = i == index
                    val color by animateColorAsState(if (on) tones[i].onFill else tones[i].tint.ink, tween(Motion.SHORT_MS), label = "word")
                    Row(
                        Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .selectable(selected = on, interactionSource = null, indication = null, enabled = enabled, role = Role.Tab) {
                                if (!on) haptics(Touch.Select)
                                onSelect(i)
                            },
                        horizontalArrangement = Arrangement.spacedBy(PlansLayout.tabIconGap, Alignment.CenterHorizontally),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (marks) Icon(tab.icon!!, contentDescription = null, tint = color, modifier = Modifier.size(PlansLayout.tabIcon))
                        Text(tab.label, style = style, color = color, maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

/** A pill in the colours of the tab it is over: between two, in a mix of both. A thin light runs along its upper edge. */
private fun Modifier.tonePill(shape: Shape, tones: List<OfferTone>, at: State<Float>): Modifier = drawWithCache {
    val outline = shape.createOutline(size, layoutDirection, this)
    val edge = Brush.verticalGradient(0f to Color.White.copy(alpha = 0.5f), 0.6f to Color.White.copy(alpha = 0f))
    onDrawBehind {
        val place = at.value.coerceIn(0f, tones.lastIndex.toFloat())
        val from = tones[floor(place).toInt()].fill
        val to = tones[ceil(place).toInt()].fill
        val share = place - floor(place)
        drawOutline(outline, Brush.linearGradient(listOf(lerp(from.first, to.first, share), lerp(from.second, to.second, share)), Offset.Zero, Offset(size.width, size.height)))
        drawOutline(outline, edge, style = Stroke(1.dp.toPx()))
    }
}

/**
 * One plan as the server sends it: everything a tab or a card shows is data,
 * so the admin panel can add, rename and reorder plans without a release.
 * It carries the name only; the price is on the periods and the button.
 * [icon] and [tone] go by its place among the plans on sale.
 */
@Immutable
data class PlanOption(
    val id: String,
    val name: String,
    val icon: ImageVector? = null,
    val tone: OfferTone? = null,
)

/**
 * The plan chooser for any number of plans: one plan needs no chooser (this
 * draws nothing), two or three are [ToneTabs], four or more a rail of
 * [PlanCard]s that runs off the screen edge with the chosen one scrolled
 * into view.
 */
@Composable
fun PlanSelector(
    plans: List<PlanOption>,
    selectedId: String?,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(0.dp),
    enabled: Boolean = true,
) {
    val selected = plans.indexOfFirst { it.id == selectedId }.coerceAtLeast(0)
    when {
        plans.size <= 1 -> Unit
        plans.size <= TABS_MOST -> ToneTabs(
            tabs = plans.map { ToneTab(it.name, it.icon, it.tone) },
            selected = selected,
            onSelect = { onSelect(plans[it].id) },
            modifier = modifier.padding(contentPadding),
            enabled = enabled,
        )
        else -> {
            val list = rememberLazyListState()
            // The chosen card is brought into view only when it is not wholly in view already.
            LaunchedEffect(selected) {
                val info = snapshotFlow { list.layoutInfo }.first { it.visibleItemsInfo.isNotEmpty() }
                val card = info.visibleItemsInfo.firstOrNull { it.index == selected }
                val whole = card != null && card.offset >= info.viewportStartOffset && card.offset + card.size <= info.viewportEndOffset
                if (!whole) list.animateScrollToItem(selected)
            }
            val direction = LocalLayoutDirection.current
            // Wider with larger text, so a long name keeps to its two lines.
            val card = PlansLayout.railCard * LocalDensity.current.fontScale.coerceIn(1f, RAIL_GROWS)
            LazyRow(
                state = list,
                contentPadding = PaddingValues(
                    start = contentPadding.calculateStartPadding(direction),
                    end = contentPadding.calculateEndPadding(direction),
                    top = 2.dp,
                    bottom = 2.dp,
                ),
                horizontalArrangement = Arrangement.spacedBy(PlansLayout.railGap),
                modifier = modifier.fillMaxWidth().selectableGroup(),
            ) {
                itemsIndexed(plans, key = { _, plan -> plan.id }) { index, plan ->
                    PlanCard(plan, index == selected, { onSelect(plan.id) }, Modifier.width(card), enabled = enabled)
                }
            }
        }
    }
}

/** Up to this many plans the selector is tabs; more are a rail. */
const val TABS_MOST = 3
private const val RAIL_GROWS = 1.4f

/**
 * A plan card of the rail (132 dp wide, 92 dp at least, `--r-card`) in the
 * plan's own colours: soft, its mark at the top-start corner and its name
 * (up to two lines) under it; chosen, in the strong pair with a check.
 * Not [enabled] (a purchase under way), it cannot be chosen.
 */
@Composable
fun PlanCard(
    plan: PlanOption,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    val tone = plan.tone ?: plainTone()
    val on by animateFloatAsState(if (selected) 1f else 0f, if (LocalReducedMotion.current) snap() else tween(Motion.MEDIUM_MS, easing = Motion.Standard), label = "chosen")
    val haptics = rememberHaptics()
    Column(
        modifier
            .heightIn(min = PlansLayout.railCardHeight)
            .clip(shape)
            .drawWithCache {
                val strong = Brush.linearGradient(listOf(tone.fill.first, tone.fill.second), Offset.Zero, Offset(size.width, size.height))
                onDrawBehind {
                    drawRect(tone.tint.fill)
                    if (on > 0f) drawRect(strong, alpha = on)
                }
            }
            .selectable(selected = selected, enabled = enabled, role = Role.RadioButton) {
                if (!selected) haptics(Touch.Select)
                onClick()
            }
            .padding(PlansLayout.railPadding),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Icon(plan.icon ?: AppIcons.Crown, contentDescription = null, tint = if (selected) tone.onFill else tone.tint.ink, modifier = Modifier.size(PlansLayout.railIcon))
            if (selected) Icon(AppIcons.CheckBold, contentDescription = null, tint = tone.onFill, modifier = Modifier.size(PlansLayout.tabIcon))
        }
        // Two lines held for every name, so the cards of a rail stand equally tall.
        WholeWordsText(plan.name, style = t.type.bodyStrong.copy(color = if (selected) tone.onFill else t.colors.text), maxLines = 2, minLines = 2)
    }
}

/** One line of what a plan gives, with the mark of what it is about. */
@Immutable
data class PlanBenefit(val text: String, val icon: ImageVector)

/**
 * What a plan gives, one [line] (44 dp) each: its mark on a tile in the
 * plan's [tint], then the words (`--type-body-strong`). Room is kept for
 * [lines] of them, so nothing under the list moves when another plan gives
 * fewer.
 */
@Composable
fun BenefitList(benefits: List<PlanBenefit>, modifier: Modifier = Modifier, tint: Tint = AppTheme.template.tints.violet, lines: Int = benefits.size, line: Dp = PlansLayout.benefit) {
    val t = AppTheme.template
    Column(modifier.fillMaxWidth().heightIn(min = line * lines)) {
        for (benefit in benefits) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = line),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(PlansLayout.benefitGap),
            ) {
                IconTile(benefit.icon, tint, size = PlansLayout.benefitTile)
                Text(benefit.text, style = t.type.bodyStrong, color = t.colors.text)
            }
        }
    }
}

/** One period of a subscription, as its card or its row shows it. */
@Immutable
data class PeriodOption(
    val id: String,
    /** «۱۲ ماهه» */
    val title: String,
    /** The large price: a month's share where the period is counted in months («۱۰۰٬۰۰۰»), else all of it. */
    val price: String,
    /** What the large price is of («تومان در ماه»); empty where it says so itself. */
    val unit: String,
    /** «۴۴٪ کمتر» */
    val saving: String? = null,
    /** In the saving's place: «اشتراک فعلی» on the one the person is on. */
    val note: String? = null,
    /** What is paid at once («۱٬۲۰۰٬۰۰۰»), where [price] is only a share of it, after [totalLabel] («جمعاً»). */
    val total: String? = null,
    val totalLabel: String = "",
    /** «پیشنهاد ما», on the card's edge. */
    val tag: String? = null,
)

/**
 * The periods of a plan, one of them chosen: three are cards side by side
 * (the length, a month's price large, the saving, the whole price small)
 * wherever every word and every price fits its card at one size; any other
 * number, large text or a narrow phone, a row each with the same in it.
 * The chosen frame slides from one to the next, and no price is ever cut.
 * Not [enabled] (a purchase under way), nothing can be chosen. As [shapes]
 * it stands in for the periods while they are read: it is only cut to these
 * ones, about as long as they will be, and nobody sees or hears them.
 */
@Composable
fun PeriodChooser(periods: List<PeriodOption>, selectedId: String?, onSelect: (String) -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, shapes: Boolean = false) {
    val t = AppTheme.template
    val selected = periods.indexOfFirst { it.id == selectedId }
    val active = enabled && !shapes
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val fit = if (periods.size == CARDS_PER_ROW) periodCardFit(periods, maxWidth) else null
        if (fit != null) {
            ChoiceGrid(periods.size, selected, CARDS_PER_ROW, RoundedCornerShape(t.radii.card), shapes) { i ->
                val period = periods[i]
                ChoiceCell(i == selected, active, { onSelect(period.id) }, tag = period.tag) { PeriodCard(period, fit) }
            }
        } else {
            val stacked = periodsStacked(periods, maxWidth)
            ChoiceGrid(periods.size, selected, 1, RoundedCornerShape(t.radii.option), shapes) { i ->
                val period = periods[i]
                ChoiceCell(i == selected, active, { onSelect(period.id) }, tag = period.tag, tagAt = Alignment.TopEnd) { PeriodRow(period, i == selected, stacked) }
            }
        }
    }
}

/** The sizes three cards share: of a month's price, of the saving under it, and of what is paid at once. */
private class PeriodFit(val price: TextUnit, val pill: TextUnit, val total: TextUnit)

/** A period as a card: everything on the middle line, the same parts at the same height on each. */
@Composable
private fun PeriodCard(period: PeriodOption, fit: PeriodFit) {
    val t = AppTheme.template
    Column(
        Modifier.fillMaxWidth().padding(start = PlansLayout.cardSide, end = PlansLayout.cardSide, top = cardTop(), bottom = PlansLayout.cardBottom),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(period.title, style = t.type.bodyStrong, color = t.colors.text, maxLines = 1)
        RollingPrice(period.price, periodPrice(t.type.number, fit.price), t.colors.text, Modifier.padding(top = 4.dp))
        if (period.unit.isNotEmpty()) Text(period.unit, style = t.type.caption, color = t.colors.text3, maxLines = 1)
        PeriodPill(period, Modifier.padding(top = 6.dp), t.type.captionStrong.copy(fontSize = fit.pill))
        if (period.total != null) PeriodTotal(period.totalLabel, period.total, Modifier.padding(top = 4.dp), t.type.caption.copy(fontSize = fit.total))
    }
}

/** What a card keeps free at its top: the half of the tag that hangs into it (taller with larger text), and a little more. */
@Composable
private fun cardTop(): Dp = with(LocalDensity.current) { maxOf(PlansLayout.tag, AppTheme.template.type.captionStrong.lineHeight.toDp()) } / 2 + PlansLayout.underTag

/** «جمعاً ۴۵۰٬۰۰۰»: what is paid at once, in two texts so a screen reader and a search find the price itself. */
@Composable
private fun PeriodTotal(label: String, total: String, modifier: Modifier = Modifier, style: TextStyle = AppTheme.template.type.caption) {
    val color = AppTheme.template.colors.text2
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(PlansLayout.totalGap)) {
        if (label.isNotEmpty()) Text(label, style = style, color = color, maxLines = 1)
        Text(total, style = style, color = color, maxLines = 1, softWrap = false)
    }
}

/** «۱۷٪ کمتر» on the accent, or «اشتراک فعلی» in grey; nothing when the period has neither. */
@Composable
private fun PeriodPill(period: PeriodOption, modifier: Modifier = Modifier, style: TextStyle = AppTheme.template.type.captionStrong) {
    val t = AppTheme.template
    val text = period.note ?: period.saving ?: return
    val ground = if (period.note != null) Modifier.background(t.colors.surface3, CircleShape) else Modifier.background(t.paints.tagFill, CircleShape)
    Box(modifier.heightIn(min = PlansLayout.saving).then(ground).padding(horizontal = PlansLayout.savingPadding), contentAlignment = Alignment.Center) {
        Text(text, style = style, color = if (period.note != null) t.colors.text2 else t.colors.onTag, maxLines = 1)
    }
}

private fun periodPrice(style: TextStyle, size: TextUnit): TextStyle = style.copy(fontSize = size, lineHeight = style.lineHeight * (size.value / style.fontSize.value))

/**
 * The sizes for three cards that are [width] wide together: the largest at
 * which every price, saving and total fits its card; null when even the
 * smallest do not, or another word of a card would be cut.
 */
@Composable
private fun periodCardFit(periods: List<PeriodOption>, width: Dp): PeriodFit? {
    val t = AppTheme.template
    val room = (width - PlansLayout.choiceGap * (CARDS_PER_ROW - 1)) / CARDS_PER_ROW - PlansLayout.cardSide * 2
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val words = remember(periods, room, t.type, density) {
        with(density) {
            val space = room.toPx()
            fun wide(text: String, style: TextStyle) = measurer.widthOf(text, style)
            periods.all { p ->
                wide(p.title, t.type.bodyStrong) <= space &&
                    wide(p.unit, t.type.caption) <= space &&
                    (p.tag == null || wide(p.tag, t.type.captionStrong) + (PlansLayout.tagPadding * 2).toPx() <= space + (PlansLayout.cardSide * 2).toPx())
            }
        }
    }
    val price = largestFit(periods.map(PeriodOption::price), t.type.number.copy(fontSize = PERIOD_PRICE_SP.sp), room, PERIOD_PRICE_MIN_SP)
    val pill = largestFit(periods.mapNotNull { it.note ?: it.saving }, t.type.captionStrong, room - PlansLayout.savingPadding * 2, PERIOD_SMALL_MIN_SP)
    val total = largestFit(periods.mapNotNull { p -> p.total?.let { p.totalLabel + it } }, t.type.caption, room - PlansLayout.totalGap, PERIOD_SMALL_MIN_SP)
    return if (words && price != null && pill != null && total != null) PeriodFit(price, pill, total) else null
}

/**
 * A period as a row (68 dp at least): the radio, the length with the saving
 * beside or under it, and at the end a month's price over the whole one.
 * [stacked] puts the prices under the length, on every row of a plan alike.
 */
@Composable
private fun PeriodRow(period: PeriodOption, selected: Boolean, stacked: Boolean) {
    val t = AppTheme.template
    Row(
        Modifier.fillMaxWidth().fillMaxHeight().heightIn(min = PlansLayout.row).padding(horizontal = PlansLayout.rowSide, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PlansLayout.rowGap),
    ) {
        AppRadio(selected, size = PlansLayout.rowRadio)
        PeriodLine(
            title = { Text(period.title, style = t.type.bodyStrong, color = t.colors.text) },
            saving = if (period.note != null || period.saving != null) ({ PeriodPill(period) }) else null,
            price = {
                Column(horizontalAlignment = if (stacked) Alignment.Start else Alignment.End) {
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        RollingPrice(period.price, t.type.h3, t.colors.text, Modifier.alignByBaseline())
                        if (period.unit.isNotEmpty()) Text(period.unit, style = t.type.caption, color = t.colors.text3, maxLines = 1, softWrap = false, modifier = Modifier.alignByBaseline())
                    }
                    if (period.total != null) PeriodTotal(period.totalLabel, period.total)
                }
            },
            modifier = Modifier.weight(1f),
            stacked = stacked,
        )
    }
}

/**
 * Whether the rows of [periods], [rowWidth] wide, put their prices under
 * their lengths: when any one cannot keep its price beside its length and
 * saving (with the saving under the length), all of them do, so the prices
 * of one list stand in one column.
 */
@Composable
private fun periodsStacked(periods: List<PeriodOption>, rowWidth: Dp): Boolean {
    val t = AppTheme.template
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return remember(periods, rowWidth, t.type, density) {
        with(density) {
            val room = (rowWidth - PlansLayout.rowSide * 2 - PlansLayout.rowRadio - PlansLayout.rowGap).toPx()
            fun wide(text: String, style: TextStyle) = measurer.widthOf(text, style)
            periods.any { p ->
                val start = maxOf(wide(p.title, t.type.bodyStrong), (p.note ?: p.saving)?.let { wide(it, t.type.captionStrong) + (PlansLayout.savingPadding * 2).toPx() } ?: 0f)
                val price = wide(p.price, t.type.h3) + if (p.unit.isNotEmpty()) 4.dp.toPx() + wide(p.unit, t.type.caption) else 0f
                val total = p.total?.let { wide(p.totalLabel, t.type.caption) + PlansLayout.totalGap.toPx() + wide(it, t.type.caption) } ?: 0f
                start + PlansLayout.rowGap.toPx() + maxOf(price, total) > room
            }
        }
    }
}

/**
 * A period row's words: the length and the saving at the start, the prices
 * at the end. When they no longer fit on one line (a narrow phone, large
 * text) the price keeps its whole width and the saving moves under the
 * length; [stacked], or when even the longest word beside the price would
 * not fit, the prices move under them. No word and no price is ever cut.
 */
@Composable
private fun PeriodLine(title: @Composable () -> Unit, saving: (@Composable () -> Unit)?, price: @Composable () -> Unit, modifier: Modifier = Modifier, stacked: Boolean = false) {
    Layout(contents = listOf(title, saving ?: {}, price), modifier = modifier, measurePolicy = remember(stacked) { PeriodLinePolicy(stacked) })
}

private class PeriodLinePolicy(private val stacked: Boolean) : MultiContentMeasurePolicy {
    override fun MeasureScope.measure(measurables: List<List<Measurable>>, constraints: Constraints): MeasureResult {
        val (titles, savings, prices) = measurables
        val gap = PlansLayout.lineGap.roundToPx()
        val lineGap = PlansLayout.lineBelow.roundToPx()
        val room = constraints.maxWidth
        val titleM = titles.first()
        val savingM = savings.firstOrNull()
        val priceP = prices.first().measure(Constraints(maxWidth = room))
        val longestWord = maxOf(titleM.minIntrinsicWidth(Constraints.Infinity), savingM?.minIntrinsicWidth(Constraints.Infinity) ?: 0)
        val beside = !stacked && longestWord + gap + priceP.width <= room
        val startRoom = if (beside) room - gap - priceP.width else room
        val titleP = titleM.measure(Constraints(maxWidth = startRoom))
        val savingP = savingM?.measure(Constraints(maxWidth = startRoom))
        val inline = savingP != null && titleP.width + gap + savingP.width <= startRoom
        val startHeight = when {
            savingP == null -> titleP.height
            inline -> maxOf(titleP.height, savingP.height)
            else -> titleP.height + lineGap + savingP.height
        }
        val height = if (beside) maxOf(startHeight, priceP.height) else startHeight + lineGap + priceP.height
        return layout(room, maxOf(height, constraints.minHeight)) {
            val top = if (beside) (height - startHeight) / 2 else 0
            when {
                savingP == null -> titleP.placeRelative(0, top)
                inline -> {
                    titleP.placeRelative(0, top + (startHeight - titleP.height) / 2)
                    savingP.placeRelative(titleP.width + gap, top + (startHeight - savingP.height) / 2)
                }
                else -> {
                    titleP.placeRelative(0, top)
                    savingP.placeRelative(0, top + titleP.height + lineGap)
                }
            }
            if (beside) priceP.placeRelative(room - priceP.width, (height - priceP.height) / 2) else priceP.placeRelative(0, startHeight + lineGap)
        }
    }

    // The rows of a list are made equally tall before they are measured, so the height is asked for by width alone.
    override fun IntrinsicMeasureScope.minIntrinsicHeight(measurables: List<List<IntrinsicMeasurable>>, width: Int): Int = heightIn(measurables, width)

    override fun IntrinsicMeasureScope.maxIntrinsicHeight(measurables: List<List<IntrinsicMeasurable>>, width: Int): Int = heightIn(measurables, width)

    private fun IntrinsicMeasureScope.heightIn(parts: List<List<IntrinsicMeasurable>>, room: Int): Int {
        val title = parts[0].first()
        val saving = parts[1].firstOrNull()
        val price = parts[2].first()
        val gap = PlansLayout.lineGap.roundToPx()
        val lineGap = PlansLayout.lineBelow.roundToPx()
        fun IntrinsicMeasurable.wide(most: Int) = maxIntrinsicWidth(Constraints.Infinity).coerceAtMost(most)
        val priceWidth = price.wide(room)
        val longestWord = maxOf(title.minIntrinsicWidth(Constraints.Infinity), saving?.minIntrinsicWidth(Constraints.Infinity) ?: 0)
        val beside = !stacked && longestWord + gap + priceWidth <= room
        val startRoom = if (beside) room - gap - priceWidth else room
        val titleHeight = title.maxIntrinsicHeight(startRoom)
        val savingHeight = saving?.maxIntrinsicHeight(startRoom) ?: 0
        val start = when {
            saving == null -> titleHeight
            title.wide(startRoom) + gap + saving.wide(startRoom) <= startRoom -> maxOf(titleHeight, savingHeight)
            else -> titleHeight + lineGap + savingHeight
        }
        val priceHeight = price.maxIntrinsicHeight(room)
        return if (beside) maxOf(start, priceHeight) else start + lineGap + priceHeight
    }
}

/** One pack of a consumable: what it holds and its price, as the store writes it. */
@Immutable
data class PackChoice(
    val id: String,
    /** «۱۵» */
    val count: String,
    /** «۲۱۰٬۰۰۰ تومان» */
    val price: String,
    /** What TalkBack reads for the card: «۱۵ سوپرلایک، ۲۱۰٬۰۰۰ تومان، دونه‌ای ۱۴٬۰۰۰». */
    val description: String,
    /** What one of them comes to («دونه‌ای ۱۴٬۰۰۰»); null for a pack of one. */
    val each: String? = null,
    /** «به‌صرفه‌ترین», on the card's edge. */
    val tag: String? = null,
)

/**
 * The packs of one thing as cards side by side, up to three to a row: how
 * many it holds, large, over one, two or three of the thing's own [icon];
 * the price, and what one comes to. Every price of a sheet at one size, and
 * what is too long for its card on one line takes two: nothing is cut. The
 * chosen frame slides from one to the next. [shapes] as in [PeriodChooser].
 */
@Composable
fun PackChooser(
    packs: List<PackChoice>,
    selectedId: String?,
    onSelect: (String) -> Unit,
    icon: ImageVector,
    modifier: Modifier = Modifier,
    tint: Tint = AppTheme.template.tints.violet,
    enabled: Boolean = true,
    shapes: Boolean = false,
) {
    val t = AppTheme.template
    val selected = packs.indexOfFirst { it.id == selectedId }
    val perRow = packs.size.coerceIn(1, CARDS_PER_ROW)
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val card = (maxWidth - PlansLayout.choiceGap * (perRow - 1)) / perRow
        val room = card - PlansLayout.packSide * 2
        val price = packText(packs.map(PackChoice::price), t.type.bodyStrong, room, PACK_PRICE_MIN_SP)
        val each = packText(packs.mapNotNull(PackChoice::each), t.type.caption, room, PACK_EACH_MIN_SP)
        val tag = t.type.captionStrong.let { it.copy(fontSize = fitted(packs.mapNotNull(PackChoice::tag), it, card - PlansLayout.tagPadding * 2)) }
        ChoiceGrid(packs.size, selected, perRow, RoundedCornerShape(t.radii.card), shapes) { i ->
            val pack = packs[i]
            ChoiceCell(i == selected, enabled && !shapes, { onSelect(pack.id) }, description = pack.description, tag = pack.tag, tagStyle = tag) {
                PackCard(pack, icon, (i + 1).coerceAtMost(PACK_MARKS), tint, price, each)
            }
        }
    }
}

/** A pack as a card: its [marks], how many it holds, the price and what one comes to. The cell around it says all of that in one. */
@Composable
private fun PackCard(pack: PackChoice, icon: ImageVector, marks: Int, tint: Tint, price: PackText, each: PackText) {
    val t = AppTheme.template
    Column(
        Modifier
            .fillMaxWidth()
            .padding(start = PlansLayout.packSide, end = PlansLayout.packSide, top = cardTop(), bottom = PlansLayout.cardBottom)
            .clearAndSetSemantics { },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(1.dp)) {
            repeat(marks) { Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(PlansLayout.tabIcon)) }
        }
        Text(pack.count, style = t.type.h1, color = t.colors.text, maxLines = 1)
        Text(pack.price, style = price.style, color = t.colors.text, maxLines = price.lines, softWrap = price.lines > 1)
        if (pack.each != null) Text(pack.each, style = each.style, color = t.colors.text3, maxLines = each.lines, softWrap = each.lines > 1, modifier = Modifier.padding(top = 2.dp))
    }
}

/** How a text that stands on every card is written: its size, and on how many lines. */
private class PackText(val style: TextStyle, val lines: Int)

/** Each of [texts] on one line where all of them fit [room] at [min] sp or more; else on two, with every word and number whole. */
@Composable
private fun packText(texts: List<String>, style: TextStyle, room: Dp, min: Float): PackText {
    val oneLine = largestFit(texts, style, room, min)
    val words = remember(texts) { texts.flatMap { it.split(' ') } }
    return PackText(style.copy(fontSize = oneLine ?: fitted(words, style, room), textAlign = TextAlign.Center), if (oneLine != null) 1 else 2)
}

/**
 * Equal cells, [perRow] to a row, one of them chosen ([selected], or none
 * below 0): each on the frame of a choice at rest, and between those frames
 * and the words the one chosen frame, which slides from the last choice to
 * the next. Only its place is animated: nothing is composed on its way. As
 * [shapes] the cells are laid out for their size alone.
 */
@Composable
private fun ChoiceGrid(count: Int, selected: Int, perRow: Int, shape: Shape, shapes: Boolean, cell: @Composable (Int) -> Unit) {
    val t = AppTheme.template
    val motion = slide()
    val chosen = selected.coerceAtLeast(0)
    val column = animateFloatAsState((chosen % perRow).toFloat(), motion, label = "column")
    val line = animateFloatAsState((chosen / perRow).toFloat(), motion, label = "line")
    val lift = listOf(ShadowLayer(0.dp, 6.dp, 18.dp, (-8).dp, t.colors.primary.copy(alpha = 0.34f)))
    Layout(
        contents = listOf(
            { repeat(count) { Box(if (shapes) Modifier.skeleton(shape) else Modifier.choiceFrame(false, shape, restLine = t.colors.line.takeIf { !t.dark } ?: t.colors.lineStrong)) } },
            { if (selected >= 0) Box(Modifier.outerShadow(shape, lift).choiceFrame(true, shape)) },
            { repeat(count) { i -> if (shapes) Box(Modifier.alpha(0f)) { cell(i) } else cell(i) } },
        ),
        modifier = Modifier.fillMaxWidth().then(if (shapes) Modifier.clearAndSetSemantics { } else Modifier.selectableGroup()),
    ) { (rests, frames, cells), constraints ->
        val gap = PlansLayout.choiceGap.roundToPx()
        val width = (constraints.maxWidth - gap * (perRow - 1)) / perRow
        val height = cells.maxOfOrNull { it.maxIntrinsicHeight(width) } ?: 0
        val box = Constraints.fixed(width, height)
        val restP = rests.map { it.measure(box) }
        val frameP = frames.firstOrNull()?.measure(box)
        val cellP = cells.map { it.measure(box) }
        val lines = (count + perRow - 1) / perRow
        layout(constraints.maxWidth, height * lines + gap * (lines - 1).coerceAtLeast(0)) {
            fun x(at: Float) = ((width + gap) * at).roundToInt()
            fun y(at: Float) = ((height + gap) * at).roundToInt()
            restP.forEachIndexed { i, p -> p.placeRelative(x((i % perRow).toFloat()), y((i / perRow).toFloat())) }
            frameP?.placeRelative(x(column.value), y(line.value))
            cellP.forEachIndexed { i, p -> p.placeRelative(x((i % perRow).toFloat()), y((i / perRow).toFloat())) }
        }
    }
}

/** One choice of a [ChoiceGrid]: its [content] gives a little under the finger, and [tag] stands on its upper edge. */
@Composable
private fun ChoiceCell(
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    description: String? = null,
    tag: String? = null,
    tagAt: Alignment = Alignment.TopCenter,
    tagStyle: TextStyle = AppTheme.template.type.captionStrong,
    content: @Composable BoxScope.() -> Unit,
) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed && enabled, 0.96f)
    Box(
        Modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .selectable(selected = selected, interactionSource = interaction, indication = null, enabled = enabled, role = Role.RadioButton) {
                if (!selected) haptics(Touch.Select)
                onClick()
            }
            .then(if (description != null) Modifier.semantics(mergeDescendants = true) { contentDescription = description } else Modifier),
        contentAlignment = Alignment.TopCenter,
    ) {
        content()
        if (tag != null) {
            Box(
                Modifier
                    .align(tagAt)
                    .padding(end = if (tagAt == Alignment.TopCenter) 0.dp else PlansLayout.rowSide)
                    // Half of it above the card, however tall its words make it.
                    .graphicsLayer { translationY = -size.height / 2 }
                    .heightIn(min = PlansLayout.tag)
                    .background(t.paints.moneyFill, CircleShape)
                    .then(if (description != null) Modifier.clearAndSetSemantics { } else Modifier)
                    .padding(horizontal = PlansLayout.tagPadding),
                contentAlignment = Alignment.Center,
            ) {
                Text(tag, style = tagStyle, color = t.colors.onPrimary, maxLines = 1, softWrap = false)
            }
        }
    }
}

private fun TextMeasurer.widthOf(text: String, style: TextStyle): Float =
    if (text.isEmpty()) 0f else measure(text, style, maxLines = 1, softWrap = false).size.width.toFloat()

/** The largest size, from [style]'s down to [min] sp in half steps, at which every one of [texts] fits [room] on one line; null when none does. */
@Composable
internal fun largestFit(texts: List<String>, style: TextStyle, room: Dp, min: Float): TextUnit? {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return remember(texts, style, room, min, density) {
        val space = with(density) { room.toPx() }
        var size = style.fontSize.value
        while (size >= min) {
            if (texts.all { measurer.widthOf(it, style.copy(fontSize = size.sp)) <= space }) return@remember size.sp
            size -= FIT_STEP_SP
        }
        null
    }
}

/** The same for words that have to fit: down to about 9 sp of normal text, however large the text is set. */
@Composable
private fun fitted(texts: List<String>, style: TextStyle, room: Dp): TextUnit {
    val least = LEAST_SP / LocalDensity.current.fontScale.coerceAtLeast(1f)
    return largestFit(texts, style, room, least) ?: least.sp
}

/** From this text size on, a mark gives its room to the words. */
private const val LARGE_TEXT = 1.3f

/** So many cards share a row; the periods are cards only when they are exactly these. */
private const val CARDS_PER_ROW = 3

/** A pack's marks show how big it is beside its neighbours: one, two or three. */
private const val PACK_MARKS = 3

/** How far a tab's ground runs into its neighbour's, as a share of the tab. */
private const val TAB_BLEND = 0.12f

/** A tab's words are no smaller than this beside their marks. */
private const val TAB_MIN_SP = 11f
private const val LEAST_SP = 9f
private const val PERIOD_PRICE_SP = 21f
private const val PERIOD_PRICE_MIN_SP = 15f
private const val PERIOD_SMALL_MIN_SP = 10f
private const val PACK_PRICE_MIN_SP = 11f
private const val PACK_EACH_MIN_SP = 10f
private const val NAME_MIN_SP = 12f
private const val FIT_STEP_SP = 0.5f

/**
 * Text that never breaks inside a word: while its longest word is wider than
 * the space, or it needs more than [maxLines], the size steps down (to 12 sp
 * at least); what is longer still ends in an ellipsis. Server-sent names
 * ("Premium") in narrow cards would otherwise wrap as "Premiu / m".
 */
@Composable
fun WholeWordsText(text: String, style: TextStyle, modifier: Modifier = Modifier, maxLines: Int = 2, minLines: Int = 1) {
    val measurer = rememberTextMeasurer()
    BoxWithConstraints(modifier) {
        val available = constraints.maxWidth
        val fitting = remember(text, style, available, maxLines, LocalDensity.current) {
            val base = style.fontSize.value
            fun at(size: Float) = style.copy(fontSize = size.sp, lineHeight = if (style.lineHeight.isSpecified) style.lineHeight * (size / base) else style.lineHeight)
            val longest = text.split(' ').maxOf { measurer.widthOf(it, style) }
            var size = if (longest > available) base * available / longest else base
            while (size > NAME_MIN_SP && measurer.measure(text, at(size), constraints = Constraints(maxWidth = available)).lineCount > maxLines) size -= FIT_STEP_SP
            at(size.coerceAtLeast(NAME_MIN_SP))
        }
        Text(text, style = fitting, maxLines = maxLines, minLines = minLines.coerceAtMost(maxLines), overflow = TextOverflow.Ellipsis)
    }
}
