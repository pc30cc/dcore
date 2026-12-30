package app.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics

/** What ends a settings row. */
sealed interface RowEnd {
    /** A chevron pointing to the end (it opens something). */
    data object Chevron : RowEnd

    /** A switch, toggled by the whole row. */
    data class Switch(val checked: Boolean, val onChange: (Boolean) -> Unit) : RowEnd

    data object None : RowEnd
}

/** How far a row's press reaches past its words at both sides: to the edges of the card or the sheet the row is in. */
internal val LocalRowReach = compositionLocalOf { 0.dp }

/** Laid out [by] wider at both sides than the room it takes, for a press that reaches the edges of what the row is in. */
internal fun Modifier.reaching(by: Dp): Modifier = if (by == 0.dp) {
    this
} else {
    layout { measurable, constraints ->
        val more = by.roundToPx()
        val wide = if (constraints.hasBoundedWidth) constraints.copy(minWidth = constraints.minWidth + more * 2, maxWidth = constraints.maxWidth + more * 2) else constraints
        val placeable = measurable.measure(wide)
        layout((placeable.width - more * 2).coerceAtLeast(0), placeable.height) { placeable.place(-more, 0) }
    }
}

/** The hairline between two rows (`--line`): over this one, from [start] on (where its words begin) to the end of the row. */
internal fun Modifier.rowLine(color: Color, start: Dp): Modifier = drawBehind {
    val from = start.toPx()
    drawRect(color, topLeft = Offset(if (layoutDirection == LayoutDirection.Rtl) 0f else from, 0f), size = Size(size.width - from, 1.dp.toPx()))
}

/**
 * A group of rows (settings, own profile): a card in `--surface-1` with
 * `--card-shadow`, 16 dp inside. A press on a row of it reaches the card's
 * edges.
 */
@Composable
fun SettingsGroup(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(AppTheme.template.radii.card)
    Column(modifier.fillMaxWidth().templateCard(shape).clip(shape).padding(horizontal = GROUP_SIDE)) {
        CompositionLocalProvider(LocalRowReach provides GROUP_SIDE) { content() }
    }
}

/** A plain section label above a group (`--type-section`, `--text-3`), with an optional [end] text. */
@Composable
fun SectionLabel(text: String, modifier: Modifier = Modifier, end: String? = null) {
    val t = AppTheme.template
    Row(modifier.fillMaxWidth().semantics(mergeDescendants = true) { heading() }, verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = t.type.section, color = t.colors.text3, modifier = Modifier.weight(1f))
        if (end != null) Text(end, style = t.type.section, color = t.colors.text3)
    }
}

/**
 * A row in a group (56 dp at least): the title (`--type-body-strong`, up to
 * [titleLines] lines) with an optional small [overline] above it and
 * subtitle (`--type-body-sm`, `--text-3`) or [below] content under it, a
 * value (`--text-3`) and a chevron or a switch at the end; [danger] draws the
 * title in `--error`. [dot] puts a 9 dp `--like` dot before the end (news
 * not seen yet, as on the Chats tab), saying [dot] to TalkBack. [divider]
 * draws the `--line` hairline above it, from where its words begin (between
 * rows, never above the first). [icon] stands before the title on a small
 * tile of its own [tint] (the accent's when none is given, `--error`'s on a
 * [danger] row).
 *
 * The title keeps its own width: a long value (a job, several choices) gives
 * way and ends in an ellipsis, so the title and the chevron are always there,
 * at any font scale. An address or a number is of no use cut short: with
 * [wholeValue] it goes under the title where it does not fit beside it.
 */
