package app.core.ui.components

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.requireDensity
import androidx.compose.ui.node.requireLayoutCoordinates
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.relocation.BringIntoViewModifierNode
import androidx.compose.ui.relocation.bringIntoView
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * What scrolls between a title and a button, with [softEdges] on [into];
 * what is brought into view in it (the line being written, a row a keyboard
 * goes to) stops short of them, where it can be read.
 */
@Composable
fun SoftScroll(into: Color, modifier: Modifier = Modifier, reach: Dp = 0.dp, content: @Composable ColumnScope.() -> Unit) {
    val scroll = rememberScrollState()
    Column(modifier.softEdges(scroll, into, reach).verticalScroll(scroll).then(RoomAround(SOFT_EDGE)), content = content)
}

/**
 * What scrolls leaves softly instead of being cut in two where it is
 * covered: it pales into [into], the plain colour it lies on, at the top
 * once it has moved and at the bottom until its end is reached, so a list
 * that goes on is seen to go on. [reach] is how far its rows run past its
 * sides. It goes before the `verticalScroll` of [scroll].
 */
fun Modifier.softEdges(scroll: ScrollState, into: Color, reach: Dp = 0.dp): Modifier = drawWithCache {
    val band = SOFT_EDGE.toPx()
    val past = reach.toPx()
    val edge = Size(size.width + past * 2, band)
    val clear = into.copy(alpha = 0f)
    val above = Brush.verticalGradient(listOf(into, clear), startY = 0f, endY = band)
    val below = Brush.verticalGradient(listOf(clear, into), startY = size.height - band, endY = size.height)
    onDrawWithContent {
        drawContent()
        val gone = scroll.value / band
        // Not measured yet, there is no end to tell.
        val left = if (scroll.maxValue == Int.MAX_VALUE) 0f else (scroll.maxValue - scroll.value) / band
        if (gone > 0f) drawRect(above, Offset(-past, 0f), edge, alpha = gone.coerceAtMost(1f))
        if (left > 0f) drawRect(below, Offset(-past, size.height - band), edge, alpha = left.coerceAtMost(1f))
    }
}

/** [softEdges] for a list that only lays out the rows on screen. It goes on the list itself. */
fun Modifier.softEdges(list: LazyListState, into: Color, reach: Dp = 0.dp): Modifier = drawWithCache {
    val band = SOFT_EDGE.toPx()
    val past = reach.toPx()
    val edge = Size(size.width + past * 2, band)
    val clear = into.copy(alpha = 0f)
    val above = Brush.verticalGradient(listOf(into, clear), startY = 0f, endY = band)
    val below = Brush.verticalGradient(listOf(clear, into), startY = size.height - band, endY = size.height)
    onDrawWithContent {
        drawContent()
        val gone = if (list.firstVisibleItemIndex > 0) 1f else (list.firstVisibleItemScrollOffset / band).coerceAtMost(1f)
        if (gone > 0f) drawRect(above, Offset(-past, 0f), edge, alpha = gone)
        if (list.canScrollForward) drawRect(below, Offset(-past, size.height - band), edge)
    }
}

/**
 * On the content of a scroll: whatever in it asks to be seen asks for [room]
 * over and under it too. Never for more than the content has: that could not
 * be scrolled to, and the sheet around would be pulled down for it.
 */
private data class RoomAround(private val room: Dp) : ModifierNodeElement<RoomAroundNode>() {
    override fun create() = RoomAroundNode(room)

    override fun update(node: RoomAroundNode) {
        node.room = room
    }

    override fun InspectorInfo.inspectableProperties() {
        name = "roomAround"
        value = room
    }
}

private class RoomAroundNode(var room: Dp) : Modifier.Node(), BringIntoViewModifierNode {
    override suspend fun bringIntoView(childCoordinates: LayoutCoordinates, boundsProvider: () -> Rect?) {
        val own = requireLayoutCoordinates()
        val more = with(requireDensity()) { room.toPx() }
        bringIntoView {
            boundsProvider()?.takeIf { own.isAttached && childCoordinates.isAttached }?.let { asked ->
                val at = own.localPositionOf(childCoordinates, asked.topLeft)
                Rect(at.x, (at.y - more).coerceAtLeast(0f), at.x + asked.width, (at.y + asked.height + more).coerceAtMost(own.size.height.toFloat()))
            }
        }
    }
}

private val SOFT_EDGE = 24.dp
