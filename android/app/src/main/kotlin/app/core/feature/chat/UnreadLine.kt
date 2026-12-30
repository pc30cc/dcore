package app.core.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.theme.AppTheme
import app.core.ui.theme.outerShadow
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.flow.first

/** What waited unread when the thread was opened: how many, all newer than the message with the id [after]. */
data class UnreadAtOpen(val count: Int, val after: Long)

/**
 * [items] (newest first) with the line that says where what waited unread
 * begins, over the oldest of it. There is none once the account wrote after
 * it: they have read it, and answered.
 */
internal fun withUnread(items: List<ChatItem>, unread: UnreadAtOpen?, zone: ZoneId = ZoneId.systemDefault()): List<ChatItem> {
    if (unread == null) return items
    var oldest = -1
    var day: LocalDate? = null
    for ((i, item) in items.withIndex()) {
        val message = when (item) {
            is ChatItem.Bubble -> item.message
            is ChatItem.Call -> item.message
            else -> continue
        }
        if ((message.serverId ?: Long.MAX_VALUE) <= unread.after) break
        if (message.mine) return items
        oldest = i
        day = message.at.atZone(zone).toLocalDate()
    }
    val from = ChatItem.NewFrom(unread.count, day ?: return items)
    return buildList(items.size + 1) {
        addAll(items.subList(0, oldest + 1))
        add(from)
        addAll(items.subList(oldest + 1, items.size))
    }
}

/** «۳ پیام نخونده» over the first of them, in the accent, on a line across the page: the eye goes there when the thread opens. */
@Composable
internal fun UnreadLine(count: Int, clock: ChatClockText, ink: ThreadInk, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val accent = t.colors.primary
    val line = remember(accent) { Brush.horizontalGradient(listOf(accent.copy(alpha = 0f), accent.copy(alpha = LINE), accent.copy(alpha = 0f))) }
    Box(
        modifier
            .fillMaxWidth()
            .padding(top = DayLayout.top, bottom = DayLayout.bottom)
            .drawBehind { drawRect(line, Offset(0f, (size.height - 1.dp.toPx()) / 2), Size(size.width, 1.dp.toPx())) },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            brandString(R.string.chat_unread_count, clock.digits(count.toString())),
            style = t.type.captionStrong,
            color = accent,
            modifier = Modifier
                .semantics { heading() }
                .outerShadow(CircleShape, t.shadows.segShadow)
                .background(if (t.dark) t.colors.primaryTint.compositeOver(ink.capsule) else ink.capsule, CircleShape)
                .padding(horizontal = DayLayout.side, vertical = DayLayout.pad),
        )
    }
}

/**
 * A thread opens where what waited unread begins, when that is further up
 * than its newest lines reach, with a little of what was read before over
 * it. Once, and never against the reader's own scroll; [onOpened] hears the
 * key of the newest line that was read before. [lead]: the rows under the
 * items.
 */
@Composable
internal fun OpensAtUnread(list: LazyListState, items: List<ChatItem>, lead: Int, onOpened: (String) -> Unit) {
    var done by rememberSaveable { mutableStateOf(false) }
    val at = items.indexOfFirst { it is ChatItem.NewFrom }
    LaunchedEffect(at >= 0) {
        if (done || at < 0) return@LaunchedEffect
        done = true
        val line = at + lead
        val laid = snapshotFlow { list.layoutInfo }.first { it.totalItemsCount > line }
        if (list.firstVisibleItemIndex > 1 || laid.visibleItemsInfo.any { it.index >= line }) return@LaunchedEffect
        onOpened(items.getOrNull(at + 1)?.key.orEmpty())
        // The list grows upwards: this far over the composer is this far down from the bar.
        list.scrollToItem(line, -((laid.viewportEndOffset - laid.afterContentPadding) * OPENS_AT).toInt())
    }
}

/** Where the line stands when the thread opens at it, as a share of the way up from the composer to the bar. */
private const val OPENS_AT = 0.72f

/** How strong the line is in its middle. */
private const val LINE = 0.45f
