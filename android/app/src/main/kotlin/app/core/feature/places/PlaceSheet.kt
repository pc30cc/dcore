package app.core.feature.places

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedContentTransitionScope.SlideDirection
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.Numerals
import app.core.i18n.brandPlural
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.places.Place
import app.core.places.Places
import app.core.places.Province
import app.core.places.Town
import app.core.places.rememberPlaces
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppIconButton
import app.core.ui.components.ChipRow
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.HelperLine
import app.core.ui.components.IconButtonKind
import app.core.ui.components.LocalRowReach
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.SectionLabel
import app.core.ui.components.SheetTitle
import app.core.ui.components.SoftSearch
import app.core.ui.components.evenLines
import app.core.ui.components.reaching
import app.core.ui.components.rowLine
import app.core.ui.components.softEdges
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics

/**
 * The app's one way to choose a place: a province of Iran and then a city of
 * it, or either by its name. It is where somebody lives (sign-up and
 * settings), where a trip goes and, with [onProvince], where somebody is
 * from, which may be a whole province.
 *
 * A tap is the choice: its row waits while it is kept ([saving]), and the
 * sheet leaves once it is ([saved]). Codes are [Place.code]s: [chosen] is
 * what stands now, shown first, and [onClear] takes it away. [head] stands
 * over the search (how long a trip is).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PlaceSheet(
    title: String,
    onDismiss: () -> Unit,
    onTown: (Town) -> Unit,
    body: String? = null,
    chosen: String? = null,
    saving: String? = null,
    saved: Boolean = false,
    error: String? = null,
    onProvince: ((Province) -> Unit)? = null,
    onClear: (() -> Unit)? = null,
    head: (@Composable ColumnScope.() -> Unit)? = null,
) {
    val height = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() } * PlaceLayout.HEIGHT
    AppBottomSheet(onDismissRequest = onDismiss, dismissible = saving == null) {
        val close = LocalSheetClose.current
        LaunchedEffect(saved) { if (saved) close {} }
        PlaceChoice(rememberPlaces(), title, onTown, Modifier.height(height), body, chosen, saving, error, onProvince, onClear, head)
    }
}

/** What [PlaceSheet] holds: the whole country, and over it the page of the province that was opened. */
@Composable
internal fun PlaceChoice(
    places: Places?,
    title: String,
    onTown: (Town) -> Unit,
    modifier: Modifier = Modifier,
    body: String? = null,
    chosen: String? = null,
    saving: String? = null,
    error: String? = null,
    onProvince: ((Province) -> Unit)? = null,
    onClear: (() -> Unit)? = null,
    head: (@Composable ColumnScope.() -> Unit)? = null,
) {
    // A province's id; none is open at first.
    var open by rememberSaveable { mutableIntStateOf(NONE) }
    var query by rememberSaveable { mutableStateOf("") }
    val country = rememberLazyListState()
    val still = LocalReducedMotion.current
    val pick = Picking(places?.of(chosen), saving, onTown, onProvince) {
        query = ""
        open = it.id
    }
    val back = {
        query = ""
        open = NONE
    }
    BackHandler(enabled = open != NONE && saving == null, onBack = back)
    CompositionLocalProvider(LocalRowReach provides Space.gutter) {
        AnimatedContent(
            targetState = open,
            modifier = modifier,
            transitionSpec = {
                val fades = fadeIn(tween(if (still) Motion.REDUCED_MS else Motion.MEDIUM_MS)) togetherWith fadeOut(tween(if (still) Motion.REDUCED_MS else Motion.SHORT_MS))
                if (still) return@AnimatedContent fades
                // A province's page comes from the end and leaves the way it came.
                val way = if (targetState != NONE) SlideDirection.Start else SlideDirection.End
                (slideIntoContainer(way, tween(Motion.LONG_MS, easing = Motion.EmphasizedDecelerate)) { it / PlaceLayout.SLIDE } + fades.targetContentEnter) togetherWith
                    (slideOutOfContainer(way, tween(Motion.LONG_MS, easing = Motion.Standard)) { it / PlaceLayout.SLIDE } + fades.initialContentExit)
            },
            label = "place",
        ) { id ->
            val province = places?.province(id)
            Column(Modifier.fillMaxSize().padding(horizontal = Space.gutter)) {
                if (places != null && province != null) {
                    ProvincePage(places, province, query, { query = it }, error, pick, back)
                } else {
                    CountryPage(places, title, body, query, { query = it }, error, pick, onClear, country, head)
                }
            }
        }
    }
}

