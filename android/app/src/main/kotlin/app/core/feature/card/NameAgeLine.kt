package app.core.feature.card

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import app.core.R
import app.core.i18n.brandString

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
fun NameAgeLine(name: String, age: Int?, number: (Int) -> String, style: TextStyle, color: Color, modifier: Modifier = Modifier) {
    val (before, after) = ageAround(age, number)
    val whole = if (before.isEmpty() && after.isEmpty()) name else before + isolate(name) + after
    Layout(
        content = {
            Text(name, style = style, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(before, style = style, color = color, maxLines = 1, softWrap = false)
            Text(after, style = style, color = color, maxLines = 1, softWrap = false)
        },
        modifier = modifier.clearAndSetSemantics { text = AnnotatedString(whole) },
    ) { measurables, constraints ->
        val free = Constraints()
        val head = measurables[1].measure(free)
        val tail = measurables[2].measure(free)
        val nameConstraints = if (constraints.hasBoundedWidth) {
            Constraints(maxWidth = (constraints.maxWidth - head.width - tail.width).coerceAtLeast(0))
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
