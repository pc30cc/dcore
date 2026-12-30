package app.core.feature.paywall

import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.text.modifiers.TextAutoSizeLayoutScope
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.feature.auth.brandPlural
import app.core.feature.auth.screenLanguage
import app.core.i18n.Numerals
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space

/**
 * A title over the aurora: white in every template, on one line where that
 * takes no more than a fifth from its size, else on two of about the same
 * length. No word of it is ever broken or left out.
 */
@Composable
internal fun AuroraTitle(text: String, style: TextStyle, align: TextAlign, modifier: Modifier = Modifier) =
    AuroraWords(text, style.copy(color = Color.White), align, WholeWords(style.fontSize, TITLE_LEAST_SP, ONE_LINE_SHARE), modifier)

/** The line under an [AuroraTitle], a little softer: on two lines at most wherever its words fit them. */
@Composable
internal fun AuroraLine(text: String, style: TextStyle, align: TextAlign, modifier: Modifier = Modifier) =
    AuroraWords(text, style.copy(color = Color.White.copy(alpha = LINE_ALPHA)), align, WholeWords(style.fontSize, LINE_LEAST_SP), modifier)

@Composable
private fun AuroraWords(text: String, style: TextStyle, align: TextAlign, size: WholeWords, modifier: Modifier) {
    BasicText(
        text,
        // The lines come closer together as the words get smaller, and none of them is left with one short word.
        style = style.copy(textAlign = align, lineBreak = LineBreak.Heading, lineHeight = (style.lineHeight.value / style.fontSize.value).em),
        autoSize = size,
        modifier = modifier,
    )
}

/**
 * The size of words that are never broken, from their [full] one down to
 * [least] sp: the largest at which they keep to one line, while that is
 * [oneLine] of the full size or more; else the largest at which they keep to
 * two, or to as few more as they need.
 */
private data class WholeWords(private val full: TextUnit, private val least: Float, private val oneLine: Float = 1f) : TextAutoSize {
    override fun TextAutoSizeLayoutScope.getFontSize(constraints: Constraints, text: AnnotatedString): TextUnit {
        val sizes = generateSequence(full.value) { it - SIZE_STEP_SP }.takeWhile { it >= least }
        fun fits(size: Float, lines: Int) = performLayout(constraints, text, size.sp).let { it.lineCount <= lines && !it.hasVisualOverflow && it.keepsWords() }
        val size = sizes.takeWhile { it >= full.value * oneLine }.firstOrNull { fits(it, 1) }
            ?: (2..MOST_LINES).firstNotNullOfOrNull { lines -> sizes.firstOrNull { fits(it, lines) } }
            ?: least
        return size.sp
    }
}

/** Whether every line but the last ends after a word, not inside one. */
private fun TextLayoutResult.keepsWords(): Boolean {
    val words = layoutInput.text.text
    return (0 until lineCount - 1).all { words[getLineEnd(it) - 1].isWhitespace() }
}

/** «۴ تا داری»: how many of a thing are [left], on white glass under what is said of it. */
@Composable
internal fun LeftPill(left: Int, modifier: Modifier = Modifier) {
    GlassBox(CircleShape, PILL_GLASS, modifier.heightIn(min = PILL_LEAST)) {
        Text(
            brandPlural(R.plurals.packs_balance, left, Numerals.format(left, screenLanguage())),
            style = AppTheme.template.type.captionStrong,
            color = Color.White,
            modifier = Modifier.padding(horizontal = Space.md, vertical = Space.xs),
        )
    }
}

/** A soft dark under the words, so white is read on the aurora's brightest corner too. */
internal fun Modifier.wordsShade(): Modifier = drawWithCache {
    val shade = Brush.verticalGradient(SHADE_FROM to SHADE.copy(alpha = 0f), SHADE_FULL to SHADE.copy(alpha = SHADE_ALPHA), 1f to SHADE.copy(alpha = SHADE_ALPHA))
    onDrawBehind { drawRect(shade) }
}

private val PILL_LEAST = 28.dp
private val PILL_GLASS = GlassStyle(fill = Color.White.copy(alpha = 0.2f), fallback = Color.White.copy(alpha = 0.2f), blur = 0.dp, stroke = Color.White.copy(alpha = 0.4f))
internal val SHADE = Color(0xFF1A0733)
internal const val SHADE_ALPHA = 0.42f
internal const val LINE_ALPHA = 0.9f
private const val SHADE_FROM = 0.3f
private const val SHADE_FULL = 0.72f
private const val TITLE_LEAST_SP = 16f
private const val LINE_LEAST_SP = 11f
private const val ONE_LINE_SHARE = 0.8f
private const val SIZE_STEP_SP = 0.5f
private const val MOST_LINES = 5
