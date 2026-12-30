package app.core.feature.deck

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion

/**
 * The [fact] of the photo now shown. Another photo's fact comes up a moment
 * after its photo, and the name above glides to its new height rather than
 * jumping there. [glass] is what the chips blur (the photo in its shade).
 */
@Composable
internal fun FactOnPhoto(fact: CardFact?, glass: GlassBackdrop?, modifier: Modifier = Modifier) {
    val reduced = LocalReducedMotion.current
    AnimatedContent(
        targetState = fact,
        transitionSpec = {
            val come = fadeIn(tween(if (reduced) Motion.REDUCED_MS else Motion.SHORT_MS, delayMillis = if (reduced) 0 else FactLayout.LATER_MS))
            (come togetherWith fadeOut(tween(Motion.INSTANT_MS)))
                .using(SizeTransform(clip = false) { _, _ -> if (reduced) tween(0) else tween(Motion.MEDIUM_MS, easing = Motion.Standard) })
        },
        contentAlignment = Alignment.BottomStart,
        label = "fact",
        modifier = modifier,
    ) { shown ->
        // A photo with nothing more to tell keeps no empty room under the name.
        if (shown != null) {
            Box(Modifier.fillMaxWidth().padding(top = FactLayout.top)) {
                when (shown) {
                    is CardFact.Short -> Chips(shown.chips.map { it.rank }, rows = 1) { shown.chips.forEach { PhotoChip(it.text, glass, it) } }
                    is CardFact.About -> Said(brandString(R.string.profile_view_about), shown.text)
                    is CardFact.Answer -> Said(shown.question, shown.text)
                    is CardFact.Interests -> Liked(shown, glass)
                }
            }
        }
    }
}

