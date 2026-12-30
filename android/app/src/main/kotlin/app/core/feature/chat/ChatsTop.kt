package app.core.feature.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.card.rememberNumbers
import app.core.i18n.brandString
import app.core.realtime.RealtimeHealth
import app.core.ui.components.AppIconButton
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.SoftSearch
import app.core.ui.components.badgeCount
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics

/** The glass of a bar across the page's top: the page's own colour, with what passes under it glowing through. */
@Composable
internal fun barGlass(): GlassStyle {
    val t = AppTheme.template
    return GlassStyle(
        fill = t.colors.bg.copy(alpha = if (t.dark) 0.72f else 0.78f),
        fallback = t.colors.bg.copy(alpha = 0.97f),
        blur = BAR_BLUR,
        ground = t.colors.bg,
    )
}

private val BAR_BLUR = 22.dp

/** The hairline a bar over the page ends in. */
@Composable
internal fun Modifier.barEdge(alpha: () -> Float = { 1f }): Modifier {
    val line = AppTheme.template.colors.lineStrong
    return drawWithContent {
        drawContent()
        val thick = 0.6.dp.toPx().coerceAtLeast(1f)
        drawRect(line, Offset(0f, size.height - thick), Size(size.width, thick), alpha = alpha() * EDGE)
    }
}

private const val EDGE = 0.7f

/**
 * The top of the Chats tab, over its list: one title, large while the list
 * rests at its top and small in a bar of glass once the list runs under it
 * ([collapse], 0 to 1). The bar holds the way to the search when its field
 * went by, and says beside the title that there is no connection.
 */
@Composable
internal fun ChatsTop(
    room: Dp,
    collapse: State<Float>,
    glass: GlassBackdrop,
    health: RealtimeHealth,
    offline: Boolean,
    searchGone: Boolean,
    onSearch: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val t = AppTheme.template
    val under by remember(collapse) { derivedStateOf { collapse.value > 0.01f } }
    Box(modifier.fillMaxWidth().height(room + TopLayout.titleTop + TopLayout.titleRow)) {
        if (under) {
            GlassBox(
                RectangleShape,
                barGlass(),
                Modifier.fillMaxWidth().height(room + TopLayout.bar).graphicsLayer { alpha = collapse.value }.barEdge(),
                backdrop = glass,
                allowed = LocalBlur.current,
            ) {}
        }
        Row(
            Modifier.padding(start = Space.gutter, end = TopLayout.end, top = room).fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
            Text(
                brandString(R.string.tab_chats),
                style = t.type.h1,
                color = t.colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .padding(top = TopLayout.titleTop)
                    .heightIn(min = TopLayout.titleRow)
                    .wrapContentHeight()
                    .graphicsLayer {
                        val p = collapse.value
                        val s = lerp(1f, TopLayout.SMALL, p)
                        scaleX = s
                        scaleY = s
                        translationY = -(TopLayout.titleTop + TopLayout.titleRow / 2 - TopLayout.bar / 2).toPx() * p
                        transformOrigin = TransformOrigin(if (rtl) 1f else 0f, 0.5f)
                    }
                    .semantics { heading() },
            )
            Spacer(Modifier.weight(1f))
            // On the title's own line, large and small.
            ConnectionChip(health, offline, Modifier.graphicsLayer { translationY = TopLayout.titleTop.toPx() / 2 * lerp(1f, -1f, collapse.value) }.padding(horizontal = Space.sm))
            AnimatedVisibility(
                searchGone,
                Modifier.align(Alignment.Top).padding(top = (TopLayout.bar - Space.minTouch) / 2),
                enter = fadeIn(tween(Motion.SHORT_MS)) + scaleIn(tween(Motion.SHORT_MS), 0.8f),
                exit = fadeOut(tween(Motion.INSTANT_MS)) + scaleOut(tween(Motion.INSTANT_MS), 0.8f),
            ) { AppIconButton(AppIcons.Search, brandString(R.string.chats_search), onSearch) }
        }
    }
}

/** What to say about the connection, when it matters; null while all is well. */
@Composable
internal fun connectionWords(health: RealtimeHealth, offline: Boolean): String? = when {
    offline -> brandString(R.string.chat_status_offline)
    health == RealtimeHealth.DEGRADED -> brandString(R.string.chat_status_reconnecting)
    health == RealtimeHealth.CONNECTING -> brandString(R.string.chat_status_connecting)
    else -> null
}

