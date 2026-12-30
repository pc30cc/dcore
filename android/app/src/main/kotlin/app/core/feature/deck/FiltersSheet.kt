package app.core.feature.deck

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.LocalDistanceUnit
import app.core.feature.card.filterDistanceLabel
import app.core.feature.card.intentionLabel
import app.core.feature.card.rememberNumbers
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.DiscoveryPreferences
import app.core.model.FieldDef
import app.core.model.Intention
import app.core.model.PreferencesPatch
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppRangeSlider
import app.core.ui.components.AppSlider
import app.core.ui.components.AppSwitch
import app.core.ui.components.ChipRow
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.IconTile
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PrimaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.pressScale
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlin.math.max
import kotlin.math.roundToInt

/** A filter with bounds, such as the height; every other kind is a choice of options. */
internal const val RANGE_KIND = "number"

/**
 * What the sheet is set to. Nothing of it is sent before the button says so:
 * one `PATCH /v1/me/preferences` with what changed ([patch]), never one per
 * slider move (the server limits distance changes per day).
 */
@Stable
private class FilterChoices(private val start: DiscoveryPreferences, private val fields: List<FieldDef>) {
    var distance by mutableFloatStateOf(start.maxDistanceKm.coerceIn(Widening.MIN_DISTANCE_KM, Widening.MAX_DISTANCE_KM).toFloat())
    var wholeCountry by mutableStateOf(start.wholeCountry)
    var ages by mutableStateOf(start.ageMin.toFloat()..start.ageMax.toFloat())
    var verifiedOnly by mutableStateOf(start.verifiedOnly)
    var active by mutableIntStateOf(start.activeWithinDays.takeIf { it in ACTIVE_DAYS } ?: 0)
    var intents by mutableStateOf(start.intents.toSet())

    /** What the catalogue still offers: a filter or an option turned off since it was stored has no chip, so it never comes back. */
    var chosen by mutableStateOf(currentFilters(start.filters, fields).mapValues { it.value.toSet() })

    fun reset() {
        val defaults = DiscoveryPreferences()
        distance = defaults.maxDistanceKm.toFloat()
        wholeCountry = defaults.wholeCountry
        ages = defaults.ageMin.toFloat()..defaults.ageMax.toFloat()
        verifiedOnly = defaults.verifiedOnly
        active = defaults.activeWithinDays
        intents = defaults.intents.toSet()
        chosen = emptyMap()
    }

    /** Only what changed. The verified-only switch counts while it is shown ([verification]), the paid filters with the plan ([advanced]). */
    fun patch(advanced: Boolean, verification: Boolean): PreferencesPatch {
        val km = distance.roundToInt()
        val min = ages.start.roundToInt()
        val max = ages.endInclusive.roundToInt()
        return PreferencesPatch(
            maxDistanceKm = km.takeIf { it != start.maxDistanceKm },
            wholeCountry = wholeCountry.takeIf { it != start.wholeCountry },
            ageMin = min.takeIf { it != start.ageMin },
            ageMax = max.takeIf { it != start.ageMax },
            verifiedOnly = verifiedOnly.takeIf { verification && it != start.verifiedOnly },
            activeWithinDays = active.takeIf { it != start.activeWithinDays },
            intents = Intention.entries.filter { it in intents }.takeIf { intents != start.intents.toSet() },
            filters = filtersPatch(chosen, start.filters, fields, advanced),
        )
    }

    companion object {
        const val MIN_AGE_GAP = 2f
    }
}

/** What opens over the filters to choose from. */
private sealed interface Picking {
    data object Intents : Picking
    data class Options(val field: FieldDef) : Picking
    data class Range(val field: FieldDef) : Picking
}