/** Their own words, two lines of them: what they were asked in small type, and a bar in the heart's colours at the start, as a quote. */
@Composable
private fun Said(about: String?, words: String) {
    val t = AppTheme.template
    val bar = t.paints.likeFill
    Column(
        Modifier
            .fillMaxWidth()
            .drawBehind {
                val width = FactLayout.bar.toPx()
                val inset = FactLayout.barInset.toPx()
                val left = if (layoutDirection == LayoutDirection.Rtl) size.width - width else 0f
                drawRoundRect(bar, Offset(left, inset), Size(width, (size.height - 2 * inset).coerceAtLeast(0f)), CornerRadius(width / 2f))
            }
            .padding(start = FactLayout.bar + FactLayout.barGap),
    ) {
        if (about != null) Text(about, style = t.type.section, color = t.colors.onPhoto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        // The whole width, so that words in another script than the screen's start at their own side.
        Text(
            words,
            style = t.type.label.copy(fontWeight = t.type.bodyStrong.fontWeight, lineHeight = FactLayout.saidLine, textDirection = TextDirection.Content),
            color = t.colors.onPhoto,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** What they are into: the field's name in small type over its chips, the shared ones violet. */
@Composable
private fun Liked(fact: CardFact.Interests, glass: GlassBackdrop?) {
    val t = AppTheme.template
    val high = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
    val rows = if (high < FactLayout.shortScreen) 1 else 2
    Column(verticalArrangement = Arrangement.spacedBy(FactLayout.labelGap)) {
        Text(fact.label, style = t.type.section, color = t.colors.onPhoto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Chips(fact.options.indices.toList(), rows) { fact.options.forEach { PhotoChip(it.label, glass, tone = if (it.shared) FactTone.Shared else FactTone.Plain) } }
    }
}

/** A short thing on glass over the photo, 32 dp high and higher with larger type; what the two share is violet. */
@Composable
private fun PhotoChip(text: String, glass: GlassBackdrop?, fact: FactChip? = null, tone: FactTone = fact?.tone ?: FactTone.Plain) {
    val t = AppTheme.template
    val plain = GlassStyle.photoChip()
    val style = remember(plain, tone) {
        when (tone) {
            FactTone.Plain -> plain.copy(fill = FactLayout.clear, fallback = FactLayout.clear, blur = FactLayout.blur)
            FactTone.Shared -> plain.copy(fill = FactLayout.violet, fallback = FactLayout.violet, blur = FactLayout.blur, stroke = FactLayout.violetEdge)
            FactTone.Gold -> plain.copy(fill = FactLayout.clear, fallback = FactLayout.clear, blur = FactLayout.blur, stroke = FactLayout.gold.copy(alpha = 0.6f))
        }
    }
    GlassBox(CircleShape, style, Modifier.heightIn(min = FactLayout.chip), glass) {
        Row(
            Modifier.padding(start = if (fact != null) FactLayout.chipIconPad else FactLayout.chipPad, end = FactLayout.chipPad, top = FactLayout.chipPadV, bottom = FactLayout.chipPadV),
            horizontalArrangement = Arrangement.spacedBy(FactLayout.chipIconGap),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (fact != null) {
                Icon(fact.icon, contentDescription = null, tint = if (tone == FactTone.Gold) FactLayout.gold else t.colors.onPhoto, modifier = Modifier.size(FactLayout.chipIcon))
            }
            Text(text, style = t.type.section, color = t.colors.onPhoto, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Chips in whole [rows]: those that have no room are left out, the highest of [ranks] first ([chipRows]). */
@Composable
private fun Chips(ranks: List<Int>, rows: Int, content: @Composable () -> Unit) {
    Layout(content) { measurables, constraints ->
        val gap = FactLayout.chipGap.roundToPx()
        val room = constraints.maxWidth
        val placed = chipRows(measurables.map { it.maxIntrinsicWidth(Constraints.Infinity) }, ranks, room, gap, rows)
            .map { row -> row.map { measurables[it].measure(Constraints(maxWidth = room)) } }
        val heights = placed.map { row -> row.maxOf { it.height } }
        layout(placed.maxOfOrNull { row -> row.sumOf { it.width } + gap * (row.size - 1) } ?: 0, heights.sum() + gap * (heights.size - 1).coerceAtLeast(0)) {
            var y = 0
            placed.forEachIndexed { index, row ->
                var x = 0
                row.forEach { chip ->
                    chip.placeRelative(x, y + (heights[index] - chip.height) / 2)
                    x += chip.width + gap
                }
                y += heights[index] + gap
            }
        }
    }
}

/**
 * The rows of chips of these [widths] that fit [room], in their order: while
 * they take more than [rows], the one of the highest rank is left out. At
 * least one always stays (cut short when it is wider than the room).
 */
internal fun chipRows(widths: List<Int>, ranks: List<Int>, room: Int, gap: Int, rows: Int): List<List<Int>> {
    var kept = widths.indices.toList()
    while (true) {
        val lines = ArrayList<List<Int>>()
        var line = ArrayList<Int>()
        var used = 0
        for (chip in kept) {
            val width = widths[chip].coerceAtMost(room)
            if (line.isNotEmpty() && used + gap + width > room) {
                lines += line
                line = ArrayList()
                used = 0
            }
            used += width + if (line.isEmpty()) 0 else gap
            line += chip
        }
        if (line.isNotEmpty()) lines += line
        if (lines.size <= rows || kept.size <= 1) return lines
        kept = kept - kept.maxBy { ranks[it] }
    }
}

private object FactLayout {
    /** Between the line under the name and the fact. */
    val top = 10.dp

    /** The fact comes this long after its photo starts to. */
    const val LATER_MS = 90
    val bar = 3.dp
    val barInset = 3.dp
    val barGap = 11.dp
    val saidLine = 25.sp
    val labelGap = 6.dp
    val chip = 32.dp
    val chipGap = 8.dp
    val chipPad = 12.dp
    val chipIconPad = 10.dp
    val chipPadV = 5.dp
    val chipIcon = 16.dp
    val chipIconGap = 6.dp
    val blur = 16.dp

    /** The photo's own light through the chip: it lies on the card's shade, and takes no more from that than white words can spare. */
    val clear = Color.White.copy(alpha = 0.08f)
    val violet = Color(0xFF6F42E8).copy(alpha = 0.82f)
    val violetEdge = Color(0xFFCBB6FF).copy(alpha = 0.5f)
    val gold = Color(0xFFFFD166)

    /** On a shorter screen (dp) the interests keep to one row. */
    val shortScreen = 700.dp
}
