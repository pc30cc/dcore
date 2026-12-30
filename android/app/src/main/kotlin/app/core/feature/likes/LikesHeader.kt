package app.core.feature.likes

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.auth.brandPlural
import app.core.feature.boost.BoostButton
import app.core.feature.call.rememberLanguage
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.model.LikeKind
import app.core.ui.components.AppIconButton
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.IconButtonKind
import app.core.ui.components.RollingNumber
import app.core.ui.components.choiceFrame
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.Space

/** The list's own total, grouped as the language writes it («۱٬۲۴۵»), with a «+» where the server stopped counting. */
@Composable
internal fun LikesUiState.count(): String =
    Numerals.format(total.coerceAtLeast(items.size), rememberLanguage()) + if (totalPlus) "+" else ""

/** What the title row says: a plain title, or a sentence round its [count]. */
private data class Headline(val text: String, val count: String? = null, val value: Int = 0)

/**
 * The title row, where every tab has its own (52 dp, 12 dp under the status
 * bar). Once the likes are known it says how many there are, the number
 * large and in the likes' own rose («۱۲ نفر لایکت کردن»); the views the same
 * in violet. The other lists keep their names. The boost's bolt is at the end.
 */
@Composable
internal fun LikesTitle(state: LikesUiState, onBack: (() -> Unit)?, boost: BoostButton?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val headline = headlineOf(state)
    // Over the likes themselves; a page with nobody on it has the boost as its own button.
    val bolt = boost?.takeIf { state.source == LikesSource.Likes && state.items.isNotEmpty() }
    Row(
        modifier
            .fillMaxWidth()
            .padding(start = if (onBack != null) LikesHeaderLayout.backStart else Space.gutter, end = if (bolt != null) LikesHeaderLayout.boostEnd else Space.gutter, top = LikesHeaderLayout.titleTop)
            .heightIn(min = LikesHeaderLayout.titleHeight),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) AppIconButton(AppIcons.Back, brandString(R.string.ui_back), onBack)
        AnimatedContent(
            targetState = headline,
            contentKey = { it.count != null },
            transitionSpec = { fadeIn(tween(Motion.MEDIUM_MS)) togetherWith fadeOut(tween(Motion.SHORT_MS)) },
            contentAlignment = Alignment.CenterStart,
            label = "title",
            modifier = Modifier.weight(1f),
        ) { shown ->
            if (shown.count == null) {
                Text(shown.text, style = t.type.h1, color = t.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
            } else {
                CountSentence(shown.text, shown.count, shown.value, if (state.source == LikesSource.Views) t.tints.violet.ink else if (t.dark) t.colors.like else t.tints.rose.ink)
            }
        }
        if (bolt != null) {
            AppIconButton(
                AppIcons.Bolt,
                bolt.label(brandString(R.string.likes_empty_boost)),
                bolt.ask,
                kind = IconButtonKind.Tonal,
                size = LikesHeaderLayout.bolt,
                tint = if (bolt.minutesLeft != null) t.colors.primary else null,
            )
        }
    }
}

@Composable
private fun headlineOf(state: LikesUiState): Headline {
    val known = state.status == LikesStatus.Ready && state.items.isNotEmpty()
    val total = state.total.coerceAtLeast(state.items.size)
    val count = Numerals.format(total, rememberLanguage())
    return when (state.source) {
        LikesSource.Likes -> when {
            !known -> Headline(brandString(R.string.tab_likes))
            state.totalPlus -> brandString(R.string.likes_count_plus, count).let { Headline(it, if ("$count+" in it) "$count+" else count, total) }
            total == 1 -> Headline(brandString(R.string.likes_count_one), count, total)
            else -> Headline(brandString(R.string.likes_count, count), count, total)
        }
        LikesSource.Views -> if (known) Headline(brandPlural(R.plurals.likes_views_strip, total, count), count, total) else Headline(brandString(R.string.likes_views))
        LikesSource.SecondLook -> Headline(brandString(R.string.likes_second_look))
        LikesSource.QuickPasses -> Headline(brandString(R.string.likes_quick_passes))
        LikesSource.Explore -> Headline(brandString(R.string.tab_explore))
    }
}

/** [sentence] with its [count] large in [color], rolling when it changes; TalkBack reads the sentence as one. */
@Composable
private fun CountSentence(sentence: String, count: String, value: Int, color: Color) {
    val t = AppTheme.template
    val at = sentence.indexOf(count)
    val before = if (at < 0) "" else sentence.substring(0, at).trim()
    val after = if (at < 0) sentence else sentence.substring(at + count.length).trim()
    Row(
        Modifier.clearAndSetSemantics {
            heading()
            text = AnnotatedString(sentence)
        },
        horizontalArrangement = Arrangement.spacedBy(LikesHeaderLayout.countGap),
    ) {
        if (before.isNotEmpty()) Text(before, style = t.type.h2, color = t.colors.text, modifier = Modifier.alignByBaseline())
        if (at >= 0) RollingNumber(value, count, t.type.display, color, Modifier.alignByBaseline())
        Text(after, style = t.type.h2, color = t.colors.text, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false).alignByBaseline())
    }
}

/**
 * «همه», the views with their latest faces, «سوپرلایک ۲», «با یادداشت ۳» and
 * the other lists, in one row that runs off the screen's edge. How many
 * there are in all is the title's to say; the filters count the likes loaded
 * so far (the server sends no count per kind). A filter with nothing in it
 * is left out, and the row with it when only «همه» is left. While the likes
 * or the other lists are read for the first time ([coming]) the row keeps
 * its place, so nothing under it moves.
 */