/**
 * Who the deck shows (m03), each question on a card of its own: how far (or
 * anywhere in the country), the ages, who was here lately and is verified
 * (only while [verification] is on: a hidden switch is never sent), and
 * «بیشتر», the catalogue's filters: a row each with its value («هر چی» when
 * unset), opening its options or, for a range (height), a range slider. A
 * paid one ([FieldDef.premium]) carries a small gold crown without a plan
 * that has the advanced filters, and its row opens the paywall. The words at
 * the corner put every value back to the defaults; the button stays in
 * sight under the cards.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FiltersSheet(
    preferences: DiscoveryPreferences?,
    saving: Boolean,
    onApply: (PreferencesPatch) -> Unit,
    onDismiss: () -> Unit,
    /** The plan includes advanced filters; without it the paid filters' rows open the paywall. */
    advanced: Boolean = false,
    /** The config's filterable fields, paid and free: choices (single or multi) and ranges (number, with bounds); see [advancedFilterFields]. */
    advancedFields: List<FieldDef> = emptyList(),
    /** The account's country (ISO 3166), which «هر جای …» names in the reader's language. */
    country: String? = null,
    /** Names the intentions («دنبال چی باشه»), which every plan may filter by. */
    catalog: Catalog = Catalog(),
    /** Face verification is offered (`config.verification.enabled`): only then is the verified-only switch shown. */
    verification: Boolean = false,
    /** It was saved: the sheet leaves with its own motion. */
    leaving: Boolean = false,
) {
    val number = rememberNumbers()
    val choices = remember(preferences, advancedFields) { FilterChoices(preferences ?: DiscoveryPreferences(), advancedFields) }
    val intentions = Intention.entries.filter { it != Intention.Unknown }
        .filter { i -> catalog.intentions.isEmpty() || catalog.intentions.any { it.key == i.wire } }
        .mapNotNull { i -> intentionLabel(i, catalog)?.let { i to it } }
    var picking by remember { mutableStateOf<Picking?>(null) }

    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        LaunchedEffect(leaving) { if (leaving) close {} }
        Row(Modifier.fillMaxWidth().padding(start = Space.gutter, end = FilterLayout.resetEdge), verticalAlignment = Alignment.CenterVertically) {
            SheetTitle(brandString(R.string.filters_title), Modifier.weight(1f))
            TextAction(brandString(R.string.filters_reset), choices::reset, kind = TextActionKind.Neutral)
        }
        Column(
            Modifier
                .weight(1f, fill = false)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = Space.gutter, end = Space.gutter, top = FilterLayout.titleBelow, bottom = FilterLayout.fade),
            verticalArrangement = Arrangement.spacedBy(FilterLayout.between),
        ) {
            DistanceCard(choices, country, number)
            AgeCard(choices, number)
            ActivityCard(choices, verification)
            if (advancedFields.isNotEmpty() || intentions.isNotEmpty()) MoreCard(choices, intentions, advancedFields, advanced, number) { picking = it }
        }
        // The cards fade out under it: there is more below.
        val ground = AppTheme.template.colors.surfaceSheet
        PrimaryButton(
            brandString(R.string.filters_apply),
            { onApply(choices.patch(advanced, verification)) },
            loading = saving,
            modifier = Modifier
                .drawBehind {
                    val fade = FilterLayout.fade.toPx()
                    drawRect(Brush.verticalGradient(listOf(ground.copy(alpha = 0f), ground), startY = -fade, endY = 0f), Offset(-Space.gutter.toPx(), -fade), Size(size.width + 2 * Space.gutter.toPx(), fade))
                }
                .padding(start = Space.gutter, end = Space.gutter, top = FilterLayout.applyAbove, bottom = FilterLayout.applyBelow),
        )
    }

    when (val open = picking) {
        Picking.Intents -> PickSheet(brandString(R.string.filters_looking_for), { picking = null }) {
            ChipRow {
                intentions.forEach { (intention, label) ->
                    val on = intention in choices.intents
                    ChoiceChip(label = label, selected = on, onClick = { choices.intents = if (on) choices.intents - intention else choices.intents + intention })
                }
            }
        }
        is Picking.Options -> PickSheet(open.field.label, { picking = null }) { OptionChips(open.field, choices) }
        is Picking.Range -> PickSheet(open.field.label, { picking = null }) { RangeSlider(open.field, choices, number) }
        null -> Unit
    }
}

/** One question of the filters. */
@Composable
private fun FilterCard(title: String, content: @Composable ColumnScope.() -> Unit) {
    val t = AppTheme.template
    Column(
        Modifier
            .fillMaxWidth()
            .templateCard(RoundedCornerShape(t.radii.card))
            .padding(horizontal = FilterLayout.cardSide, vertical = FilterLayout.cardEdge),
    ) {
        Text(title, style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.semantics { heading() })
        content()
    }
}

