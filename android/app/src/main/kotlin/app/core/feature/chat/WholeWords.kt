package app.core.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints

/**
 * One line of words that ends with a whole one. The platform cuts where the
 * room ends, inside a word; in Persian the letter before the cut then takes
 * its wider closing form and pushes the dots out of the line.
 */
@Composable
internal fun WholeWords(words: String, style: TextStyle, color: Color, modifier: Modifier = Modifier) {
    val measurer = rememberTextMeasurer(cacheSize = 2)
    var line by remember { mutableStateOf<TextLayoutResult?>(null) }
    Layout(
        modifier = modifier.semantics { text = AnnotatedString(words) }.drawBehind { line?.let { drawText(it, color) } },
        measurePolicy = { _, constraints ->
            val laid = measurer.wholeWords(words, style, constraints.maxWidth)
            line = laid
            layout(laid.size.width, laid.size.height) { }
        },
    )
}

/** [words] on one line of at most [width]: all of them, or as many as fit before the dots. */
internal fun TextMeasurer.wholeWords(words: String, style: TextStyle, width: Int): TextLayoutResult {
    fun lay(line: String) = measure(line, style, TextOverflow.Ellipsis, maxLines = 1, constraints = Constraints(maxWidth = width))
    val all = lay(words)
    if (!all.hasVisualOverflow) return all
    val end = all.getLineEnd(0, visibleEnd = true)
    val space = words.lastIndexOf(' ', end)
    // A single long word is cut where it must be.
    return if (space < end / 2) all else lay(words.take(space).trimEnd { it == ' ' || it in BEFORE_DOTS } + "…")
}

/** Marks that say nothing before the dots. */
private const val BEFORE_DOTS = "،,.؛;:"
