package app.core.feature.match

import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationSource
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.statusBars
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.Placeable
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Where the match's things lie. From the foot up: «بعداً» and over it the
 * capsule, at fixed places above the navigation bar, or the capsule just
 * above the keyboard (which then covers «بعداً»); the openers over the
 * capsule, the title and the line over them, and in what is left the photos,
 * as large as fits. On a phone on its side the photos take the half where
 * the reading starts and the words the other.
 *
 * With the keyboard coming up everything glides from its place at rest to
 * its place over the keyboard, and the photos shrink as a whole: they are
 * measured once and only drawn smaller. Where the room is too small for all
 * of it, the line goes first, the openers next and the title last, so both
 * faces stay in sight. A longer message grows the capsule upwards, never under the close.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun MatchBoard(
    portraits: @Composable () -> Unit,
    title: @Composable () -> Unit,
    line: @Composable () -> Unit,
    openers: @Composable () -> Unit,
    write: @Composable () -> Unit,
    later: @Composable () -> Unit,
    modifier: Modifier = Modifier,
) {
    val status = WindowInsets.statusBars
    val navigation = WindowInsets.navigationBars
    val ime = WindowInsets.ime
    val from = WindowInsets.imeAnimationSource
    val to = WindowInsets.imeAnimationTarget
    Layout(contents = listOf(portraits, title, line, openers, write, later), modifier = modifier) { parts, constraints ->
        val width = constraints.maxWidth
        val height = constraints.maxHeight
        val start = navigation.getLeft(this, layoutDirection)
        val end = navigation.getRight(this, layoutDirection)
        val wide = width > height
        val words = if (wide) Span.of(width, start, end, layoutDirection) else Span(start, width - end)
        val top = max(status.getTop(this), BoardLayout.statusBar.roundToPx())
        val bar = navigation.getBottom(this)

        // The keyboard: how tall it is when it is up, and how far it has come.
        val now = ime.getBottom(this)
        val full = maxOf(now, from.getBottom(this), to.getBottom(this))
        val up = if (full == 0) 0f else now / full.toFloat()
        fun foot(keyboard: Int) = height - max(bar + BoardLayout.overLater.roundToPx(), keyboard + BoardLayout.aboveKeyboard.roundToPx())

        val inside = min(words.width - 2 * BoardLayout.gutter.roundToPx(), BoardLayout.widest.roundToPx())
        val room = Constraints(maxWidth = inside)
        val close = top + BoardLayout.close.roundToPx()
        val capsule = parts[4].one()?.measure(Constraints.fixedWidth(inside).copy(maxHeight = max(foot(now) - close, BoardLayout.capsule.roundToPx())))
        val rest = parts[5].one()!!.measure(room)
        val heading = parts[1].one()!!.measure(room)
        val shared = parts[2].one()?.measure(room)
        val chips = parts[3].one()?.measure(Constraints(maxWidth = words.width))
        val photos = parts[0].one()!!.measure(Constraints())

        val laterTop = height - bar - BoardLayout.laterFoot.roundToPx() - rest.height
        val space = BoardSpace(
            top = top.toFloat(),
            photosWidth = if (wide) (width - start - end - words.width).toFloat() else words.width.toFloat(),
            photos = photos,
            title = heading.height.toFloat(),
            line = shared?.height?.toFloat() ?: 0f,
            openers = chips?.height?.toFloat() ?: 0f,
            beside = wide,
            density = this,
        )
        fun under(keyboard: Int) = (if (capsule == null) laterTop else foot(keyboard) - capsule.height).toFloat()
        val down = space.arrange(under(0), height - bar.toFloat(), BoardLayout.AtRest)
        val place = if (up == 0f) down else down.towards(space.arrange(under(full), height - max(bar, full).toFloat(), BoardLayout.OverKeyboard), up)

        layout(width, height) {
            val scale = place.scale
            val middle = if (wide) words.other(width, start, end) else (words.from + words.to) / 2f
            photos.placeWithLayer((middle - photos.width * scale / 2f).roundToInt(), place.photosTop.roundToInt()) {
                transformOrigin = TransformOrigin(0f, 0f)
                scaleX = scale
                scaleY = scale
            }
            rest.place(words.centre(rest), laterTop)
            heading.placeShown(words.centre(heading), place.titleTop.roundToInt(), place.title, this)
            shared?.placeShown(words.centre(shared), place.lineTop.roundToInt(), place.line, this)
            chips?.placeShown(words.centre(chips), place.openersTop.roundToInt(), place.openers, this)
            capsule?.place(words.centre(capsule), foot(now) - capsule.height)
        }
    }
}

/** Drawn as much as there is room for it; not there at all without any, so nothing invisible can be tapped or read out. */
private fun Placeable.placeShown(x: Int, y: Int, shown: Float, scope: Placeable.PlacementScope) = with(scope) {
    if (shown > 0f) placeWithLayer(x, y) { alpha = shown }
}

private fun List<Measurable>.one(): Measurable? = firstOrNull()

/** The part of the page's width the words have, in pixels from the left. */
private class Span(val from: Int, val to: Int) {
    val width: Int get() = to - from

    fun centre(what: Placeable): Int = from + (width - what.width) / 2

    /** The middle of the part the words leave. */
    fun other(width: Int, start: Int, end: Int): Float = if (from > start) (start + from) / 2f else (to + width - end) / 2f