/** "Connecting…" or "Offline" as a small capsule beside the title: it takes no room from the list, and goes by itself. */
@Composable
private fun ConnectionChip(health: RealtimeHealth, offline: Boolean, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val words = connectionWords(health, offline)
    val last = remember { arrayOf("") }
    if (words != null) last[0] = words
    AnimatedVisibility(words != null, modifier = modifier, enter = fadeIn(tween(Motion.MEDIUM_MS)), exit = fadeOut(tween(Motion.SHORT_MS))) {
        Text(
            last[0],
            style = t.type.caption,
            color = t.colors.text2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .background(t.colors.surface2, CircleShape)
                .padding(horizontal = TopLayout.chipSide, vertical = TopLayout.chipPad)
                .semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
}

/**
 * The search on its way between its field in the list ([rest], from the top
 * of the page) and the page's header: one capsule that rises, gives up a
 * little width to the way back, and becomes the real field.
 */
@Composable
internal fun SearchCapsule(
    room: Dp,
    open: Animatable<Float, *>,
    rest: () -> Float,
    query: String,
    onQuery: (String) -> Unit,
    onClose: () -> Unit,
) {
    val t = AppTheme.template
    val focus = remember { FocusRequester() }
    val hint = brandString(R.string.chats_search)
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    Box(Modifier.fillMaxWidth().height(room + TopLayout.searchHeader)) {
        SoftSearch(
            query,
            onQuery,
            hint,
            Modifier.layout { measurable, constraints ->
                // Read here, so the way up lays out and draws, and recomposes nothing.
                val p = open.value.coerceIn(0f, 1f)
                val side = Space.gutter.roundToPx()
                val end = lerp(Space.gutter, TopLayout.closeRoom, p).roundToPx()
                val width = (constraints.maxWidth - side - end).coerceAtLeast(0)
                val placed = measurable.measure(constraints.copy(minWidth = width, maxWidth = width, minHeight = 0))
                val y = lerp(rest(), (room + (TopLayout.searchHeader - TopLayout.search) / 2).toPx(), p)
                layout(constraints.maxWidth, constraints.maxHeight) { placed.placeRelative(side, y.toInt()) }
            },
            input = Modifier.focusRequester(focus),
        )
        AppIconButton(
            AppIcons.Close,
            brandString(R.string.action_close),
            onClose,
            Modifier
                .align(Alignment.BottomEnd)
                .padding(end = TopLayout.end, bottom = (TopLayout.searchHeader - Space.minTouch) / 2)
                .graphicsLayer {
                    val p = ((open.value - 0.4f) / 0.6f).coerceIn(0f, 1f)
                    alpha = p
                    scaleX = lerp(0.6f, 1f, p)
                    scaleY = lerp(0.6f, 1f, p)
                },
        )
    }
}

/** The search at rest: a capsule in the list that looks like the field it becomes. */
@Composable
internal fun SearchField(onClick: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val label = brandString(R.string.chats_search)
    Row(
        modifier
            .fillMaxWidth()
            .padding(horizontal = Space.gutter)
            .clip(CircleShape)
            .background(t.colors.surface2)
            .clickable(onClick = onClick)
            .heightIn(min = TopLayout.search)
            .padding(horizontal = TopLayout.searchPad)
            .clearAndSetSemantics {
                contentDescription = label
                role = Role.Button
                onClick { onClick(); true }
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TopLayout.searchGap),
    ) {
        Icon(AppIcons.Search, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(TopLayout.searchIcon))
        Text(label, style = t.type.body, color = t.colors.text3, maxLines = 1)
    }
}

/** Which of the conversations the list shows. */
internal enum class ChatFilter { All, Unread, MyTurn }

/** «همه», «خوانده‌نشده» and, while somebody waits for an answer, «نوبت تو», each with its count. */
@Composable
internal fun ChatFilters(chosen: ChatFilter, unread: Int, myTurn: Int, onChoose: (ChatFilter) -> Unit, modifier: Modifier = Modifier) {
    val number = rememberNumbers()
    Row(
        modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = Space.gutter).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(TopLayout.filterGap),
    ) {
        @Composable
        fun filter(which: ChatFilter, words: Int, count: Int) =
            FilterCapsule(brandString(words), if (count > 0) badgeCount(count, FILTER_MAX, number) else null, chosen == which) { onChoose(which) }
        filter(ChatFilter.All, R.string.likes_filter_all, 0)
        filter(ChatFilter.Unread, R.string.chats_filter_unread, unread)
        if (myTurn > 0 || chosen == ChatFilter.MyTurn) filter(ChatFilter.MyTurn, R.string.chats_filter_my_turn, myTurn)
    }
}

/** One filter: small, and quiet until it is the chosen one. */
@Composable
private fun FilterCapsule(label: String, count: String?, chosen: Boolean, onClick: () -> Unit) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val swap: AnimationSpec<Color> = tween(if (LocalReducedMotion.current) 0 else Motion.SHORT_MS)
    val ground by animateColorAsState(if (chosen) t.colors.primaryTint else t.colors.surface2, swap, label = "filter")
    val ink by animateColorAsState(if (chosen) t.colors.primary else t.colors.text2, swap, label = "filter ink")
    Box(
        Modifier
            .heightIn(min = Space.minTouch)
            .selectable(selected = chosen, interactionSource = null, indication = null, role = Role.Tab) {
                if (!chosen) haptics(Touch.Select)
                onClick()
            },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.heightIn(min = TopLayout.filter).background(ground, CircleShape).padding(horizontal = TopLayout.filterPad),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(TopLayout.filterCount),
        ) {
            Text(label, style = t.type.labelSm, color = ink, maxLines = 1)
            if (count != null) Text(count, style = t.type.labelSm, color = if (chosen) ink else t.colors.text3, maxLines = 1)
        }
    }
}

private const val FILTER_MAX = 99

/** How long the search takes between its field and the header. */
internal const val SEARCH_MS = 240

@Composable
internal fun searchMs(): Int = if (LocalReducedMotion.current) 0 else SEARCH_MS

/** The top of the Chats tab, from the design's board: the title 12 dp under the status bar in a 52 dp row, as every tab's. */
internal object TopLayout {
    val titleTop = 12.dp
    val titleRow = 52.dp

    /** The glass bar, under the status bar. */
    val bar = 52.dp

    /** How much of its size the title keeps in the bar. */
    const val SMALL = 0.68f
    val end = 8.dp

    val search = 48.dp
    val searchPad = 16.dp
    val searchGap = 10.dp
    val searchIcon = 20.dp
    val searchHeader = 64.dp
    val closeRoom = 60.dp

    val chipSide = 12.dp
    val chipPad = 5.dp
    val filterGap = 8.dp

    /** A filter to see; its touch is 48 dp tall. */
    val filter = 34.dp
    val filterPad = 14.dp
    val filterCount = 6.dp
}