@Composable
fun SettingsRow(
    title: String,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    value: String? = null,
    end: RowEnd = RowEnd.Chevron,
    danger: Boolean = false,
    divider: Boolean = false,
    minHeight: Dp = Space.listRowMin,
    overline: String? = null,
    titleLines: Int = Int.MAX_VALUE,
    enabled: Boolean = true,
    below: (@Composable () -> Unit)? = null,
    /** The title or value is the person's own words: each takes the direction of its text (a Persian answer in an English page). */
    ownWords: Boolean = false,
    dot: String? = null,
    icon: ImageVector? = null,
    tint: Tint? = null,
    wholeValue: Boolean = false,
    onClick: (() -> Unit)? = null,
) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val reach = LocalRowReach.current
    val words = if (ownWords) TextDirection.Content else TextDirection.Unspecified
    val click = when {
        end is RowEnd.Switch -> Modifier.toggleable(value = end.checked, enabled = enabled, role = Role.Switch) {
            haptics(Touch.Select)
            end.onChange(it)
        }
        onClick != null -> Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick)
        // Nothing to press: its title and value are still read as one.
        else -> Modifier.semantics(mergeDescendants = true) {}
    }
    Row(
        modifier = modifier
            .fillMaxWidth()
            .then(if (divider) Modifier.rowLine(t.colors.line, if (icon != null) ROW_TILE + ROW_GAP else 0.dp) else Modifier)
            .reaching(reach)
            .heightIn(min = minHeight)
            .then(click)
            .padding(horizontal = reach, vertical = ROW_PAD),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(ROW_GAP),
    ) {
        if (icon != null) IconTile(icon, tint ?: if (danger) Tint(t.colors.errorTint, t.colors.error) else t.tints.violet, size = ROW_TILE)
        TitleAndValue(Modifier.weight(1f), value, words, wholeValue) {
            Column {
                if (overline != null) Text(overline, style = t.type.bodySm, color = t.colors.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    title,
                    style = t.type.bodyStrong.copy(textDirection = words),
                    color = if (danger) t.colors.error else t.colors.text,
                    maxLines = titleLines,
                    overflow = TextOverflow.Ellipsis,
                    modifier = if (overline != null) Modifier.padding(top = OVERLINE_GAP) else Modifier,
                )
                if (subtitle != null) Text(subtitle, style = t.type.bodySm.evenLines(), color = t.colors.text3)
                below?.invoke()
            }
        }
        if (dot != null) {
            Box(Modifier.size(ROW_DOT).background(t.colors.like, CircleShape).semantics { contentDescription = dot })
        }
        when (end) {
            RowEnd.Chevron -> Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.colors.text3.copy(alpha = 0.72f), modifier = Modifier.size(CHEVRON))
            is RowEnd.Switch -> AppSwitch(end.checked, onCheckedChange = null, enabled = enabled)
            RowEnd.None -> Unit
        }
    }
}

/**
 * The title (first) and the value (second, when there is one) side by side:
 * the title takes the width it wants and the value what is left, ending in
 * an ellipsis. When both do not fit on one line, the value keeps what it
 * needs up to half the row (never under [VALUE_FLOOR]), since the title can
 * wrap and the value cannot, and the title never less than its longest word.
 * A [whole] value is never cut for the title: it goes under it instead.
 */
@Composable
private fun TitleAndValue(modifier: Modifier, value: String?, direction: TextDirection, whole: Boolean, title: @Composable () -> Unit) {
    val t = AppTheme.template
    Layout(
        modifier = modifier,
        content = {
            title()
            if (value != null) {
                Text(value, style = t.type.bodySm.copy(textDirection = direction), color = t.colors.text3, maxLines = if (whole) 2 else 1, overflow = TextOverflow.Ellipsis)
            }
        },
    ) { measurables, constraints ->
        val width = constraints.maxWidth
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        if (measurables.size < 2) {
            val only = measurables.single().measure(loose.copy(minWidth = width, maxWidth = width))
            return@Layout layout(width, only.height) { only.placeRelative(0, 0) }
        }
        val (titleM, valueM) = measurables
        val gap = ROW_GAP.roundToPx()
        val valueWant = valueM.maxIntrinsicWidth(Constraints.Infinity)
        val titleWant = titleM.maxIntrinsicWidth(Constraints.Infinity)
        if (whole && titleWant + gap + valueWant > width) {
            val across = loose.copy(minWidth = width, maxWidth = width)
            val over = titleM.measure(across)
            val under = valueM.measure(across)
            return@Layout layout(width, over.height + under.height) {
                over.placeRelative(0, 0)
                under.placeRelative(0, over.height)
            }
        }
        val titleLeast = titleM.minIntrinsicWidth(Constraints.Infinity)
        val floor = minOf(valueWant, maxOf(VALUE_FLOOR.roundToPx(), (width - gap) / 2))
        val titleWidth = when {
            titleWant + gap + valueWant <= width -> width - gap - valueWant
            else -> maxOf(titleLeast, minOf(titleWant, width - gap - floor))
        }.coerceIn(0, width)
        val valueWidth = (width - gap - titleWidth).coerceAtLeast(0)
        val titleP = titleM.measure(loose.copy(minWidth = titleWidth, maxWidth = titleWidth))
        val valueP = valueM.measure(loose.copy(minWidth = 0, maxWidth = valueWidth))
        val height = maxOf(titleP.height, valueP.height)
        layout(width, height) {
            titleP.placeRelative(0, (height - titleP.height) / 2)
            if (valueWidth > 0) valueP.placeRelative(width - valueP.width, (height - valueP.height) / 2)
        }
    }
}