    companion object {
        /** The half where a line ends: the photos and the close are where it starts. */
        fun of(width: Int, start: Int, end: Int, direction: LayoutDirection): Span {
            val share = ((width - start - end) * BoardLayout.WORDS).roundToInt()
            return if (direction == LayoutDirection.Rtl) Span(start, start + share) else Span(width - end - share, width - end)
        }
    }
}

/** Where everything over the capsule is, in pixels; [title], [line] and [openers] are 0 where there is no room for them. */
internal class Places(
    val scale: Float,
    val photosTop: Float,
    val titleTop: Float,
    val lineTop: Float,
    val openersTop: Float,
    val title: Float,
    val line: Float,
    val openers: Float,
) {
    fun towards(other: Places, by: Float) = Places(
        lerp(scale, other.scale, by),
        lerp(photosTop, other.photosTop, by),
        lerp(titleTop, other.titleTop, by),
        lerp(lineTop, other.lineTop, by),
        lerp(openersTop, other.openersTop, by),
        lerp(title, other.title, by),
        lerp(line, other.line, by),
        lerp(openers, other.openers, by),
    )
}

/** What there is to place and how large it is; [arrange] finds the places over whatever lies at the foot. */
private class BoardSpace(
    val top: Float,
    val photosWidth: Float,
    val photos: Placeable,
    val title: Float,
    val line: Float,
    val openers: Float,
    /** The photos lie beside the words, not over them. */
    val beside: Boolean,
    density: Density,
) : Density by density {

    /** [under]: the top of the capsule (or of «بعداً»); [ground]: the foot of what the photos may use beside the words. */
    fun arrange(under: Float, ground: Float, gaps: Gaps): Places {
        val top = top + gaps.air.toPx()
        val gapLine = gaps.overLine.toPx()
        val gapOpeners = gaps.overOpeners.toPx()
        val gapPhotos = if (beside) 0f else gaps.overTitle.toPx()
        val widest = min(BoardLayout.LARGEST, (photosWidth - 2 * BoardLayout.edge.toPx()) / photos.width)
        val foot = under - gaps.overWrite.toPx()
        var left = foot - top - title - gapPhotos
        // What the photos are owed before anything optional is shown.
        fun owed(share: Float) = if (beside) 0f else photos.height * min(widest, share)
        val showOpeners = openers > 0f && left - openers - gapOpeners >= owed(BoardLayout.FACES)
        if (showOpeners) left -= openers + gapOpeners
        val showLine = line > 0f && left - line - gapLine >= owed(BoardLayout.PICTURE)
        if (showLine) left -= line + gapLine
        val scale = if (beside) min(widest, (ground - top - BoardLayout.edge.toPx()) / photos.height) else min(widest, left / photos.height)
        val size = photos.height * scale.coerceAtLeast(BoardLayout.SMALLEST)
        // Room to spare becomes air: over the photos, between them and the words, and over the openers.
        val spare = if (beside) left else (left - size).coerceAtLeast(0f)
        val photosTop = if (beside) top + (ground - top - size) / 2f else top + spare * BoardLayout.AIR_OVER
        val titleTop = if (beside) top + spare / 2f else photosTop + size + gapPhotos + spare * BoardLayout.AIR_BETWEEN
        val lineTop = titleTop + title + gapLine
        return Places(
            scale.coerceAtLeast(BoardLayout.SMALLEST),
            photosTop,
            titleTop,
            lineTop,
            openersTop = foot - openers,
            // Over a keyboard on a phone on its side there may be room for the capsule and nothing else.
            title = if (foot - top >= title) 1f else 0f,
            line = if (showLine) 1f else 0f,
            openers = if (showOpeners) 1f else 0f,
        )
    }
}

/** The least room between things, from the status bar down to the capsule. */
private class Gaps(val air: Dp, val overTitle: Dp, val overLine: Dp, val overOpeners: Dp, val overWrite: Dp)

/** The board's numbers. */
private object BoardLayout {
    val statusBar = 32.dp
    val gutter = 20.dp
    /** The words and the capsule on a page wider than a phone. */
    val widest = 560.dp
    /** The photos' room from the page's sides. */
    val edge = 8.dp
    val AtRest = Gaps(air = 6.dp, overTitle = 14.dp, overLine = 4.dp, overOpeners = 18.dp, overWrite = 14.dp)
    val OverKeyboard = Gaps(air = 0.dp, overTitle = 8.dp, overLine = 0.dp, overOpeners = 8.dp, overWrite = 8.dp)
    val capsule = 56.dp
    /** The capsule's foot over the navigation bar: 18 dp over «بعداً», its 48 dp, and 34 dp under it. */
    val overLater = 100.dp
    val laterFoot = 34.dp
    /** The capsule's foot above the keyboard, as the chat's composer. */
    val aboveKeyboard = 8.dp
    /** The close's foot under the status bar. */
    val close = 60.dp

    /** The photos' size next to the scene's own: at most, before the openers go, before the line goes, and never less. */
    const val LARGEST = 1.5f
    const val FACES = 0.28f
    const val PICTURE = 0.62f
    const val SMALLEST = 0.12f

    /** How the room to spare is shared: over the photos, and between them and the title (the rest is over the openers). */
    const val AIR_OVER = 0.46f
    const val AIR_BETWEEN = 0.22f

    /** The words' share of a page on its side. */
    const val WORDS = 0.56f
}
