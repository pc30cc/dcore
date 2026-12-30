package app.core.feature.social

import androidx.annotation.StringRes
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridItemScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.IntState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.feature.card.NameAgeLine
import app.core.feature.card.cityText
import app.core.feature.card.distanceText
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.feature.likes.HeartRefreshBox
import app.core.feature.likes.InkOnWhite
import app.core.feature.likes.PersonTileLayout
import app.core.feature.likes.TileBox
import app.core.i18n.AppLanguage
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.model.SocialCard
import app.core.ui.components.EmptyState
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.Pill
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.glassSource
import app.core.ui.components.photoOrigin
import app.core.ui.components.pressScale
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.components.rememberPhotoOrigin
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlin.math.roundToInt

/**
 * People as tall photo tiles in two columns, under a header [top] high: their
 * places while the first page is on its way, the next page as the last tiles
 * come into view, and [nobody] where there is no one. In a sheet ([onRefresh]
 * null) nothing is pulled and the list is as high as it needs to be.
 */
@Composable
internal fun PeopleList(
    people: PeopleState,
    onMore: () -> Unit,
    onRetry: () -> Unit,
    @StringRes empty: Int,
    modifier: Modifier = Modifier,
    top: Dp = 0.dp,
    list: LazyGridState = rememberLazyGridState(),
    /** They waved: their tiles have the capsule that answers it. */
    waved: Boolean = false,
    side: Dp = Space.gutter,
    /** Something this account has to know first, over the people. */
    lead: (@Composable () -> Unit)? = null,
    onRefresh: (() -> Unit)? = null,
    nobody: @Composable () -> Unit = { EmptyState(brandString(empty)) },
    row: @Composable (SocialCard) -> Unit,
) {
    val fill = if (onRefresh != null) Modifier.fillMaxSize() else Modifier.fillMaxWidth()
    val pages: @Composable (Modifier) -> Unit = { at ->
        StandingPages(standing(people.status, people.cards.isEmpty()), at.then(fill)) { now ->
            when (now) {
                Standing.Waiting, Standing.Listed -> Tiles(people, onMore, waved, top, side, list, lead, fill, row)
                Standing.Nobody -> OnPage(top, onRefresh != null, lead, nobody)
                Standing.Offline, Standing.Failed -> OnPage(top, onRefresh != null, null) { NotRead(now, onRetry) }
            }
        }
    }
    if (onRefresh == null) pages(modifier) else HeartRefreshBox(people.refreshing, onRefresh, modifier.fillMaxSize(), below = top) { pages(Modifier) }
}

/** What is said without a list: in the middle of the page under its header, or simply there in a sheet. */
@Composable
private fun OnPage(top: Dp, page: Boolean, lead: (@Composable () -> Unit)?, content: @Composable () -> Unit) {
    if (page) Box(Modifier.padding(top = top)) { PageSays(cardsOver(listOfNotNull(lead)), content) } else content()
}

@Composable
private fun Tiles(
    people: PeopleState,
    onMore: () -> Unit,
    waved: Boolean,
    top: Dp,
    side: Dp,
    list: LazyGridState,
    lead: (@Composable () -> Unit)?,
    modifier: Modifier,
    row: @Composable (SocialCard) -> Unit,
) {
    val waiting = people.cards.isEmpty()
    val loading = brandString(R.string.ui_loading)
    val shape = RoundedCornerShape(AppTheme.template.radii.card)
    ReadOn(
        people.nextCursor,
        people.moreFailed,
        lastSeen = { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index },
        count = { list.layoutInfo.totalItemsCount },
        onMore,
    )
    LazyVerticalGrid(
        columns = GridCells.Adaptive(tileMin()),
        state = list,
        modifier = modifier
            .testTag(if (waiting) SKELETON_TAG else LIST_TAG)
            .then(if (waiting) Modifier.semantics { contentDescription = loading } else Modifier),
        contentPadding = PaddingValues(start = side, end = side, top = top + SocialListLayout.first, bottom = pageEnd()),
        horizontalArrangement = Arrangement.spacedBy(SocialListLayout.tileGap),
        verticalArrangement = Arrangement.spacedBy(SocialListLayout.tileGap),
        userScrollEnabled = !waiting,
    ) {
        if (lead != null) item(key = "lead", span = { GridItemSpan(maxLineSpan) }, contentType = "lead") { Box(tileMotion()) { lead() } }
        if (waiting) {
            items(SocialListLayout.TILES, key = { "place:$it" }, contentType = { "place" }) { Box(tileMotion().personTile(waved).skeleton(shape)) }
        } else {
            items(people.cards, key = { it.id }, contentType = { "person" }) { card -> Box(tileMotion()) { row(card) } }
            if (people.nextCursor != null) item(key = "more", span = { GridItemSpan(maxLineSpan) }, contentType = "more") { MoreRow(people.moreFailed, onMore) }
        }
    }
}