/** What the rows of the picker need: what stands ([now]), what is on its way ([saving]), and what a tap does ([whole]: a province may be chosen itself). */
private class Picking(val now: Place?, val saving: String?, val town: (Town) -> Unit, val whole: ((Province) -> Unit)?, val open: (Province) -> Unit) {
    val idle: Boolean get() = saving == null
}

private const val NONE = 0

// MARK: - The country

/** The first page: the search, what stands now, the big cities and the provinces; the places a name finds once one is typed. */
@Composable
private fun ColumnScope.CountryPage(
    places: Places?,
    title: String,
    body: String?,
    query: String,
    onQuery: (String) -> Unit,
    error: String?,
    pick: Picking,
    onClear: (() -> Unit)?,
    list: LazyListState,
    head: (@Composable ColumnScope.() -> Unit)?,
) {
    val t = AppTheme.template
    SheetTitle(title)
    if (body != null) Text(body, style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.padding(top = PlaceLayout.bodyTop))
    Spacer(Modifier.height(if (body != null) PlaceLayout.bodyBottom else PlaceLayout.gap))
    if (head != null) {
        head()
        Spacer(Modifier.height(PlaceLayout.headBottom))
    }
    SoftSearch(query, onQuery, brandString(R.string.places_search), Modifier.fillMaxWidth(), clearable = true)
    if (error != null) HelperLine(error, Modifier.padding(top = PlaceLayout.gap), error = true)
    if (places == null) return
    PlaceList(places, query, near = null, pick, list) {
        if (pick.now != null) item(key = "now") { PlaceStanding(pick.now, brandString(R.string.places_now), Modifier.padding(top = PlaceLayout.gap), onClear) }
        item(key = "big") {
            SectionLabel(brandString(R.string.places_big), Modifier.padding(top = PlaceLayout.sectionTop, bottom = PlaceLayout.gap))
            ChipRow(group = true) {
                places.biggest.forEach { town ->
                    ChoiceChip(town.name, selected = town.code == (pick.saving ?: pick.now?.code), onClick = { pick.town(town) }, kind = ChoiceKind.Single, enabled = pick.idle)
                }
            }
        }
        item(key = "provinces") { SectionLabel(brandString(R.string.places_provinces), Modifier.padding(top = PlaceLayout.sectionTop, bottom = PlaceLayout.labelBottom)) }
        itemsIndexed(places.provinces, key = { _, province -> province.code }) { index, province ->
            ProvinceRow(province, remember(province) { province.towns.take(PlaceLayout.NAMED).map { it.name } }.joinToString(brandString(R.string.profile_list_separator)), pick, divider = index > 0)
        }
    }
}

/** A place that stands: its province's shape on a tile, its name and what is said of it; a check, or [onClear], which takes it away. */
@Composable
internal fun PlaceStanding(place: Place, about: String, modifier: Modifier = Modifier, onClear: (() -> Unit)? = null) {
    val t = AppTheme.template
    Row(modifier.fillMaxWidth().heightIn(min = PlaceLayout.tileRow), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PlaceLayout.rowGap)) {
        ProvinceTile(place.within)
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}) {
            Text(if (place is Province) brandString(R.string.places_province, place.name) else place.name, style = t.type.bodyStrong, color = t.colors.text)
            Text(about, style = t.type.bodySm, color = t.colors.text3)
        }
        if (onClear != null) {
            AppIconButton(AppIcons.Close, brandString(R.string.places_clear), onClear, kind = IconButtonKind.Tonal, size = PlaceLayout.disc, iconSize = PlaceLayout.discIcon, tint = t.colors.text2)
        } else {
            Icon(AppIcons.Check, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(PlaceLayout.check))
        }
    }
}