@Composable
private fun DistanceCard(choices: FilterChoices, country: String?, number: (Int) -> String) {
    val haptics = rememberHaptics()
    val label = brandString(R.string.filters_distance)
    val value = filterDistanceLabel(choices.distance.roundToInt(), LocalDistanceUnit.current, number)
    val at = Track.Distance.at(choices.distance)
    FilterCard(label) {
        RidingValues(listOf(at), listOf(value), live = !choices.wholeCountry)
        AppSlider(
            value = at,
            onValueChange = { next ->
                val km = Track.Distance.value(next)
                if ((km / KM_TICK).toInt() != (choices.distance / KM_TICK).toInt()) haptics(Touch.Select)
                choices.distance = km
            },
            enabled = !choices.wholeCountry,
            label = label,
            valueText = value,
        )
        SwitchRow(
            countryName(country)?.let { brandString(R.string.filters_anywhere_in, it) } ?: brandString(R.string.filters_anywhere),
            choices.wholeCountry,
        ) { choices.wholeCountry = it }
    }
}

@Composable
private fun AgeCard(choices: FilterChoices, number: (Int) -> String) {
    val haptics = rememberHaptics()
    val label = brandString(R.string.filters_age)
    val ages = choices.ages
    val from = number(ages.start.roundToInt())
    val to = number(ages.endInclusive.roundToInt())
    val at = Track.Age.at(ages.start)..Track.Age.at(ages.endInclusive)
    FilterCard(label) {
        RidingValues(listOf(at.start, at.endInclusive), listOf(from, to))
        AppRangeSlider(
            value = at,
            onValueChange = { next ->
                val youngest = Track.Age.value(next.start)
                val oldest = Track.Age.value(next.endInclusive)
                // Keep at least a few years between the two ends.
                if (oldest - youngest >= FilterChoices.MIN_AGE_GAP) {
                    if (youngest.roundToInt() != ages.start.roundToInt() || oldest.roundToInt() != ages.endInclusive.roundToInt()) haptics(Touch.Select)
                    choices.ages = youngest..oldest
                }
            },
            label = label,
            startText = from,
            endText = to,
        )
    }
}

/** People here lately ("online now" is Explore's list, which a deck built ahead could not keep up with) and, where it is offered, the verified ones only. */
@Composable
private fun ActivityCard(choices: FilterChoices, verification: Boolean) {
    FilterCard(brandString(R.string.filters_active)) {
        ChipRow(Modifier.padding(top = Space.sm), group = true) {
            (listOf(0) + ACTIVE_DAYS).forEach { days ->
                ChoiceChip(activeLabel(days), selected = choices.active == days, onClick = { choices.active = days }, kind = ChoiceKind.Single)
            }
        }
        if (verification) SwitchRow(brandString(R.string.filters_verified_only), choices.verifiedOnly) { choices.verifiedOnly = it }
    }
}

@Composable
private fun MoreCard(
    choices: FilterChoices,
    intentions: List<Pair<Intention, String>>,
    fields: List<FieldDef>,
    advanced: Boolean,
    number: (Int) -> String,
    onPick: (Picking) -> Unit,
) {
    val paywall = LocalPaywall.current
    val close = LocalSheetClose.current
    val separator = brandString(R.string.profile_list_separator)
    val tints = AppTheme.template.tints.let { listOf(it.rose, it.sky, it.sand, it.mint, it.violet) }
    FilterCard(brandString(R.string.filters_more)) {
        Spacer(Modifier.height(FilterLayout.rowsAbove))
        if (intentions.isNotEmpty()) {
            // The server takes intentions from every plan, so this row never opens the paywall.
            val value = intentions.filter { it.first in choices.intents }.joinToString(separator) { it.second }
            FilterRow(AppIcons.Rings, AppTheme.template.tints.violet, brandString(R.string.filters_looking_for), value) { onPick(Picking.Intents) }
        }
        fields.forEachIndexed { index, field ->
            val picked = choices.chosen[field.key].orEmpty()
            val range = field.kind == RANGE_KIND
            val value = if (range) rangeText(field, picked, number).orEmpty() else field.options.filter { it.id in picked }.joinToString(separator) { it.label }
            val locked = field.premium && !advanced
            FilterRow(filterIcon(field.key), tints[index % tints.size], field.label, value, locked) {
                if (locked) {
                    // The plans come in over the sheet, and it goes down behind them.
                    paywall.plans(PaywallEntry.ADVANCED_FILTERS)
                    close {}
                } else {
                    onPick(if (range) Picking.Range(field) else Picking.Options(field))
                }
            }
        }
    }
}

