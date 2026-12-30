package app.core.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.AbsoluteRoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.ResolvedTextDirection
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.util.lerp
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import kotlin.math.ceil

/**
 * A chat bubble (`--type-body`, at most 286 dp) on a row of its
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
 * A bubble's frame with any content: `--bubble-in` or `--bubble-out`, 8 dp
 * 13 dp 7 dp inside, 20 dp corners but for the tail. The tail corner
 * (`--r-bubble-tail`, only with [tail]: the newest of a run, the rest are
 * round) is fixed in screen terms, whatever the layout direction:
 * bottom-right for [mine], bottom-left otherwise ([bubbleShape]). The frame
 * does not place itself: its row puts it on the same side ([BubbleSide]).
 * What it holds keeps the layout direction. [outline] draws a message with no
 * text left (unsent, removed): no fill, a `--line` edge. [bare] draws none of
 * it and leaves no room inside: a picture is its own bubble. [theirs] is the
 * other side's fill where the page under the bubbles is not `--bg`, and
 * [own] draws the account's where it is not each bubble's own.
 * [interaction] goes inside the shape (a click, a long press, its semantics),
 * so a press is clipped to the bubble.
 */
@Composable
fun ChatBubbleFrame(
    mine: Boolean,
    modifier: Modifier = Modifier,
    tail: Boolean = true,
    outline: Boolean = false,
    bare: Boolean = false,
    maxWidth: Dp = BUBBLE_MAX,
    theirs: Color = AppTheme.template.colors.bubbleIn,
    own: Modifier? = null,
    interaction: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val t = AppTheme.template
    val shape = bubbleShape(mine, tail, round = t.radii.lg, tailRadius = t.radii.bubbleTail)
    Column(
        modifier
            .widthIn(max = maxWidth)
            .clip(shape)
            .then(
                when {
                    bare -> Modifier
                    outline -> Modifier.border(1.dp, t.colors.lineStrong, shape)
                    mine -> own ?: Modifier.background(t.paints.bubbleOut, shape)
                    else -> Modifier.background(theirs, shape)
                },
            )
            .then(interaction)
            .then(if (bare) Modifier else Modifier.padding(BUBBLE_PAD)),
        verticalArrangement = Arrangement.spacedBy(2.dp),
        content = content,
    )
}

private val BUBBLE_PAD = PaddingValues(start = 13.dp, end = 13.dp, top = 8.dp, bottom = 7.dp)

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

/** How far an own message got: on its way, sent (one check), on their phone (two), read (two, coloured). */
enum class BubbleTicks { Waiting, Sent, Delivered, Read }

/**
 * A message's time in the bubble's end corner, with its [ticks] when it is
 * the account's own, as messengers draw it. [ink] and [read] (a read
 * message's ticks) where the time stands on something else than its bubble.
 */
@Composable
fun BubbleTime(
    time: String,
    mine: Boolean,
    ticks: BubbleTicks?,
    modifier: Modifier = Modifier,
    ink: Color = Color.Unspecified,
    read: Color = Color.Unspecified,
) {
    val t = AppTheme.template
    val quiet = ink.takeOrElse { if (mine) t.colors.onBubbleOut2 else t.colors.text3 }
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(time, style = t.type.caption, color = quiet, maxLines = 1)
        if (ticks != null) DrawnTicks(ticks, quiet, read.takeOrElse { READ_TICKS })
    }
}

/**
 * The ticks as strokes, so each state grows out of the one before it: the
 * clock gives way to the first check, the second is drawn beside it when the
 * message reached their phone, and both take the colour of a read one.
 */