@Composable
internal fun LikesChips(
    state: LikesUiState,
    filter: LikesFilter,
    number: (Int) -> String,
    views: LikesUiState?,
    sections: List<Pair<LikesSource, Int>>,
    onSection: (LikesSource) -> Unit,
    onFilter: (LikesFilter) -> Unit,
    coming: Boolean = false,
    row: ScrollState = rememberScrollState(),
) {
    val superlikes = state.items.count { it.kind == LikeKind.Superlike }
    val notes = state.items.count { !it.comment.isNullOrBlank() }
    val others = sections.isNotEmpty() || views != null
    val reading = state.source == LikesSource.Likes && state.items.isEmpty() && state.status == LikesStatus.Loading
    val shown = when {
        reading -> Chips.Places
        others || superlikes > 0 || notes > 0 || filter != LikesFilter.All -> Chips.Shown
        coming && state.items.isNotEmpty() -> Chips.Places
        else -> Chips.None
    }
    AnimatedContent(shown, transitionSpec = { fadeIn(tween(Motion.SHORT_MS)) togetherWith fadeOut(tween(Motion.SHORT_MS)) using null }, label = "chips") { chips ->
        when (chips) {
            Chips.None -> Spacer(Modifier.fillMaxWidth())
            Chips.Places -> ChipRow(rememberScrollState(), moves = false) {
                for (width in LikesHeaderLayout.places) Box(Modifier.heightIn(min = 48.dp), contentAlignment = Alignment.Center) {
                    Box(Modifier.size(width, LikesHeaderLayout.chip).skeleton(RoundedCornerShape(AppTheme.template.radii.chip)))
                }
            }
            Chips.Shown -> LikesChipRow(row, superlikes, notes, filter, number, views, sections, onSection, onFilter)
        }
    }
}

/** Whether the chips' row has something to say, may have soon, or is left out. */
private enum class Chips { None, Places, Shown }

@Composable
private fun ChipRow(row: ScrollState, modifier: Modifier = Modifier, moves: Boolean = true, chips: @Composable RowScope.() -> Unit) {
    Row(
        modifier
            .fillMaxWidth()
            .horizontalScroll(row, enabled = moves)
            .padding(start = Space.gutter, end = Space.gutter, top = LikesHeaderLayout.chipsTop),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = chips,
    )
}

@Composable
private fun LikesChipRow(
    row: ScrollState,
    superlikes: Int,
    notes: Int,
    filter: LikesFilter,
    number: (Int) -> String,
    views: LikesUiState?,
    sections: List<Pair<LikesSource, Int>>,
    onSection: (LikesSource) -> Unit,
    onFilter: (LikesFilter) -> Unit,
) {
    ChipRow(row, Modifier.selectableGroup()) {
        ChoiceChip(brandString(R.string.likes_filter_all), filter == LikesFilter.All, { onFilter(LikesFilter.All) }, kind = ChoiceKind.Tab)
        if (views != null) ViewsChip(views) { onSection(LikesSource.Views) }
        if (superlikes > 0 || filter == LikesFilter.Super) {
            ChoiceChip(brandString(R.string.likes_filter_super), filter == LikesFilter.Super, { onFilter(LikesFilter.Super) }, count = number(superlikes), kind = ChoiceKind.Tab)
        }
        if (notes > 0 || filter == LikesFilter.Note) {
            ChoiceChip(brandString(R.string.likes_filter_note), filter == LikesFilter.Note, { onFilter(LikesFilter.Note) }, count = number(notes), kind = ChoiceKind.Tab)
        }
        // The other lists: a tap opens one in place of this one.
        for ((source, count) in sections) {
            val label = when (source) {
                LikesSource.Views -> R.string.likes_views
                LikesSource.QuickPasses -> R.string.likes_quick_passes
                else -> R.string.likes_second_look
            }
            ChoiceChip(brandString(label), false, { onSection(source) }, count = number(count), kind = ChoiceKind.Tab)
        }
    }
}

/** Who viewed the profile, as a chip with their latest faces (soft figures while the plan hides them); it opens their list. */
@Composable
private fun ViewsChip(views: LikesUiState, onClick: () -> Unit) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.chip)
    val count = views.count()
    val said = brandPlural(R.plurals.likes_views_strip, views.total, count)
    Box(
        Modifier
            .heightIn(min = 48.dp)
            .clip(shape)
            .clickable(role = Role.Button, onClick = onClick)
            .clearAndSetSemantics {
                contentDescription = said
                role = Role.Button
                onClick {
                    onClick()
                    true
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.height(LikesHeaderLayout.chip).choiceFrame(false, shape, restFill = Color.Transparent).padding(start = 9.dp, end = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(7.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Faces(views.items, LikesHeaderLayout.face, t.colors.bg)
            Text(brandString(R.string.likes_views), style = t.type.labelSm, color = t.colors.text, maxLines = 1)
            Text(count, style = t.type.labelSm, color = t.colors.text3, maxLines = 1)
        }
    }
}

private object LikesHeaderLayout {
    /** The title row: 12 dp under the status bar, 52 dp tall, so the title does not move between the tabs. */
    val titleTop = 12.dp
    val titleHeight = 52.dp

    /** The back button's 48 dp target starts 4 dp in, so the arrow lines up with the gutter. */
    val backStart = 4.dp

    /** The bolt's disc, in its larger target, ends on the page's gutter. */
    val boostEnd = 18.dp
    val bolt = 44.dp
    val countGap = 8.dp

    /** The chips' 48 dp targets start 6 dp under the title row. */
    val chipsTop = 6.dp
    val chip = 44.dp
    val face = 28.dp

    /** The chips' places: «همه», the views with their faces, and one more. */
    val places = listOf(74.dp, 158.dp, 98.dp)
}