/** Two tiles beside each other on every phone, and one where large letters would leave a small one no room for a name. */
@Composable
private fun tileMin(): Dp = SocialListLayout.tileMin * LocalDensity.current.fontScale.coerceIn(1f, SocialListLayout.TILE_GROWS)

/**
 * As high as a tile of the Likes page, and higher by the capsule that answers
 * a wave ([waved]) and by what large letters take: the face stays clear of
 * them.
 */
@Composable
private fun Modifier.personTile(waved: Boolean): Modifier {
    val larger = LocalDensity.current.fontScale.coerceIn(1f, PeopleLayout.GROWS) - 1f
    val more = PeopleLayout.words * larger + if (waved) PeopleLayout.capsule else 0.dp
    return fillMaxWidth().layout { measurable, constraints ->
        val width = constraints.maxWidth
        val height = (width / PersonTileLayout.ASPECT).roundToInt() + more.roundToPx()
        val tile = measurable.measure(Constraints.fixed(width, height))
        layout(width, height) { tile.place(0, 0) }
    }
}

@Composable
private fun LazyGridItemScope.tileMotion(): Modifier {
    val still = LocalReducedMotion.current
    return Modifier.animateItem(fadeInSpec = tween(if (still) Motion.REDUCED_MS else Motion.SHORT_MS), placementSpec = placeMotion(), fadeOutSpec = tween(if (still) Motion.REDUCED_MS else Motion.MEDIUM_MS))
}

/**
 * Somebody nearby: their photo with «نام، سن», the badge, their line, and
 * one thing they are up for. A round of glass with a hand on it waves at
 * them, once ([WaveDisc]); one who waved first ([onHide] given) is answered
 * with the white capsule instead, or hidden without a word. A tap opens
 * them, the photo flying into the page.
 */
@Composable
internal fun PersonRow(
    card: SocialCard,
    labels: Map<Int, String>,
    state: SocialUiState,
    onOpen: () -> Unit,
    onWave: () -> Unit,
    onHide: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val radius = AppTheme.template.radii.card
    val number = rememberNumbers()
    val comma = comma()
    val name = isolate(card.name)
    val origin = rememberPhotoOrigin()
    val origins = LocalPhotoOrigins.current
    val glass = rememberGlassBackdrop()
    val here = animateFloatAsState(if (origin.away) 0f else 1f, tween(Motion.SHORT_MS), label = "words")
    val words = remember { mutableIntStateOf(0) }
    val waved = card.id in state.saidHello
    val upFor = card.purposes.filter { it in labels }.sortedByDescending { it == state.purpose }
    val where = whereText(card)
    TileBox(
        shape = RoundedCornerShape(radius),
        label = brandString(R.string.social_more, name),
        description = listOfNotNull(name, card.age?.let(number)).joinToString(comma),
        state = listOfNotNull(
            brandString(R.string.social_waved_at_you).takeIf { card.wavedAtYou && onHide == null },
            where,
            upFor.mapNotNull { labels[it] }.joinToString(comma).takeIf { it.isNotEmpty() },
            card.line,
        ).joinToString(". ").ifEmpty { null },
        onClick = {
            origins.leaveFrom(origin)
            onOpen()
        },
        modifier = modifier.personTile(waved = onHide != null).testTag(ROW_TAG_PREFIX + card.id),
    ) {
        Box(Modifier.matchParentSize().photoOrigin(origin, radius).glassSource(glass).darkUnder(words)) {
            PhotoImage(card.photos.firstOrNull(), null, Modifier.fillMaxSize(), alignment = PersonTileLayout.face, use = PhotoUse.Tile)
        }
        Box(Modifier.matchParentSize().graphicsLayer { alpha = here.value }) {
            val size = Modifier.onSizeChanged { words.intValue = it.height }
            if (onHide == null) {
                if (card.wavedAtYou) {
                    Pill(brandString(R.string.social_waved_at_you), Modifier.padding(PersonTileLayout.inset))
                } else {
                    upFor.firstOrNull()?.let { PurposePill(it, labels[it].orEmpty(), glass, Modifier.padding(PersonTileLayout.inset)) }
                }
                NearbyWords(card, where, number, size) { WaveDisc(waved, { onWave() }, name, glass, Modifier.testTag(WAVE_TAG_PREFIX + card.id)) }
            } else {
                PurposeRounds(upFor, glass, Modifier.padding(start = PersonTileLayout.inset, top = PersonTileLayout.inset, end = PeopleLayout.hideRoom))
                HideChip(name, onHide, glass, Modifier.testTag(HIDE_TAG_PREFIX + card.id))
                WavedWords(card, where, number, size) { WaveBack(name, busy = card.id in state.waving, done = card.id in state.waved, onWave, Modifier.testTag(WAVE_TAG_PREFIX + card.id)) }
            }
        }
    }
}