@Composable
private fun DrawnTicks(ticks: BubbleTicks, ink: Color, read: Color) {
    val spec = if (LocalReducedMotion.current) snap<Float>() else tween(TICK_DRAW_MS, easing = Motion.Standard)
    val first = animateFloatAsState(if (ticks == BubbleTicks.Waiting) 0f else 1f, spec, label = "first tick")
    val second = animateFloatAsState(if (ticks == BubbleTicks.Delivered || ticks == BubbleTicks.Read) 1f else 0f, spec, label = "second tick")
    val color = animateColorAsState(if (ticks == BubbleTicks.Read) read else ink, tween(Motion.MEDIUM_MS), label = "read")
    // As tall as the letters of the time beside them, whatever their size.
    val tall = with(LocalDensity.current) { TICK_TALL.toDp() }
    Canvas(Modifier.size(tall * 17 / 12, tall).testTag(ticksTag(ticks))) {
        // They are drawn on a grid of 17 by 12.
        val u = size.height / 12
        val pen = Stroke(1.5f * u, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val clock = 1f - first.value
        if (clock > 0f) {
            val r = 4.6f * u
            val c = Offset(size.width - r - pen.width, size.height / 2)
            drawCircle(ink, r, c, alpha = clock, style = Stroke(1.2f * u))
            drawLine(ink, c, c.copy(y = c.y - r * 0.55f), 1.2f * u, StrokeCap.Round, alpha = clock)
            drawLine(ink, c, Offset(c.x + r * 0.42f, c.y + r * 0.2f), 1.2f * u, StrokeCap.Round, alpha = clock)
        }
        // Alone, the check stands at the end; the second one moves in beside it.
        drawCheck(first.value, color.value, pen, dx = lerp(4.8f * u, 0f, second.value))
        drawCheck(second.value, color.value, pen, dx = 4.8f * u)
    }
}

/** One check, drawn as far as [part] of its length, [dx] from the first one's place. */
private fun DrawScope.drawCheck(part: Float, color: Color, pen: Stroke, dx: Float) {
    if (part <= 0f) return
    val u = size.height / 12f
    val from = Offset(dx + 1.4f * u, 6.5f * u)
    val foot = Offset(dx + 4.4f * u, 9.4f * u)
    val top = Offset(dx + 10.6f * u, 2.8f * u)
    val short = (foot - from).getDistance()
    val long = (top - foot).getDistance()
    val drawn = part * (short + long)
    val path = Path().apply {
        moveTo(from.x, from.y)
        val a = lerp(from, foot, (drawn / short).coerceAtMost(1f))
        lineTo(a.x, a.y)
        if (drawn > short) {
            val b = lerp(foot, top, (drawn - short) / long)
            lineTo(b.x, b.y)
        }
    }
    drawPath(path, color, style = pen)
}

private const val TICK_DRAW_MS = 180
private val TICK_TALL = 12.sp

/** A bubble's ticks, for tests. */
fun ticksTag(ticks: BubbleTicks): String = "chat.ticks.${ticks.name.lowercase()}"

/** The two checks of a read message, on `--bubble-out`. */
private val READ_TICKS = Color(0xFF8BE4FF)

/**
 * How tall one line of [style] is laid out: its line height as a share of its
 * letters and in whole pixels, which is how the text itself takes it. A phone
 * set to larger text grows large sizes less than small ones, so the line
 * height by itself would come out too low.
 */
internal fun Density.lineTall(style: TextStyle): Dp = ceil(style.fontSize.toPx() * style.lineHeight.value / style.fontSize.value).toDp()

/**
 * A bubble's words with [end] (its time) on the last line while it fits there,
 * under them otherwise. Beside the last of several lines it fits only when
 * the words read the way the screen does: a long English text in a Persian
 * thread ends where the time stands.
 * [modifier] goes on the words themselves and [onLines] hears how they were
 * broken into lines (which link a finger fell on).
 */
@Composable
fun BubbleWords(
    text: AnnotatedString,
    style: TextStyle,
    color: Color,
    modifier: Modifier = Modifier,
    onLines: (TextLayoutResult) -> Unit = {},
    end: @Composable () -> Unit,
) {
    val laidOut = remember { arrayOfNulls<TextLayoutResult>(1) }
    Layout(content = {
        Text(
            text,
            style = style,
            color = color,
            onTextLayout = {
                laidOut[0] = it
                onLines(it)
            },
            modifier = modifier,
        )
        Box { end() }
    }) { (wordsOf, endOf), constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val body = wordsOf.measure(loose)
        val time = endOf.measure(loose)
        val lines = laidOut[0]
        val beside = lines?.let {
            val last = it.lineCount - 1
            val rtl = it.getParagraphDirection(it.getLineStart(last)) == ResolvedTextDirection.Rtl
            val needs = ceil(it.getLineRight(last) - it.getLineLeft(last)).toInt() + 10.dp.roundToPx() + time.width
            needs.takeIf { n -> n <= constraints.maxWidth && (last == 0 || rtl == (layoutDirection == LayoutDirection.Rtl)) }
        }
        val width = maxOf(body.width, beside ?: time.width).coerceIn(constraints.minWidth, constraints.maxWidth)
        val height = if (beside != null) maxOf(body.height, time.height) + 2.dp.roundToPx() else body.height + time.height
        layout(width, height) {
            body.placeRelative(0, 0)
            time.placeRelative(width - time.width, height - time.height)
        }
    }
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
