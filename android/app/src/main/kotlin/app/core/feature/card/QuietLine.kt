package app.core.feature.card

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.i18n.brandString
import app.core.model.ProfileCard
import app.core.ui.components.ONLINE_ON_PHOTO
import app.core.ui.theme.AppTheme

/**
 * The line under a name on a photo, «● آنلاین · معمار · تهران، ۴ کیلومتر»:
 * whatever the panel has on it ([AppControls.CardLine]) and is known of the
 * person, in the panel's order. All on one line: the job gives way first,
 * ellipsised. What has no room beside even a short job (larger type, a long
 * city) goes on to the next line.
 */
@Composable
internal fun QuietLine(card: ProfileCard, number: (Int) -> String, modifier: Modifier = Modifier) {
    val job = jobLine(card)
    val place = locationLine(card, number)
    val parts = rememberControl(AppControls.CardLine).filter { it.saidOf(card, job, place) }
    if (parts.isEmpty()) return
    val t = AppTheme.template
    val style = t.type.bodyStrong
    val quiet = t.colors.onPhoto2
    Layout(
        {
            parts.forEach { part ->
                when (part) {
                    NamePart.Online -> Row(horizontalArrangement = Arrangement.spacedBy(LineLayout.onlineGap), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(LineLayout.online).background(ONLINE_ON_PHOTO, CircleShape))
                        Text(brandString(R.string.ui_online), style = style, color = t.colors.onPhoto, maxLines = 1)
                    }
                    NamePart.Job -> Text(job.orEmpty(), style = style, color = quiet, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    NamePart.Place -> Text(place.orEmpty(), style = style, color = quiet, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            // One dot between each two.
            repeat(parts.size - 1) { Box(Modifier.size(LineLayout.dot).background(quiet.copy(alpha = quiet.alpha * 0.7f), CircleShape)) }
        },
        modifier,
    ) { measurables, constraints ->
        val room = constraints.maxWidth
        val gap = LineLayout.gap.roundToPx()
        val dots = measurables.drop(parts.size).map { it.measure(Constraints()) }
        val between = (dots.firstOrNull()?.width ?: 0) + 2 * gap
        val jobAt = parts.indexOf(NamePart.Job)
        val fixed = parts.indices.map { i -> if (i == jobAt) null else measurables[i].measure(Constraints(maxWidth = room)) }
        val least = if (jobAt < 0) 0 else measurables[jobAt].maxIntrinsicWidth(Constraints.Infinity).coerceAtMost(LineLayout.jobLeast.roundToPx())
        val lines = nameLines(fixed.map { it?.width ?: least }, room, between)
        // The job takes what the others on its line leave.
        val words = parts.indices.map { i ->
            fixed[i] ?: run {
                val line = lines.first { i in it }
                val left = room - line.sumOf { at -> fixed[at]?.width ?: 0 } - between * (line.size - 1)
                measurables[i].measure(Constraints(maxWidth = left.coerceAtLeast(0)))
            }
        }
        val heights = lines.map { line -> line.maxOf { words[it].height } }
        layout(room, heights.sum()) {
            var y = 0
            lines.forEachIndexed { row, line ->
                var x = 0
                line.forEach { i ->
                    if (i != line.first()) {
                        val dot = dots[i - 1]
                        dot.placeRelative(x + gap, y + (heights[row] - dot.height) / 2)
                        x += between
                    }
                    words[i].placeRelative(x, y + (heights[row] - words[i].height) / 2)
                    x += words[i].width
                }
                y += heights[row]
            }
        }
    }
}

/** Whether there is something of this part to say of [card]. */
internal fun NamePart.saidOf(card: ProfileCard, job: String?, place: String?): Boolean = when (this) {
    NamePart.Online -> card.activeRecently
    NamePart.Job -> job != null
    NamePart.Place -> place != null
}

/** Which of the parts of these [widths] stand on one line, in their order: each goes on the line before it where it fits [room], [between] apart. */
internal fun nameLines(widths: List<Int>, room: Int, between: Int): List<List<Int>> {
    val lines = ArrayList<ArrayList<Int>>()
    var used = 0
    widths.forEachIndexed { i, width ->
        val line = lines.lastOrNull()
        if (line != null && used + between + width <= room) {
            line += i
            used += between + width
        } else {
            lines += arrayListOf(i)
            used = width
        }
    }
    return lines
}

private object LineLayout {
    val online = 10.dp
    val onlineGap = 6.dp
    val dot = 3.dp
    val gap = 7.dp

    /** A job cut shorter than this says nothing: what follows goes to the next line instead. */
    val jobLeast = 72.dp
}