/** One of the catalogue's filters: what it is and, under it, what is chosen («هر چی» when nothing is). A [locked] one carries the crown instead of the arrow. */
@Composable
private fun FilterRow(icon: ImageVector, tint: Tint, label: String, value: String, locked: Boolean = false, onClick: () -> Unit) {
    val t = AppTheme.template
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val press by pressScale(pressed, FilterLayout.PRESSED)
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = FilterLayout.row)
            .graphicsLayer {
                scaleX = press
                scaleY = press
            }
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .padding(vertical = FilterLayout.rowEdge),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconTile(icon, tint)
        Column(Modifier.weight(1f).padding(horizontal = Space.md)) {
            Text(label, style = t.type.bodyStrong, color = t.colors.text)
            Text(
                value.ifEmpty { brandString(R.string.filters_any) },
                style = t.type.bodySm,
                color = if (value.isEmpty()) t.colors.text3 else t.colors.primary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (locked) PaidCrown() else Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(FilterLayout.chevron))
    }
}

/** What a plan opens, said by one small gold crown; to TalkBack it is the word («اشتراک»). */
@Composable
private fun PaidCrown() {
    val gold = AppTheme.template.tints.sand
    val word = brandString(R.string.filters_paid)
    Box(
        Modifier.size(FilterLayout.crownDisc).background(gold.fill, CircleShape).semantics { text = AnnotatedString(word) },
        contentAlignment = Alignment.Center,
    ) { Icon(DeckIcons.Crown, contentDescription = null, tint = gold.ink, modifier = Modifier.size(FilterLayout.crown)) }
}

/** The icon a field of the catalogue is known by; a newer one gets the spark. */
private fun filterIcon(key: String): ImageVector = when (key) {
    "height" -> AppIcons.Height
    "education" -> AppIcons.Education
    "smoking", "drinking" -> AppIcons.NoSmoking
    "zodiac" -> AppIcons.Libra
    "pets" -> AppIcons.Paw
    "languages" -> AppIcons.Globe
    "religion", "religiosity" -> AppIcons.Book
    "marital", "marital_status", "children", "kids" -> AppIcons.People
    else -> AppIcons.Sparkle
}

/** A row whose whole width is the switch, for a large target and one TalkBack stop. */
@Composable
private fun SwitchRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    val t = AppTheme.template
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = FilterLayout.switchRow)
            .toggleable(value = checked, role = Role.Switch, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = t.type.body, color = t.colors.text, modifier = Modifier.weight(1f))
        AppSwitch(checked = checked, onCheckedChange = null)
    }
}

/**
 * A slider's values, each riding over its own thumb ([at], 0 to 1 along the
 * track): inside the card at both ends, and never over one another. The
 * thumbs themselves say them to TalkBack. Off ([live] false) they go grey
 * with the slider.
 */
@Composable
private fun RidingValues(at: List<Float>, texts: List<String>, live: Boolean = true) {
    Layout(
        content = { texts.forEach { ValueBubble(it, live) } },
        modifier = Modifier.fillMaxWidth().padding(top = FilterLayout.bubblesAbove),
    ) { measurables, constraints ->
        val width = constraints.maxWidth
        val bubbles = measurables.map { it.measure(Constraints(maxWidth = width)) }
        val gap = FilterLayout.bubbleGap.roundToPx()
        val places = bubbles.mapIndexed { i, b -> (at[i] * width - b.width / 2f).roundToInt().coerceIn(0, max(0, width - b.width)) }.toIntArray()
        if (bubbles.size == 2) {
            val (a, b) = bubbles
            val over = places[0] + a.width + gap - places[1]
            if (over > 0) {
                val room = width - a.width - gap - b.width
                places[0] = (places[0] - over / 2).coerceIn(0, max(0, room))
                places[1] = places[0] + a.width + gap
            }
        }
        layout(width, bubbles.maxOfOrNull { it.height } ?: 0) { bubbles.forEachIndexed { i, b -> b.placeRelative(places[i], 0) } }
    }
}

@Composable
private fun ValueBubble(text: String, live: Boolean) {
    val t = AppTheme.template
    val fill by animateColorAsState(if (live) t.tints.violet.fill else t.colors.surface2, tween(Motion.SHORT_MS), label = "bubble")
    val ink by animateColorAsState(if (live) t.tints.violet.ink else t.colors.text3, tween(Motion.SHORT_MS), label = "bubble ink")
    Text(
        text,
        style = t.type.chipStrong,
        color = ink,
        maxLines = 1,
        modifier = Modifier
            .semantics { hideFromAccessibility() }
            .background(fill, CircleShape)
            .padding(horizontal = FilterLayout.bubbleSide, vertical = FilterLayout.bubbleEdge),
    )
}