/** Between two things of a list, as the language writes it. */
@Composable
internal fun comma(): String = if (screenLanguage() == AppLanguage.FA) "، " else ", "

/** «۴ کیلومتر · تهران»: never nearer than the server rounds it. */
@Composable
internal fun whereText(card: SocialCard): String? {
    val number = rememberNumbers()
    return listOfNotNull(distanceText(card.distance, number), cityText(card.city, card.traveling)).joinToString(BETWEEN).takeIf { it.isNotEmpty() }
}

internal const val BETWEEN = " · "

/** «نام، سن» over the whole tile, and under it their line (or where they are) beside the wave. */
@Composable
private fun BoxScope.NearbyWords(card: SocialCard, where: String?, number: (Int) -> String, modifier: Modifier, wave: @Composable () -> Unit) {
    Column(Modifier.align(Alignment.BottomStart).then(modifier).fillMaxWidth().padding(start = PersonTileLayout.nameStart, end = PeopleLayout.discOut, bottom = PeopleLayout.discOut)) {
        TileNameLine(card, number, Modifier.padding(end = PersonTileLayout.nameStart - PeopleLayout.discOut))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.xxs)) {
            Box(Modifier.weight(1f)) { if (roomForLine()) TileLine(card, where) }
            wave()
        }
    }
}

/** The same of somebody who waved, over the capsule that answers them. */
@Composable
private fun BoxScope.WavedWords(card: SocialCard, where: String?, number: (Int) -> String, modifier: Modifier, answer: @Composable () -> Unit) {
    Column(Modifier.align(Alignment.BottomStart).then(modifier).fillMaxWidth().padding(horizontal = PersonTileLayout.nameStart).padding(bottom = PeopleLayout.answerEnd)) {
        TileNameLine(card, number)
        if (roomForLine()) TileLine(card, where)
        answer()
    }
}

@Composable
private fun TileNameLine(card: SocialCard, number: (Int) -> String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PersonTileLayout.nameGap)) {
        NameAgeLine(card.name, card.age, number, style = t.type.h3, color = t.colors.onPhoto, modifier = Modifier.weight(1f, fill = false))
        if (card.verified) VerifiedBadge(PersonTileLayout.badge)
    }
}

/** Their own line, else where they are. */
@Composable
private fun TileLine(card: SocialCard, where: String?) {
    val t = AppTheme.template
    val text = card.line?.takeIf { it.isNotBlank() } ?: where?.split(BETWEEN)?.joinToString(BETWEEN) { it.inOnePiece() } ?: return
    WholeWords(text, t.type.bodySm.copy(textDirection = TextDirection.Content, textAlign = TextAlign.Start), t.colors.onPhoto, maxLines = 2)
}

/**
 * [text] in at most [maxLines] lines, cut after a whole word: a Persian
 * letter that lost its neighbour is written wider and pushes the dots out of
 * the line. A dot between two parts is not left hanging where a line ends.
 * TalkBack reads all of it.
 */
@Composable
internal fun WholeWords(text: String, style: TextStyle, color: Color, maxLines: Int, modifier: Modifier = Modifier) {
    var shown by remember(text, LocalConfiguration.current) { mutableStateOf(text) }
    Text(
        shown,
        style = style,
        color = color,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
        onTextLayout = { layout -> layout.tidied(shown)?.let { shown = it } },
        modifier = modifier.clearAndSetSemantics { this.text = AnnotatedString(text) },
    )
}

