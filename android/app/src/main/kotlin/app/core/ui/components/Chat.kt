package app.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.AbsoluteRoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.ui.theme.AppTheme

/**
 * A chat bubble (`--type-body`, `--r-bubble`, at most 286 dp) on a row of its
 * own: yours ([mine]) against the right edge in `--bubble-out` with
 * `--on-bubble-out`, theirs against the left edge in `--bubble-in`, in either
 * layout direction ([BubbleSide]); the tail is the bottom corner on the
 * bubble's own side ([ChatBubbleFrame]). [meta] is the time and state joined
 * with «،» («۱۸:۲۵، دیده شد»), in `--on-bubble-out-2` on yours.
 */
@Composable
fun ChatBubble(text: String, meta: String?, mine: Boolean, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Box(Modifier.fillMaxWidth(), contentAlignment = BubbleSide.box(mine)) {
        ChatBubbleFrame(mine, modifier) {
            Text(text, style = t.type.body, color = if (mine) t.colors.onBubbleOut else t.colors.onBubbleIn)
            if (meta != null) ChatBubbleMeta(meta, mine)
        }
    }
}

/**
 * A bubble's frame with any content: `--bubble-in` or `--bubble-out`, 10 dp
 * 14 dp 9 dp inside, `--r-bubble` on every corner but the tail. The tail
 * corner (`--r-bubble-tail`, only with [tail]: the newest of a run, the rest
 * are round) is fixed in screen terms, whatever the layout direction:
 * bottom-right for [mine], bottom-left otherwise ([bubbleShape]). The frame
 * does not place itself: its row puts it on the same side ([BubbleSide]).
 * What it holds keeps the layout direction. [outline] draws a message with no
 * text left (unsent, removed): no fill, a `--line` edge. [interaction] goes
 * inside the shape (a click, a long press, its semantics), so a press is
 * clipped to the bubble.
 */
@Composable
fun ChatBubbleFrame(
    mine: Boolean,
    modifier: Modifier = Modifier,
    tail: Boolean = true,
    outline: Boolean = false,
    maxWidth: Dp = BUBBLE_MAX,
    interaction: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val t = AppTheme.template
    val shape = bubbleShape(mine, tail, round = t.radii.bubble, tailRadius = t.radii.bubbleTail)
    Column(
        modifier
            .widthIn(max = maxWidth)
            .clip(shape)
            .then(
                when {
                    outline -> Modifier.border(1.dp, t.colors.lineStrong, shape)
                    mine -> Modifier.background(t.paints.bubbleOut, shape)
                    else -> Modifier.background(t.colors.bubbleIn, shape)
                },
            )
            .then(interaction)
            .padding(start = 14.dp, end = 14.dp, top = 10.dp, bottom = 9.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
        content = content,
    )
}

/**
 * [ChatBubbleFrame]'s outline, by physical corners so the layout direction
 * never mirrors it: [round] on every corner, except the bottom-right for
 * [mine] (the bottom-left otherwise), which is [tailRadius] when [tail].
 */
internal fun bubbleShape(mine: Boolean, tail: Boolean, round: Dp, tailRadius: Dp): Shape {
    val corner = if (tail) tailRadius else round
    return if (mine) {
        AbsoluteRoundedCornerShape(topLeft = round, topRight = round, bottomRight = corner, bottomLeft = round)
    } else {
        AbsoluteRoundedCornerShape(topLeft = round, topRight = round, bottomRight = round, bottomLeft = corner)
    }
}

/**
 * The side of the screen a conversation's message sits on, in absolute
 * terms: the account's own ([mine]) against the right edge, the other
 * side's against the left edge, in every layout direction. For the rows
 * that hold bubbles and whatever goes with one (its reactions, its failed
 * line, its caution card, a typing bubble, a loading row).
 */
object BubbleSide {
    /** In a Column: [AbsoluteAlignment.Right] or [AbsoluteAlignment.Left]. */
    fun horizontal(mine: Boolean): Alignment.Horizontal = if (mine) AbsoluteAlignment.Right else AbsoluteAlignment.Left

    /** In a Box: the same side, centred vertically. */
    fun box(mine: Boolean): Alignment = if (mine) AbsoluteAlignment.CenterRight else AbsoluteAlignment.CenterLeft

    /** In a Row: packed against the same side. */
    fun row(mine: Boolean): Arrangement.Horizontal = if (mine) Arrangement.Absolute.Right else Arrangement.Absolute.Left
}

/** A bubble's time and state («۱۸:۲۵، دیده شد»): `--type-caption`, `--on-bubble-out-2` on yours, `--text-3` on theirs. */
@Composable
fun ChatBubbleMeta(text: String, mine: Boolean, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Text(text, style = t.type.caption, color = if (mine) t.colors.onBubbleOut2 else t.colors.text3, modifier = modifier)
}

/** A system line in a chat («۳ روز پیش مچ شدین», «امروز»): centred, `--type-caption`, `--text-3`; no chip, no icon. */
@Composable
fun ChatSystemLine(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Box(modifier.fillMaxWidth().padding(top = 10.dp, bottom = 6.dp), contentAlignment = Alignment.Center) {
        Text(text, style = t.type.caption, color = t.colors.text3, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
    }
}

/** The widest a bubble draws (`.bub{max-width:286px}`). */
val BUBBLE_MAX = 286.dp
