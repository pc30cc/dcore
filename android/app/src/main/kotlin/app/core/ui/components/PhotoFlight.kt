package app.core.ui.components

import android.os.SystemClock
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.unit.toSize
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import kotlin.math.roundToInt

/*
 * The photo is the thread through the app: tapped in a tile, it grows into
 * the page it opens, and closing the page takes it back to its tile.
 *
 *   val origin = rememberPhotoOrigin()
 *   val origins = LocalPhotoOrigins.current
 *   Tile(Modifier.photoOrigin(origin, radius), onClick = { origins.leaveFrom(origin); open(card) })
 *
 * and on the page (a Dialog of the whole window, or a layer over it):
 *
 *   val flight = rememberPhotoFlight()
 *   Page(Modifier.graphicsLayer { alpha = flight.page })
 *   PhotoInFlight(flight, to = { heroRect }) { PhotoImage(photo, …, it) }
 *   close = { scope.launch { flight.close(); onDismiss() } }
 */

/** A photo's place on a page, which the page it opens grows out of. */
@Stable
class PhotoOrigin internal constructor() {
    internal var place: LayoutCoordinates? = null
    internal var radius: Dp = 0.dp

    /** Its photo is on the page it opened: its own place stays empty until it is back. */
    var away: Boolean by mutableStateOf(false)
        internal set

    /** Where it is in the window now, or null once it is out of sight. */
    fun bounds(): Rect? {
        val at = place?.takeIf { it.isAttached } ?: return null
        if (at.size.width == 0 || at.size.height == 0) return null
        val here = Rect(at.positionInWindow(), at.size.toSize())
        var root = at
        while (true) root = root.parentLayoutCoordinates ?: break
        return here.takeIf { it.bottom > 0f && it.right > 0f && it.top < root.size.height && it.left < root.size.width }
    }
}

@Composable
fun rememberPhotoOrigin(): PhotoOrigin = remember { PhotoOrigin() }

/** Marks this photo, with its corners of [radius], as [origin]'s place. */
fun Modifier.photoOrigin(origin: PhotoOrigin, radius: Dp): Modifier = this
    .onPlaced {
        origin.place = it
        origin.radius = radius
    }
    .drawWithContent { if (!origin.away) drawContent() }

/** The tile tapped last, for the page that opens next. */
@Stable
class PhotoOrigins {
    private var tapped: PhotoOrigin? = null
    private var at = 0L

    /** Say it right before opening the page. */
    fun leaveFrom(origin: PhotoOrigin) {
        tapped = origin
        at = SystemClock.uptimeMillis()
    }

    /** The tile the page now opening was tapped on; null when it opens from somewhere else. */
    internal fun take(): PhotoOrigin? = tapped?.takeIf { SystemClock.uptimeMillis() - at < FRESH_MS && it.bounds() != null }.also { tapped = null }

    private companion object {
        const val FRESH_MS = 1_200L
    }
}

val LocalPhotoOrigins = staticCompositionLocalOf { PhotoOrigins() }

/** A photo's way from its tile to its place on the page and back. */
@Stable
class PhotoFlight internal constructor(private val origin: PhotoOrigin?) {
    private val way = Animatable(if (origin == null) 1f else 0f)
    private var closing by mutableStateOf(false)

    /** Whether there is a tile it came from. */
    val fromTile: Boolean get() = origin != null

    /** It is on its way: the page's own photo is not shown yet, [PhotoInFlight] draws it. */
    val flying: Boolean get() = origin != null && (way.isRunning || closing || way.value < 1f)

    /** 0 in its tile, 1 in its place. Read it in a layer or while drawing. */
    val progress: Float get() = way.value

    /** How much of the page around the photo shows: it comes in behind the photo and is gone before the photo lands. */
    val page: Float get() = ((way.value - PAGE_FROM) / (1f - PAGE_FROM)).coerceIn(0f, 1f)

    internal suspend fun open() {
        if (origin == null) return
        origin.away = true
        way.animateTo(1f, Motion.photo())
    }

    /** Back to its tile, or a short fade when the tile is out of sight or there was none. Dismiss the page after it. */
    suspend fun close() {
        closing = true
        if (origin?.bounds() == null) {
            origin?.away = false
            gone = true
            way.animateTo(0f, tween(Motion.SHORT_MS, easing = Motion.Standard))
        } else {
            way.animateTo(0f, Motion.photo())
            origin.away = false
        }
    }

    internal fun release() {
        origin?.away = false
    }

    /** It closes without a tile to go back to. */
    internal var gone by mutableStateOf(false)
        private set

    /** The photo's box now, on its way to [full] (both in the window). */
    internal fun box(full: Rect): Rect = origin?.bounds()?.let { lerp(it, full, way.value.coerceAtLeast(0f)) } ?: full

    internal val tileRadius: Dp get() = origin?.radius ?: 0.dp

    private companion object {
        const val PAGE_FROM = 0.42f
    }
}

/** The flight of the photo that was tapped to open this page; one with nothing to fly when it was opened some other way, or with reduced motion. */
@Composable
fun rememberPhotoFlight(): PhotoFlight {
    val origins = LocalPhotoOrigins.current
    val reduced = LocalReducedMotion.current
    val flight = remember { PhotoFlight(origins.take().takeIf { !reduced }) }
    LaunchedEffect(flight) { flight.open() }
    DisposableEffect(flight) { onDispose { flight.release() } }
    return flight
}

/**
 * The photo while it flies: over the page, in the box between its tile and
 * [to] (its place on the page, in the window; [radius] its corners there).
 * Draws nothing once it has landed: the page's own photo takes over. It is
 * laid out anew on each frame and composes nothing, so give it the photo
 * with a crop.
 */
@Composable
fun PhotoInFlight(flight: PhotoFlight, to: () -> Rect, modifier: Modifier = Modifier, radius: Dp = 0.dp, photo: @Composable (Modifier) -> Unit) {
    if (!flight.flying) return
    Box(
        modifier
            .layout { measurable, constraints ->
                val box = flight.box(to())
                val placed = measurable.measure(Constraints.fixed(box.width.roundToInt().coerceAtLeast(1), box.height.roundToInt().coerceAtLeast(1)))
                layout(constraints.maxWidth, constraints.maxHeight) {
                    val origin = coordinates?.positionInWindow() ?: Offset.Zero
                    placed.place((box.left - origin.x).roundToInt(), (box.top - origin.y).roundToInt())
                }
            }
            .graphicsLayer {
                if (flight.gone) alpha = flight.progress
                shape = RoundedCornerShape(lerp(flight.tileRadius, radius, flight.progress.coerceIn(0f, 1f)))
                clip = true
            },
    ) { photo(Modifier) }
}