/** [text], laid out here, as its lines should end (each time shorter, until nothing is left to do); null where they already do. */
private fun TextLayoutResult.tidied(text: String): String? {
    val dot = BETWEEN.trimEnd()
    for (line in 0 until lineCount - 1) {
        val end = getLineEnd(line, visibleEnd = true)
        if (text.take(end).endsWith(dot)) return text.take(end).removeSuffix(dot) + "\n" + text.drop(end).trimStart()
    }
    return cutAfterAWord(text)
}

/** [text] up to the last whole word that is still shown, or null where nothing is missing. */
private fun TextLayoutResult.cutAfterAWord(text: String): String? {
    val end = if (hasVisualOverflow) getLineEnd(lineCount - 1, visibleEnd = true) else text.length
    if (end >= text.length) return null
    val whole = if (text[end].isWhitespace()) text.take(end) else text.take(end).substringBeforeLast(' ', "")
    return whole.trimEnd { !it.isLetterOrDigit() }.takeIf { it.isNotEmpty() }?.plus("…")
}

/** A small phone with large letters keeps its tiles for the photo and the name. */
@Composable
private fun roomForLine(): Boolean = LocalConfiguration.current.screenWidthDp / LocalDensity.current.fontScale >= PeopleLayout.LINE_FITS

/**
 * The dark under a tile's words, as high as the words themselves ([words],
 * px): white letters read on a white photo from their first line on, and
 * the face above stays clear.
 */
private fun Modifier.darkUnder(words: IntState): Modifier = drawWithCache {
    val high = words.intValue.toFloat()
    val all = (high + size.height * PeopleLayout.SCRIM_OVER).coerceAtMost(size.height)
    val top = size.height - all
    val start = ((all - high) / all).coerceIn(0f, 1f)
    val dark = Brush.verticalGradient(
        0f to TileDark.copy(alpha = 0f),
        start * 0.5f to TileDark.copy(alpha = 0.16f),
        start to TileDark.copy(alpha = 0.58f),
        1f to TileDark.copy(alpha = 0.78f),
        startY = top,
        endY = size.height,
    )
    onDrawWithContent {
        drawContent()
        if (high > 0f) drawRect(dark, Offset(0f, top), Size(size.width, all))
    }
}

/** What somebody is up for, as its icon and its word on glass. */
@Composable
internal fun PurposePill(id: Int, label: String, glass: GlassBackdrop?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    GlassBox(CircleShape, GlassStyle.photoChip(), modifier.heightIn(min = PeopleLayout.pill), glass) {
        Row(Modifier.padding(start = PeopleLayout.pillStart, end = PeopleLayout.pillEnd, top = Space.xxs, bottom = Space.xxs), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.xs)) {
            Icon(purposeIcon(id), contentDescription = null, tint = t.colors.onPhoto, modifier = Modifier.size(PeopleLayout.pillIcon))
            Text(label, style = t.type.captionStrong, color = t.colors.onPhoto, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** What they are up for as icons alone, as many as fit beside «پنهان کن»; the tile itself reads them out. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PurposeRounds(ids: List<Int>, glass: GlassBackdrop?, modifier: Modifier = Modifier) {
    val onPhoto = AppTheme.template.colors.onPhoto
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(Space.xs), maxLines = 1) {
        ids.forEach { id ->
            GlassBox(CircleShape, GlassStyle.photoChip(), Modifier.size(PeopleLayout.round), glass) {
                Icon(purposeIcon(id), contentDescription = null, tint = onPhoto, modifier = Modifier.size(PeopleLayout.pillIcon))
            }
        }
    }
}

/** «پنهان کن» in the tile's corner: small and quiet, in a whole target. */
@Composable
private fun BoxScope.HideChip(name: String, onHide: () -> Unit, glass: GlassBackdrop?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val said = brandString(R.string.social_hide_wave_of, name)
    Box(
        modifier
            .align(Alignment.TopEnd)
            .heightIn(min = Space.minTouch)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onHide)
            .semantics { contentDescription = said }
            .padding(horizontal = PersonTileLayout.inset),
        contentAlignment = Alignment.Center,
    ) {
        GlassBox(CircleShape, GlassStyle.photoChip(), Modifier.heightIn(min = PeopleLayout.round), glass) {
            Text(brandString(R.string.social_hide_wave), style = t.type.captionStrong, color = t.colors.onPhoto, maxLines = 1, modifier = Modifier.padding(horizontal = PersonTileLayout.inset, vertical = Space.xxs))
        }
    }
}

/** «تو هم دست تکون بده»: white over the photo in every template, as wide as the tile; a narrow one says it shorter ([InShort]). */
@Composable
private fun WaveBack(name: String, busy: Boolean, done: Boolean, onWave: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    val hand = rememberHandWave()
    val said = brandString(R.string.social_wave_to, name)
    val text = brandString(if (done) R.string.social_waved else R.string.social_wave_back)
    val short = if (done) text else brandString(R.string.social_wave)
    Box(
        modifier
            .fillMaxWidth()
            .heightIn(min = Space.minTouch)
            .clickable(interactionSource = interaction, indication = null, enabled = !busy && !done, role = Role.Button) {
                hand.wave()
                onWave()
            }
            .semantics { contentDescription = if (done) text else said }
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = PeopleLayout.answer).background(Color.White, CircleShape).padding(horizontal = PeopleLayout.answerH, vertical = Space.xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.xs, Alignment.CenterHorizontally),
        ) {
            Icon(if (done) AppIcons.CheckBold else AppIcons.Wave, contentDescription = null, tint = InkOnWhite, modifier = Modifier.size(PeopleLayout.answerIcon).swings(hand))
            InShort(text, short, t.type.chipStrong.copy(color = InkOnWhite, textAlign = TextAlign.Center), Modifier.weight(1f, fill = false))
        }
    }
}

