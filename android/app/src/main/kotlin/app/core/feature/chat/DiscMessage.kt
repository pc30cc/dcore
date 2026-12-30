package app.core.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.CssLinearGradient

/** What a [DiscMessage]'s disc says before it is read: a tap does something, it is a record, or it was missed. */
internal enum class DiscTone { Acts, Quiet, Missed }

/**
 * What a bubble holds when it is no text: its kind on a disc, the size of a
 * voice message's play button, its [title], and [under] it where it stands,
 * on one line with the time. [mark] goes before that line; [acts]: the line
 * is what a tap does, so it is written as a link.
 */
@Composable
internal fun DiscMessage(
    icon: ImageVector,
    title: String,
    under: String?,
    mine: Boolean,
    tone: DiscTone,
    ends: BubbleEnd?,
    modifier: Modifier = Modifier,
    mark: ImageVector? = null,
    acts: Boolean = false,
) {
    val t = AppTheme.template
    val quiet = if (mine) t.colors.onBubbleOut2 else t.colors.text2
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(DiscLayout.gap)) {
        Disc(icon, mine, tone)
        Column(Modifier.width(IntrinsicSize.Max)) {
            Text(title, style = t.type.bodyStrong, color = if (mine) t.colors.onBubbleOut else t.colors.onBubbleIn)
            if (under != null || ends != null) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    if (mark != null) {
                        Icon(
                            mark,
                            contentDescription = null,
                            tint = if (tone == DiscTone.Missed) t.colors.error else quiet,
                            modifier = Modifier.padding(end = DiscLayout.markGap).size(DiscLayout.mark),
                        )
                    }
                    Text(
                        under.orEmpty(),
                        style = if (acts) t.type.captionStrong else t.type.caption,
                        color = if (acts && !mine) t.colors.primary else quiet,
                        modifier = Modifier.weight(1f),
                    )
                    if (ends != null) Box(Modifier.padding(start = DiscLayout.endGap)) { ends(Color.Unspecified, Color.Unspecified) }
                }
            }
        }
    }
}

/** The ink of a sign on the white disc of the account's own bubble: the bubble's own colour (the middle of its gradient), as if cut out of the disc. */
internal fun cutOut(t: AppTemplate): Color = (t.paints.bubbleOut as? CssLinearGradient)?.let { it.colors[it.colors.size / 2] } ?: t.colors.primary

@Composable
private fun Disc(icon: ImageVector, mine: Boolean, tone: DiscTone) {
    val t = AppTheme.template
    val acts = tone == DiscTone.Acts
    val ground: Brush
    val ink: Color
    when {
        tone == DiscTone.Missed -> {
            ground = SolidColor(t.colors.errorTint)
            ink = t.colors.error
        }
        mine -> {
            ground = SolidColor(if (acts) t.colors.onBubbleOut else t.colors.onBubbleOut.copy(alpha = DiscLayout.QUIET))
            ink = if (acts) cutOut(t) else t.colors.onBubbleOut
        }
        else -> {
            ground = if (acts) t.paints.bubbleOut else SolidColor(if (t.dark) t.colors.surface3 else t.colors.surface2)
            ink = if (acts) t.colors.onBubbleOut else t.colors.text2
        }
    }
    Box(Modifier.padding(vertical = DiscLayout.pad).size(DiscLayout.disc).background(ground, CircleShape), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = ink, modifier = Modifier.size(DiscLayout.glyph))
    }
}

private object DiscLayout {
    val disc = 40.dp
    val pad = 1.dp
    val glyph = 20.dp
    val gap = 10.dp
    val mark = 14.dp
    val markGap = 3.dp
    val endGap = 12.dp

    /** The disc of a record in the account's own bubble. */
    const val QUIET = 0.2f
}
