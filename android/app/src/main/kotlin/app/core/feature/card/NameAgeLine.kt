package app.core.feature.card

import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.LocalTextStyle
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorProducer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import app.core.R
import app.core.i18n.brandString
import kotlin.math.abs
import kotlin.math.ceil

/** Stands for the name while [R.string.deck_name_age] is cut around it (a private-use character). */
private const val NAME_SLOT = "\uE000"

/**
 * What [R.string.deck_name_age] puts before and after the name («»، «، ۲۷»), or two empty
 * strings when the age is hidden (or a translation leaves the name out).
 */
@Composable
internal fun ageAround(age: Int?, number: (Int) -> String): Pair<String, String> {
    if (age == null) return "" to ""
    val whole = brandString(R.string.deck_name_age, NAME_SLOT, number(age))
    val at = whole.indexOf(NAME_SLOT)
    return if (at < 0) "" to "" else whole.substring(0, at) to whole.substring(at + NAME_SLOT.length)
}

/**
 * «نام، سن» on one line where only the name is cut: the words around it keep their width,
 * so a long name never hides the age. As wide as it needs up to the room there is; it reads
 * as the one text [nameAndAge] makes.
 */
@Composable
fun NameAgeLine(name: String, age: Int?, number: (Int) -> String, style: TextStyle, color: Color, modifier: Modifier = Modifier) =
    NameAgeLine(name, age, number, style, color = { color }, modifier = modifier)

/** The same in a [color] read while drawing, so that a change of it composes nothing; the age may have its own [ageStyle]. */
@Composable
internal fun NameAgeLine(
    name: String,
    age: Int?,
    number: (Int) -> String,
    style: TextStyle,
    color: ColorProducer,
    modifier: Modifier = Modifier,
    ageStyle: TextStyle = style,
) {
    val (before, after) = ageAround(age, number)
    val whole = if (before.isEmpty() && after.isEmpty()) name else before + isolate(name) + after
    // The styles the line is drawn in, merged here so the measure below lays the name out the same way.
    val nameStyle = LocalTextStyle.current.merge(style)
    val besideStyle = LocalTextStyle.current.merge(ageStyle)
    val measurer = rememberTextMeasurer()
    Layout(
        content = {
            BasicText(name, style = nameStyle, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
            BasicText(before, style = besideStyle, color = color, maxLines = 1, softWrap = false)
            BasicText(after, style = besideStyle, color = color, maxLines = 1, softWrap = false)
        },
        modifier = modifier.clearAndSetSemantics { text = AnnotatedString(whole) },
    ) { measurables, constraints ->
        val free = Constraints()
        val head = measurables[1].measure(free)
        val tail = measurables[2].measure(free)
        val nameConstraints = if (constraints.hasBoundedWidth) {
            val room = (constraints.maxWidth - head.width - tail.width).coerceAtLeast(0)
            Constraints(maxWidth = drawnWidth(measurer, name, nameStyle, room))
        } else {
            free
        }
        val text = measurables[0].measure(nameConstraints)
        val height = maxOf(text.height, head.height, tail.height)
        val width = (head.width + text.width + tail.width).coerceIn(constraints.minWidth, constraints.maxWidth)
        layout(width, height) {
            head.placeRelative(0, (height - head.height) / 2)
            text.placeRelative(head.width, (height - text.height) / 2)
            tail.placeRelative(head.width + text.width, (height - tail.height) / 2)
        }
    }
}

/**
 * The room [name] is given in a line of [room] pixels: [room] when it fits, else the width its
 * cut glyphs and ellipsis take. A cut text's box keeps all the room while its glyphs end up to
 * a letter short of it, so the words after the name would stand apart from the ellipsis; the
 * box is given just what the glyphs take, as long as that cuts the name at the same letter (a
 * cut after a space needs the space's room too, which the drawn width leaves out: then the
 * whole room, as before).
 */
internal fun drawnWidth(measurer: TextMeasurer, name: String, style: TextStyle, room: Int): Int {
    val inRoom = measurer.measure(name, style, overflow = TextOverflow.Ellipsis, maxLines = 1, constraints = Constraints(maxWidth = room))
    if (inRoom.lineCount == 0 || !inRoom.isLineEllipsized(0)) return room
    val drawn = inRoom.getLineRight(0) - inRoom.getLineLeft(0)
    val tight = ceil(drawn).toInt().coerceIn(0, room)
    if (tight == room) return room
    val inTight = measurer.measure(name, style, overflow = TextOverflow.Ellipsis, maxLines = 1, constraints = Constraints(maxWidth = tight))
    return if (abs(inTight.getLineRight(0) - inTight.getLineLeft(0) - drawn) < 0.01f) tight else room
}