/** [text] on one line, a little smaller where it must be; where that is not enough, [short]. Whoever holds it says it. */
@Composable
private fun InShort(text: String, short: String, style: TextStyle, modifier: Modifier = Modifier) {
    val measurer = rememberTextMeasurer()
    val natural = remember(measurer, text, style) { measurer.measure(text, style, maxLines = 1, softWrap = false).size.width }
    Layout(
        content = {
            Shrinking(text, style, style.fontSize * PeopleLayout.SAYS_ALL)
            Shrinking(short, style, (PeopleLayout.ANSWER_LEAST / LocalDensity.current.fontScale.coerceAtLeast(1f)).sp)
        },
        modifier = modifier.clearAndSetSemantics {},
    ) { (all, brief), constraints ->
        val fits = natural * PeopleLayout.SAYS_ALL <= constraints.maxWidth
        val said = (if (fits) all else brief).measure(constraints.copy(minWidth = 0, minHeight = 0))
        layout(said.width, said.height) { said.place(0, 0) }
    }
}

/** [text] on one line whose letters give way, down to [least], before its words do. */
@Composable
private fun Shrinking(text: String, style: TextStyle, least: TextUnit) {
    BasicText(
        text,
        style = style,
        maxLines = 1,
        softWrap = false,
        overflow = TextOverflow.Ellipsis,
        autoSize = TextAutoSize.StepBased(minFontSize = least, maxFontSize = style.fontSize, stepSize = 0.25f.sp),
    )
}

/** The dark of every tile's words, as on the tiles of the Likes page. */
private val TileDark = Color(0xFF0D0915)

const val LIST_TAG = "social.list"
const val ROW_TAG_PREFIX = "social.row."
const val WAVE_TAG_PREFIX = "social.wave."
const val HIDE_TAG_PREFIX = "social.hide."

/** The tiles of people (dp); what they share with the Likes page is [PersonTileLayout]. */
internal object PeopleLayout {
    /** What the capsule of somebody who waved adds to their tile, and what its words take of it: a tile grows with them, up to letters this large. */
    val capsule = 44.dp
    val words = 66.dp
    const val GROWS = 1.6f

    /** Over the words, until the photo is clear again: a share of the tile. */
    const val SCRIM_OVER = 0.3f

    /** The wave's target reaches out of its disc by this much, into the tile's corner. */
    val discOut = 8.dp
    val pill = 26.dp
    val pillStart = 8.dp
    val pillEnd = 10.dp
    val pillIcon = 15.dp
    val round = 28.dp

    /** Kept free for «پنهان کن» beside the icons. */
    val hideRoom = 84.dp
    val answer = 38.dp
    val answerH = 10.dp
    val answerIcon = 18.dp
    val answerEnd = 6.dp
    const val ANSWER_LEAST = 10.5f

    /** How much smaller the whole answer may be written before the short one is said instead. */
    const val SAYS_ALL = 0.8f

    /** The screen's width in letters (dp over the letters' scale) from which a tile has room for a line. */
    const val LINE_FITS = 250f
}
