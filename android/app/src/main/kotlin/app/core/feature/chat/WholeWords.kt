package app.core.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.IntrinsicMeasurable
import androidx.compose.ui.layout.IntrinsicMeasureScope
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasurePolicy
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import kotlin.math.ceil
import kotlin.math.floor

/**
 * Words on one line, or on as many as [lines], that end with a whole one. The
 * platform cuts where the room ends, inside a word; in Persian the letter
 * before the cut then takes its wider closing form and pushes the dots out of
 * the line. They are as wide as their longest line, not as the room they had.
 */
@Composable
internal fun WholeWords(words: String, style: TextStyle, color: Color, modifier: Modifier = Modifier, lines: Int = 1) {
    val measurer = rememberTextMeasurer(cacheSize = LAYOUTS_KEPT)
    var shown by remember { mutableStateOf<TextLayoutResult?>(null) }
    Layout(
        modifier = modifier.semantics { text = AnnotatedString(words) }.drawBehind { shown?.let { drawText(it, color, Offset(-it.leftmost().toFloat(), 0f)) } },
        measurePolicy = remember(measurer, words, style, lines) { WholeWordsPolicy(measurer, words, style, lines) { shown = it } },
    )
}

/** Those who lay the words out may ask first how much room they take; what is drawn is only what they were given then ([laid]). */
private class WholeWordsPolicy(
    private val measurer: TextMeasurer,
    private val words: String,
    private val style: TextStyle,
    private val lines: Int,
    private val laid: (TextLayoutResult) -> Unit,
) : MeasurePolicy {
    override fun MeasureScope.measure(measurables: List<Measurable>, constraints: Constraints): MeasureResult {
        val out = measurer.wholeWords(words, style, constraints.maxWidth, lines).also(laid)
        return layout(out.rightmost() - out.leftmost(), out.size.height) { }
    }

    override fun IntrinsicMeasureScope.minIntrinsicWidth(measurables: List<IntrinsicMeasurable>, height: Int): Int = onOneLine()

    override fun IntrinsicMeasureScope.maxIntrinsicWidth(measurables: List<IntrinsicMeasurable>, height: Int): Int = onOneLine()

    override fun IntrinsicMeasureScope.minIntrinsicHeight(measurables: List<IntrinsicMeasurable>, width: Int): Int = within(width)

    override fun IntrinsicMeasureScope.maxIntrinsicHeight(measurables: List<IntrinsicMeasurable>, width: Int): Int = within(width)

    private fun onOneLine(): Int = measurer.measure(words, style, maxLines = 1).size.width

    private fun within(width: Int): Int = measurer.wholeWords(words, style, width, lines).size.height
}

/** [words] on at most [lines] lines of at most [width]: all of them, or as many as fit before the dots. */
internal fun TextMeasurer.wholeWords(words: String, style: TextStyle, width: Int, lines: Int = 1): TextLayoutResult {
    fun lay(part: String, by: TextStyle) = measure(part, by, TextOverflow.Ellipsis, maxLines = lines, constraints = Constraints(maxWidth = width))
    val all = lay(words, style)
    if (!all.hasVisualOverflow) return all
    // Lines evened out are shorter than they could be: how much fits is seen on full ones.
    val fills = if (lines == 1) style else style.copy(lineBreak = LineBreak.Simple)
    val full = if (lines == 1) all else lay(words, fills)
    if (!full.hasVisualOverflow) return full
    val end = full.getLineEnd(full.lineCount - 1, visibleEnd = true)
    val space = words.lastIndexOf(' ', end)
    // A single long word is cut where it must be.
    if (space < end / 2) return all
    val cut = words.take(space).trimEnd { it == ' ' || it in BEFORE_DOTS } + "…"
    return lay(cut, style).takeIf { !it.hasVisualOverflow } ?: lay(cut, fills)
}

private fun TextLayoutResult.leftmost(): Int = floor((0 until lineCount).minOf(::getLineLeft)).toInt().coerceAtLeast(0)

private fun TextLayoutResult.rightmost(): Int = ceil((0 until lineCount).maxOf(::getLineRight)).toInt().coerceAtMost(size.width)

/** Marks that say nothing before the dots. */
private const val BEFORE_DOTS = "،,.؛;:"

/** The words on one line, in their room, filling it, and what is left of them there: each is asked for more than once. */
private const val LAYOUTS_KEPT = 4