/** A province in a list: its shape, its name and what tells it apart ([about]); a tap opens it. */
@Composable
private fun ProvinceRow(province: Province, about: String, pick: Picking, divider: Boolean, name: String = province.name) {
    val t = AppTheme.template
    val reach = LocalRowReach.current
    Row(
        Modifier
            .fillMaxWidth()
            .then(if (divider) Modifier.rowLine(t.colors.line, PlaceLayout.tile + PlaceLayout.rowGap) else Modifier)
            .reaching(reach)
            .heightIn(min = PlaceLayout.tileRow)
            .clickable(enabled = pick.idle, role = Role.Button) { pick.open(province) }
            .padding(horizontal = reach, vertical = Space.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PlaceLayout.rowGap),
    ) {
        ProvinceTile(province)
        Column(Modifier.weight(1f)) {
            Text(name, style = t.type.bodyStrong, color = t.colors.text)
            Text(about, style = t.type.bodySm, color = t.colors.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(PlaceLayout.chevron))
    }
}

// MARK: - A province

/** A province's own page: where it lies in the country, and its cities, the bigger ones first and then all of them by the alphabet. */
@Composable
private fun ColumnScope.ProvincePage(places: Places, province: Province, query: String, onQuery: (String) -> Unit, error: String?, pick: Picking, back: () -> Unit) {
    val typing = remember { MutableInteractionSource() }
    val focused by typing.collectIsFocusedAsState()
    ProvinceHead(places, province, pick.now as? Town, small = focused || query.isNotEmpty(), back)
    SoftSearch(query, onQuery, brandString(R.string.places_search_city), Modifier.fillMaxWidth(), clearable = true, interaction = typing)
    if (error != null) HelperLine(error, Modifier.padding(top = PlaceLayout.gap), error = true)
    PlaceList(places, query, near = province, pick, rememberLazyListState()) {
        if (pick.whole != null) item(key = "whole") { WholeRow(province, pick, pick.whole) }
        val many = province.towns.size > PlaceLayout.FEW
        item(key = "first") { SectionLabel(brandString(if (many) R.string.places_bigger else R.string.places_cities), Modifier.padding(top = PlaceLayout.sectionTop, bottom = PlaceLayout.labelBottom)) }
        val first = if (many) province.towns.take(PlaceLayout.BIGGER) else province.towns
        itemsIndexed(first, key = { _, town -> "first ${town.id}" }) { index, town ->
            TownRow(town, brandString(R.string.places_capital).takeIf { town.id == province.capital }, pick, divider = index > 0)
        }
        if (many) {
            item(key = "all") { SectionLabel(brandString(R.string.places_all), Modifier.padding(top = PlaceLayout.sectionTop, bottom = PlaceLayout.labelBottom)) }
            itemsIndexed(province.townsByName, key = { _, town -> town.id }) { index, town -> TownRow(town, null, pick, divider = index > 0) }
        }
    }
}

/**
 * The way back, the province's name and how many cities it has, beside the
 * map of the country with the province lit on it. While a name is typed
 * there is less room: one [small] line, without the map.
 */
@Composable
private fun ProvinceHead(places: Places, province: Province, chosen: Town?, small: Boolean, back: () -> Unit) {
    val t = AppTheme.template
    val still = LocalReducedMotion.current
    val fade = if (still) Motion.REDUCED_MS else Motion.MEDIUM_MS
    val count = brandPlural(R.plurals.places_count, province.towns.size, Numerals.format(province.towns.size, screenLanguage()))
    val pin = chosen?.takeIf { it.within === province } ?: places.town(province.capital)
    AnimatedContent(
        small,
        transitionSpec = { fadeIn(tween(fade)) togetherWith fadeOut(tween(fade)) using if (still) null else SizeTransform { _, _ -> tween(Motion.MEDIUM_MS, easing = Motion.Standard) } },
        label = "province",
    ) { line ->
        if (line) {
            Row(Modifier.fillMaxWidth().heightIn(min = Space.minTouch).padding(bottom = PlaceLayout.gap), verticalAlignment = Alignment.CenterVertically) {
                BackDisc(back)
                Text(province.name, style = t.type.h2, color = t.colors.text, modifier = Modifier.weight(1f).semantics { heading() })
            }
        } else {
            Row(Modifier.fillMaxWidth().padding(bottom = PlaceLayout.mapBottom)) {
                Column(Modifier.weight(1f)) {
                    BackDisc(back)
                    Text(province.name, style = t.type.h1.evenLines(), color = t.colors.text, modifier = Modifier.padding(top = PlaceLayout.nameTop).semantics { heading() })
                    Text(count, style = t.type.bodySm, color = t.colors.text3, modifier = Modifier.padding(top = PlaceLayout.bodyTop))
                }
                CountryMap(places, province, pin, Modifier.width(PlaceLayout.map))
            }
        }
    }
}

/** Back to the whole country: the sheet's own disc, at the start. */
@Composable
private fun BackDisc(onBack: () -> Unit) {
    AppIconButton(
        AppIcons.Back,
        brandString(R.string.places_back),
        onBack,
        // The disc, not its 48 dp target, stands on the sheet's edge.
        Modifier.offset(x = -(Space.minTouch - PlaceLayout.disc) / 2),
        kind = IconButtonKind.Tonal,
        size = PlaceLayout.disc,
        iconSize = PlaceLayout.backIcon,
        tint = AppTheme.template.colors.text2,
    )
}

/** The province itself, for somebody who is from there and names no city. */
@Composable
private fun WholeRow(province: Province, pick: Picking, choose: (Province) -> Unit) {
    val t = AppTheme.template
    Choice(province, pick, { choose(province) }, divider = false, Modifier.padding(top = PlaceLayout.gap), PlaceLayout.tileRow) {
        Column(Modifier.weight(1f)) {
            Text(brandString(R.string.places_province, province.name), style = t.type.bodyStrong, color = t.colors.text)
            Text(brandString(R.string.places_whole), style = t.type.bodySm, color = t.colors.text3)
        }
    }
}

/** A city in a list, with [about] it at the end of its row. */
@Composable
private fun TownRow(town: Town, about: String?, pick: Picking, divider: Boolean) {
    val t = AppTheme.template
    Choice(town, pick, { pick.town(town) }, divider) {
        Text(town.name, style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.weight(1f))
        if (about != null) Text(about, style = t.type.bodySm, color = t.colors.text3, maxLines = 1)
    }
}

/** A row that is a choice: the one that stands has a check, the one on its way shows the wait. */
@Composable
private fun Choice(place: Place, pick: Picking, choose: () -> Unit, divider: Boolean, modifier: Modifier = Modifier, height: Dp = PlaceLayout.row, content: @Composable RowScope.() -> Unit) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val reach = LocalRowReach.current
    val stands = place.code == pick.now?.code
    Row(
        modifier
            .fillMaxWidth()
            .then(if (divider) Modifier.rowLine(t.colors.line, 0.dp) else Modifier)
            .reaching(reach)
            .heightIn(min = height)
            .selectable(selected = stands, enabled = pick.idle, role = Role.RadioButton) {
                haptics(Touch.Select)
                choose()
            }
            .padding(horizontal = reach, vertical = Space.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PlaceLayout.rowGap),
    ) {
        content()
        if (place.code == pick.saving) {
            CircularProgressIndicator(color = t.colors.primary, strokeWidth = 2.dp, modifier = Modifier.size(PlaceLayout.wait))
        } else if (stands) {
            Icon(AppIcons.Check, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(PlaceLayout.check))
        }
    }
}

