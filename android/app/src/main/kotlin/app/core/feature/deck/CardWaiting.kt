package app.core.feature.deck

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.theme.LocalReducedMotion

/**
 * The card before there is one, while the first page is on its way: the
 * dark a photo stands on in both templates, a slow light where the face
 * will be, and the words as faint bars in their own places, so that nothing
 * moves when the first card lights up. [infoBottom] and [storyTop] are the
 * card's ([DeckCardFace]).
 */
@Composable
internal fun CardWaiting(infoBottom: Dp, storyTop: Dp, modifier: Modifier = Modifier) {
    val label = brandString(R.string.ui_loading)
    // A State, read only while drawing: a breath composes nothing.
    val breath = if (LocalReducedMotion.current) {
        null
    } else {
        rememberInfiniteTransition(label = "waiting").animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(WaitingLayout.BREATH_MS, easing = FastOutSlowInEasing), RepeatMode.Reverse),
            label = "breath",
        )
    }
    Canvas(
        modifier
            .background(CARDS_GROUND)
            .semantics {
                contentDescription = label
                liveRegion = LiveRegionMode.Polite
            },
    ) {
        val at = breath?.value ?: 0.5f
        glow(at)
        bars(infoBottom, storyTop, lerp(WaitingLayout.FAINT, WaitingLayout.CLEAR, at))
    }
}

/** The light: a little larger and stronger as it breathes in. */
private fun DrawScope.glow(at: Float) {
    val color = WaitingLayout.light
    val middle = Offset(size.width / 2f, size.height * WaitingLayout.FACE)
    val reach = size.width * lerp(0.72f, 0.86f, at)
    drawCircle(
        Brush.radialGradient(0f to color.copy(alpha = 0.55f), 0.45f to color.copy(alpha = 0.22f), 1f to color.copy(alpha = 0f), center = middle, radius = reach),
        radius = reach,
        center = middle,
        alpha = lerp(0.55f, 0.9f, at),
    )
}

/** The story bar, and from the bottom up the row of facts, the line and the name, all from the reading direction's start. */
private fun DrawScope.bars(infoBottom: Dp, storyTop: Dp, alpha: Float) {
    val side = WaitingLayout.side.toPx()
    fun bar(fromStart: Float, top: Float, width: Dp, height: Dp) {
        val size = Size(width.toPx(), height.toPx())
        val left = if (layoutDirection == LayoutDirection.Rtl) this.size.width - fromStart - size.width else fromStart
        drawRoundRect(Color.White, Offset(left, top), size, CornerRadius(minOf(size.height / 2f, WaitingLayout.round.toPx())), alpha = alpha)
    }
    val story = WaitingLayout.storySide
    bar(story.toPx(), storyTop.toPx(), size.width.toDp() - story * 2, WaitingLayout.story)
    val chipsTop = size.height - infoBottom.toPx() - WaitingLayout.chip.toPx()
    var start = side
    for (width in WaitingLayout.chips) {
        // Only what the row has room for, as on the card.
        if (start + width.toPx() > size.width - side) break
        bar(start, chipsTop, width, WaitingLayout.chip)
        start += (width + WaitingLayout.chipGap).toPx()
    }
    val lineTop = chipsTop - (WaitingLayout.lineAbove + WaitingLayout.line).toPx()
    bar(side, lineTop, WaitingLayout.lineWidth, WaitingLayout.line)
    bar(side, lineTop - (WaitingLayout.nameAbove + WaitingLayout.name).toPx(), WaitingLayout.nameWidth, WaitingLayout.name)
}

/** The bars stand where the card's words do. */
private object WaitingLayout {
    const val BREATH_MS = 1_600
    const val FAINT = 0.07f
    const val CLEAR = 0.13f

    /** The light, and how far down the page a face usually is. */
    val light = Color(0xFF8A5CFF)
    const val FACE = 0.36f

    val side = 20.dp
    val round = 16.dp
    val storySide = 12.dp
    val story = 3.5.dp
    val name = 26.dp
    val nameWidth = 168.dp
    val nameAbove = 12.dp
    val line = 14.dp
    val lineWidth = 148.dp
    val lineAbove = 15.dp
    val chip = 32.dp
    val chips = listOf(108.dp, 92.dp, 100.dp)
    val chipGap = 8.dp
}