/** One filter's choices over the filters, taken at once: its button only closes it. */
@Composable
private fun PickSheet(title: String, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Sheet(onDismiss) {
        val close = LocalSheetClose.current
        SheetTitle(title)
        Spacer(Modifier.height(FilterLayout.pickTitleBelow))
        content()
        Spacer(Modifier.height(FilterLayout.pickDoneAbove))
        PrimaryButton(brandString(R.string.action_ok), { close {} })
    }
}

@Composable
private fun OptionChips(field: FieldDef, choices: FilterChoices) {
    val picked = choices.chosen[field.key].orEmpty()
    ChipRow {
        field.options.forEach { option ->
            val on = option.id in picked
            ChoiceChip(
                label = option.label,
                selected = on,
                onClick = { choices.chosen = choices.chosen + (field.key to if (on) picked - option.id else picked + option.id) },
            )
        }
    }
}

@Composable
private fun RangeSlider(field: FieldDef, choices: FilterChoices, number: (Int) -> String) {
    val low = field.min ?: return
    val high = field.max ?: return
    val haptics = rememberHaptics()
    val picked = choices.chosen[field.key].orEmpty().sorted()
    val span = low.toFloat()..high.toFloat()
    var range by remember(field.key) { mutableStateOf((picked.getOrNull(0) ?: low).toFloat()..(picked.getOrNull(1) ?: high).toFloat()) }
    val from = number(range.start.roundToInt())
    val to = number(range.endInclusive.roundToInt())
    RidingValues(listOf(span.share(range.start), span.share(range.endInclusive)), listOf(from, to))
    AppRangeSlider(
        value = range,
        onValueChange = { next ->
            val a = next.start.roundToInt()
            val b = next.endInclusive.roundToInt()
            // Two distinct ends: the server takes [min, max]; the whole span is no filter at all.
            if (b > a) {
                if (a != range.start.roundToInt() || b != range.endInclusive.roundToInt()) haptics(Touch.Select)
                range = next
                choices.chosen = if (a <= low && b >= high) choices.chosen - field.key else choices.chosen + (field.key to setOf(a, b))
            }
        },
        valueRange = span,
        label = field.label,
        startText = from,
        endText = to,
    )
}

/** Where [value] stands along the range, 0 to 1. */
private fun ClosedFloatingPointRange<Float>.share(value: Float): Float = ((value - start) / (endInclusive - start)).coerceIn(0f, 1f)

/**
 * Values along a slider from 0 to 1. Those most people choose among, up to
 * [bend], take [share] of the way, so that a finger can tell one year or a
 * few kilometres from the next; the rest stand closer together.
 */
internal class Track(private val low: Float, private val bend: Float, private val high: Float, private val share: Float) {
    fun at(value: Float): Float = when {
        value <= bend -> (value - low) / (bend - low) * share
        else -> share + (value - bend) / (high - bend) * (1f - share)
    }.coerceIn(0f, 1f)

    fun value(at: Float): Float = if (at <= share) low + at / share * (bend - low) else bend + (at - share) / (1f - share) * (high - bend)

    companion object {
        val Distance = Track(low = Widening.MIN_DISTANCE_KM.toFloat(), bend = 100f, high = Widening.MAX_DISTANCE_KM.toFloat(), share = 0.72f)
        val Age = Track(low = Widening.MIN_AGE.toFloat(), bend = 50f, high = Widening.MAX_AGE.toFloat(), share = 0.8f)
    }
}

/** The distance ticks under the finger every so many kilometres. */
private const val KM_TICK = 5f

private object FilterLayout {
    /** The words at the corner end on the gutter: their own padding is less than it. */
    val resetEdge = 8.dp
    val titleBelow = 8.dp
    val between = 12.dp
    val cardSide = 16.dp
    val cardEdge = 16.dp
    val fade = 20.dp
    val applyAbove = 4.dp
    val applyBelow = 20.dp

    val row = 60.dp
    val rowEdge = 6.dp
    val rowsAbove = 6.dp
    const val PRESSED = 0.98f
    val chevron = 20.dp
    val crownDisc = 26.dp
    val crown = 15.dp
    val switchRow = 48.dp

    val bubblesAbove = 10.dp
    val bubbleSide = 10.dp
    val bubbleEdge = 3.dp
    val bubbleGap = 4.dp

    val pickTitleBelow = 12.dp
    val pickDoneAbove = 20.dp
}