// MARK: - The list, and what a name finds

/** The rows of a page ([rest]), or what [query] finds in the whole country, those of the province [near] before others. */
@Composable
private fun ColumnScope.PlaceList(places: Places, query: String, near: Province?, pick: Picking, list: LazyListState, rest: LazyListScope.() -> Unit) {
    val t = AppTheme.template
    val asked = query.isNotBlank()
    val found = remember(places, query, near) { if (asked) places.search(query, near) else null }
    // The best match is the first row, wherever the list was.
    LaunchedEffect(query) { if (asked) list.scrollToItem(0) }
    LazyColumn(
        Modifier.weight(1f).fillMaxWidth().softEdges(list, t.colors.surfaceSheet, LocalRowReach.current),
        state = list,
        contentPadding = PaddingValues(bottom = PlaceLayout.listBottom),
    ) {
        if (found == null) {
            rest()
        } else if (found.none) {
            item(key = "none") {
                Column(Modifier.fillMaxWidth().padding(top = PlaceLayout.sectionTop)) {
                    Text(brandString(R.string.places_none), style = t.type.bodyStrong, color = t.colors.text)
                    Text(brandString(R.string.places_none_hint), style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.padding(top = PlaceLayout.bodyTop))
                }
            }
        } else {
            itemsIndexed(found.provinces, key = { _, province -> province.code }) { index, province ->
                ProvinceRow(province, brandPlural(R.plurals.places_count, province.towns.size, Numerals.format(province.towns.size, screenLanguage())), pick, divider = index > 0, brandString(R.string.places_province, province.name))
            }
            itemsIndexed(found.towns, key = { _, town -> town.id }) { index, town ->
                TownRow(town, brandString(R.string.places_province, town.within.name), pick, divider = index > 0 || found.provinces.isNotEmpty())
            }
        }
    }
}

private object PlaceLayout {
    /** How much of the window the sheet takes: the same on every page, so nothing jumps. */
    const val HEIGHT = 0.92f
    const val SLIDE = 4
    val gap = 8.dp
    val bodyTop = 2.dp
    val bodyBottom = 14.dp
    val headBottom = 16.dp
    val sectionTop = 20.dp
    val labelBottom = 4.dp
    val listBottom = 30.dp
    val row = 52.dp
    val tileRow = 62.dp
    val tile = 44.dp
    val rowGap = 14.dp
    val chevron = 18.dp
    val check = 20.dp
    val wait = 18.dp
    val disc = 34.dp
    val discIcon = 16.dp
    val backIcon = 20.dp
    val nameTop = 6.dp
    val map = 148.dp
    val mapBottom = 14.dp
    /** Cities named under a province in the list. */
    const val NAMED = 3
    /** The bigger cities before all of them, in a province with more than [FEW]. */
    const val BIGGER = 6
    const val FEW = 10
}
