package app.core.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.LastBaseline
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.util.lerp
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import kotlin.math.ceil
import kotlin.math.roundToInt

/**
 * A price on one line («۴۵۰٬۰۰۰») whose digits roll to the next one when
 * [text] changes, each in its own place, the small ones first: up when the
 * price grows, down when it falls. A digit that stays, stays. A screen
 * reader has the new price at once. With reduced motion, or where a store
 * writes letters that join in its price, plain text.
 */
@Composable
fun RollingPrice(text: String, style: TextStyle, color: Color, modifier: Modifier = Modifier) {
    if (LocalReducedMotion.current || text.any { it.isJoined() }) {
        Text(text, style = style, color = color, maxLines = 1, softWrap = false, modifier = modifier)
        return
    }
    val roll = remember { PriceRoll(text) }
    LaunchedEffect(text) { roll.to(text) }
    val spoken = remember(text) { AnnotatedString(text) }
    val measurer = rememberTextMeasurer()
    val glyphs = remember(measurer, style) {
        val read = HashMap<Char, TextLayoutResult>()
        val glyph: (Char) -> TextLayoutResult = { c -> read.getOrPut(c) { measurer.measure(c.toString(), style, maxLines = 1, softWrap = false) } }
        glyph
    }
    Layout(
        modifier = modifier
            .semantics { this.text = spoken }
            .drawBehind {
                val from = roll.from
                val to = roll.to
                val at = roll.at.value
                val way = if (roll.up) size.height else -size.height
                var fromEdge = size.width
                var toEdge = size.width
                clipRect {
                    for (place in 0 until maxOf(from.length, to.length)) {
                        // Counted from the units: that is where two prices line up.
                        val old = from.getOrNull(from.length - 1 - place)
                        val new = to.getOrNull(to.length - 1 - place)
                        old?.let { fromEdge -= glyphs(it).size.width }
                        new?.let { toEdge -= glyphs(it).size.width }
                        val x = lerp(fromEdge, toEdge, Motion.Standard.transform(at))
                        if (old == new) {
                            new?.let { drawText(glyphs(it), color, Offset(x, 0f)) }
                        } else {
                            val turned = Motion.EmphasizedDecelerate.transform((at * (1f + ROLL_LAG * to.length) - ROLL_LAG * place).coerceIn(0f, 1f))
                            old?.let { drawText(glyphs(it), color, Offset(x, -way * turned), alpha = 1f - turned) }
                            new?.let { drawText(glyphs(it), color, Offset(x, way * (1f - turned)), alpha = turned) }
                        }
                    }
                }
            },
    ) { _, constraints ->
        fun width(price: String) = price.sumOf { glyphs(it).size.width }.toFloat()
        val line = glyphs(ROLL_DIGIT)
        val width = ceil(lerp(width(roll.from), width(roll.to), Motion.Standard.transform(roll.at.value))).toInt()
        val baseline = line.firstBaseline.roundToInt()
        layout(constraints.constrainWidth(width), line.size.height, mapOf(FirstBaseline to baseline, LastBaseline to baseline)) {}
    }
}

/** A letter that is drawn with its neighbours, from right to left: such a price cannot be cut into glyphs. */
private fun Char.isJoined(): Boolean = Character.getDirectionality(this) == Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC

/** One price on its way to the next. */
@Stable
private class PriceRoll(first: String) {
    var from by mutableStateOf(first)
        private set
    var to by mutableStateOf(first)
        private set
    var up by mutableStateOf(true)
        private set
    val at = Animatable(1f)

    suspend fun to(next: String) {
        if (next == to) return
        val grows = amountOf(next) >= amountOf(to)
        at.snapTo(0f)
        from = to
        to = next
        up = grows
        at.animateTo(1f, tween(ROLL_MS, easing = LinearEasing))
    }

    /** The digits of a price as one number, whatever their script. */
    private fun amountOf(price: String): Long = price.fold(0L) { sum, c -> if (c.isDigit()) sum * 10 + Character.digit(c, 10) else sum }
}

/** The digit the line's height and baseline are read from. */
private const val ROLL_DIGIT = '0'

/** How much later each place starts than the one before it, as a share of the whole roll. */
private const val ROLL_LAG = 0.07f
private const val ROLL_MS = 460