private val VALUE_FLOOR = 56.dp
private val ROW_PAD = 8.dp
private val ROW_GAP = 12.dp
private val OVERLINE_GAP = 1.dp
private val CHEVRON = 20.dp
private val ROW_TILE = 32.dp
private val ROW_DOT = 9.dp
private val GROUP_SIDE = 16.dp

/** How far the account's own last message got: sent, delivered (two checks), read (two in the accent). */
enum class RowTicks { Sent, Delivered, Read }

/**
 * A conversation in the list (64 dp), edge to edge as a messenger's: the
 * 48 dp avatar with the online dot, the name (`--type-body-strong`) with the verified
 * badge and the time at its end, and under them the last message
 * (`--type-body-sm`: `--text-3`, `--text` while unread, «داره می‌نویسه…» in
 * `--primary`), after its [ticks] when it is the account's own, with the
 * mute mark and the unread count at the end. Unread puts the time in
 * `--primary` too. [inset] is the row's room at both sides, inside the
 * touch. [divider] draws the `--line` hairline above the row from the
 * text's start (between rows, never above the first). [muted] makes the
 * count and the time quiet. TalkBack reads the row as [description] when
 * given (one sentence), else its texts.
 */
@Composable
fun ConversationRow(
    name: String,
    preview: String,
    time: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    verified: Boolean = false,
    online: Boolean = false,
    typing: Boolean = false,
    unread: Int = 0,
    unreadText: String? = null,
    muted: Boolean = false,
    divider: Boolean = false,
    description: String? = null,
    photo: (@Composable BoxScope.() -> Unit)? = null,
    ticks: RowTicks? = null,
    inset: Dp = 0.dp,
) {
    val t = AppTheme.template
    val language = screenLanguage()
    val unreadLabel = if (unread > 0) brandString(R.string.ui_unread, Numerals.format(unread, language)) else null
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = Space.conversationRow)
            .then(if (divider) Modifier.rowLine(t.colors.line, inset + CONVERSATION_AVATAR + CONVERSATION_GAP) else Modifier)
            .clickable(role = Role.Button, onClick = onClick)
            .then(
                if (description != null) {
                    Modifier.clearAndSetSemantics {
                        contentDescription = description
                        role = Role.Button
                        onClick { onClick(); true }
                    }
                } else {
                    Modifier.semantics(mergeDescendants = true) {}
                },
            )
            .padding(horizontal = inset),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(CONVERSATION_GAP),
    ) {
        Avatar(CONVERSATION_AVATAR, online = online, photo = photo)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(name, style = t.type.bodyStrong, color = t.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (verified) VerifiedBadge(15.dp)
                }
                Text(time, style = t.type.caption, color = if (unread > 0 && !muted) t.colors.primary else t.colors.text3, maxLines = 1)
            }
            Row(Modifier.heightIn(min = 22.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (ticks != null && !typing) {
                        Icon(
                            if (ticks == RowTicks.Sent) AppIcons.Check else AppIcons.CheckDouble,
                            contentDescription = null,
                            tint = if (ticks == RowTicks.Read) t.colors.primary else t.colors.text3,
                            modifier = Modifier.size(ROW_TICKS),
                        )
                    }
                    Text(
                        preview,
                        style = t.type.bodySm,
                        color = when {
                            typing -> t.colors.primary
                            unread > 0 -> t.colors.text
                            else -> t.colors.text3
                        },
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (muted) Icon(AppIcons.SpeakerOff, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(ROW_TICKS))
                when {
                    // Muted: a quiet grey count that still reads.
                    unread > 0 && muted -> CountBadge(
                        unreadText ?: Numerals.format(unread, language),
                        Modifier.semantics { this.contentDescription = unreadLabel.orEmpty() },
                        fill = SolidColor(t.colors.surface3),
                        contentColor = t.colors.text2,
                    )
                    unread > 0 -> UnreadCount(unreadText ?: Numerals.format(unread, language), Modifier.semantics { this.contentDescription = unreadLabel.orEmpty() })
                }
            }
        }
    }
}

private val ROW_TICKS = 17.dp

/** The list's avatar and its gap to the text: the divider starts after them. */
private val CONVERSATION_AVATAR = 48.dp
private val CONVERSATION_GAP = 12.dp
