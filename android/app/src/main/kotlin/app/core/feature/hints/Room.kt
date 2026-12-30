package app.core.feature.hints

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

/**
 * Whether the page is tall enough, over the keyboard while it is up, for
 * [lines] lines of type, what frames them and a little of what lies behind.
 * Larger type asks for more.
 */
@Composable
internal fun roomFor(lines: Int): Boolean {
    val density = LocalDensity.current
    val ime = WindowInsets.ime
    val height = LocalWindowInfo.current.containerSize.height
    val needed = with(density) { (RoomLayout.frame + RoomLayout.line * (lines * fontScale)).roundToPx() }
    return remember(density, ime, height, needed) { derivedStateOf { height - ime.getBottom(density) >= needed } }.value
}

/** Whether the keyboard is up. */
@Composable
internal fun keyboardUp(): Boolean {
    val density = LocalDensity.current
    val ime = WindowInsets.ime
    return remember(density, ime) { derivedStateOf { ime.getBottom(density) > 0 } }.value
}

/** [value], and once there is none the last there was: what closes on its way out keeps its words until it is shut. */
@Composable
internal fun <T : Any> lastOf(value: T?): T? {
    val last = remember { Last<T>() }
    if (value != null) last.value = value
    return last.value
}

private class Last<T : Any>(var value: T? = null)

/** What does not fit fades out where it goes on, instead of being cut there. */
internal fun Modifier.softEnds(scroll: ScrollState, along: Orientation = Orientation.Vertical): Modifier = this
    .graphicsLayer { compositingStrategy = if (scroll.maxValue > 0) CompositingStrategy.Offscreen else CompositingStrategy.Auto }
    .drawWithContent {
        drawContent()
        val band = RoomLayout.soft.toPx()
        val before = (scroll.value / band).coerceIn(0f, 1f)
        val after = ((scroll.maxValue - scroll.value) / band).coerceIn(0f, 1f)
        if (along == Orientation.Vertical) {
            val strip = Size(size.width, band)
            pales(before, Offset.Zero, strip, Offset.Zero, Offset(0f, band))
            pales(after, Offset(0f, size.height - band), strip, Offset(0f, size.height), Offset(0f, size.height - band))
        } else {
            val strip = Size(band, size.height)
            val (left, right) = if (layoutDirection == LayoutDirection.Ltr) before to after else after to before
            pales(left, Offset.Zero, strip, Offset.Zero, Offset(band, 0f))
            pales(right, Offset(size.width - band, 0f), strip, Offset(size.width, 0f), Offset(size.width - band, 0f))
        }
    }

/** Takes [much] of what is drawn at [edge], and less towards [inside]. */
private fun ContentDrawScope.pales(much: Float, at: Offset, strip: Size, edge: Offset, inside: Offset) {
    if (much > 0f) drawRect(Brush.linearGradient(listOf(Color.Black.copy(alpha = 1f - much), Color.Black), edge, inside), at, strip, blendMode = BlendMode.DstIn)
}

private object RoomLayout {
    /** What is no type on such a page: the bars, the gaps, a photo's face. */
    val frame = 240.dp
    val line = 26.dp
    val soft = 28.dp
}
