package app.core.feature.card

import android.view.WindowManager
import androidx.activity.BackEventCompat
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.GraphicsLayerScope
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogWindowProvider
import app.core.R
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.PhotoFlight
import app.core.ui.components.rememberPhotoFlight
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/**
 * The way into someone's page and out of it.
 *
 * Tapped in a tile, their photo grows into the page ([flight]) and goes back
 * into its tile. The deck's card already is the page's first screen
 * ([fromCard]): the page comes in over it with the very same photo, so that
 * only the words and the buttons are seen to move, from the card's places to
 * the page's. From anywhere else (a chat, a link) the page rises with its
 * photo on it.
 *
 * There is one way out ([leave]), whatever asks for it: the close, Back,
 * whose gesture draws the page along with the finger, or a pull down from
 * the page's top ([pulls]). What it says is read while drawing, so no frame
 * of it composes the page again.
 */
@Stable
internal class ProfileDoor(
    val flight: PhotoFlight,
    private val fromCard: Boolean,
    private val calm: Boolean,
    private val density: Density,
    private val scope: CoroutineScope,
    private val onFarEnough: () -> Unit,
    private val onGone: () -> Unit,
) {
    /** The page on its way up where no photo carries it. */
    private val risen = Animatable(if (flight.fromTile || fromCard) 1f else 0f)

    /** The words and buttons between the card's places (0) and the page's (1). */
    private val settled = Animatable(if (fromCard && !calm) 0f else 1f)

    /** What lies under the page shows through while this is less than 1: the card it comes in over, and whatever it leaves to. */
    private val veil = Animatable(if (fromCard) 0f else 1f)

    /** How far the page is pulled down (px), and how far Back's gesture has gone (0 to 1), from which side. */
    private var pull by mutableFloatStateOf(0f)
    private var back by mutableFloatStateOf(0f)
    private var backFromLeft = true
    private var settling: Job? = null

    /** It is on its way out: nothing on it acts any more. */
    var leaving by mutableStateOf(false)
        private set

    /** The words' and buttons' way from the card's places to the page's. */
    val atPage: Float get() = settled.value

    /** How much of the page shows around its photo while that is on its way: nothing before the photo is almost there. */
    val around: Float get() = if (flight.flying) ((flight.page - AROUND_FROM) / (1f - AROUND_FROM)).coerceIn(0f, 1f) else 1f

    /** How dark the screen under the page is (0 to 1). The deck's card stays as bright as it is until the page is drawn off it. */
    val dim: Float get() {
        val up = when {
            fromCard -> (drawn * DIM_AT).coerceIn(0f, 1f)
            flight.fromTile -> flight.page
            else -> risen.value
        }
        return up * veil.value * (1f - DIM_LIFT * drawn)
    }

    /** 0 in place, 1 as far as the page follows a finger. */
    private val drawn: Float get() = maxOf((pull / px(DoorLayout.far)).coerceIn(0f, 1f), back * BACK_SHARE)

    private val scale: Float get() = 1f - SHRINK * drawn

    /** The page's corners while it is away from its place. */
    val corner: Dp get() = DoorLayout.corner * (drawn * CORNERS_AT).coerceIn(0f, 1f)

    /** The whole of it, the flying photo included. */
    fun GraphicsLayerScope.screen() {
        alpha = veil.value
    }

    /** The page as a sheet that follows the finger. */
    fun GraphicsLayerScope.sheet() {
        val shift = shift(size)
        scaleX = scale
        scaleY = scale
        translationX = shift.x
        translationY = shift.y
        transformOrigin = PIVOT
        if (risen.value < 1f) alpha = (risen.value * (if (leaving) 1f else QUICK)).coerceIn(0f, 1f)
        val round = corner
        if (round > 0.dp) {
            shape = RoundedCornerShape(round)
            clip = true
        }
    }

    private fun shift(size: Size): Offset {
        val aside = back * px(DoorLayout.aside) * if (backFromLeft) 1f else -1f
        val rise = if (calm) 0f else (1f - risen.value) * px(DoorLayout.rise)
        return Offset(aside, pull * FOLLOW + back * size.height * BACK_DROP + rise)
    }

    /** Where [full], a place on the page at rest in a window of [size], is now. */
    fun place(full: Rect, size: Size): Rect {
        val pivot = Offset(size.width * PIVOT.pivotFractionX, size.height * PIVOT.pivotFractionY)
        val shift = shift(size)
        fun x(at: Float) = pivot.x + (at - pivot.x) * scale + shift.x
        fun y(at: Float) = pivot.y + (at - pivot.y) * scale + shift.y
        return Rect(x(full.left), y(full.top), x(full.right), y(full.bottom))
    }

    suspend fun open() = coroutineScope {
        launch { veil.animateTo(1f, tween(Motion.REDUCED_MS, easing = Motion.Standard)) }
        launch { risen.animateTo(1f, if (calm) tween(Motion.REDUCED_MS) else spring(dampingRatio = 0.85f, stiffness = 420f)) }
        settled.animateTo(1f, spring(dampingRatio = 0.85f, stiffness = 420f))
        Unit
    }

    /** Back the way it came, then [onGone]. */
    fun leave() {
        if (leaving) return
        leaving = true
        settling?.cancel()
        scope.launch {
            when {
                calm -> veil.animateTo(0f, tween(Motion.REDUCED_MS))
                flight.fromTile -> {
                    flight.close()
                    // What else the tile shows (a name, a badge) comes in over the photo rather than jumping there.
                    if (!flight.gone) veil.animateTo(0f, tween(Motion.INSTANT_MS))
                }
                fromCard -> coroutineScope {
                    launch { settled.animateTo(0f, Motion.photo()) }
                    launch { putBack() }
                    veil.animateTo(0f, tween(Motion.SHORT_MS, delayMillis = Motion.SHORT_MS))
                }
                else -> risen.animateTo(0f, tween(Motion.SHORT_MS, easing = Motion.Standard))
            }
            onGone()
        }
    }

    /** Back's gesture, [progress] of its way from the left or the right edge. */
    fun follow(progress: Float, fromLeft: Boolean) {
        settling?.cancel()
        backFromLeft = fromLeft
        back = progress
    }

    /** Let go before it was far enough: the page goes back to its place. */
    fun letGo() {
        settling?.cancel()
        settling = scope.launch { putBack() }
    }

    private suspend fun putBack() {
        val fromPull = pull
        val fromBack = back
        if (fromPull == 0f && fromBack == 0f) return
        animate(1f, 0f, animationSpec = if (calm) tween(Motion.REDUCED_MS) else Motion.snapBack()) { left, _ ->
            pull = (fromPull * left).coerceAtLeast(0f)
            back = (fromBack * left).coerceAtLeast(0f)
        }
    }

    private fun pullTo(px: Float) {
        val far = px(DoorLayout.close)
        val was = pull >= far
        pull = px.coerceAtLeast(0f)
        if (!was && pull >= far) onFarEnough()
    }

    /** The page's list hands on what a finger drags past its top: the page itself comes along. */
    val pulls = object : NestedScrollConnection {
        override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
            // A finger going back up first gives back what it pulled.
            if (leaving || pull <= 0f || available.y >= 0f) return Offset.Zero
            settling?.cancel()
            val taken = maxOf(available.y, -pull)
            pullTo(pull + taken)
            return Offset(0f, taken)
        }

        override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
            if (leaving || available.y <= 0f || source != NestedScrollSource.UserInput) return Offset.Zero
            settling?.cancel()
            pullTo(pull + available.y)
            return Offset(0f, available.y)
        }

        override suspend fun onPreFling(available: Velocity): Velocity {
            if (leaving || pull <= 0f) return Velocity.Zero
            if (pull >= px(DoorLayout.close) || available.y >= px(DoorLayout.speed)) leave() else letGo()
            return available
        }
    }

    private fun px(size: Dp): Float = with(density) { size.toPx() }

    private companion object {
        /** The page keeps its look while it follows a finger: a little smaller, never a picture of itself. */
        const val SHRINK = 0.1f
        const val FOLLOW = 0.75f
        val PIVOT = TransformOrigin(0.5f, 0.3f)

        /** Back's gesture alone goes half as far as a pull: what lies under shows, and lets go again. */
        const val BACK_SHARE = 0.6f
        const val BACK_DROP = 0.03f

        /** The corners are round well before the page is far. */
        const val CORNERS_AT = 4f

        /** Rising, the page is there at once and only then in its place. */
        const val QUICK = 3f
        const val AROUND_FROM = 0.45f
        const val DIM_LIFT = 0.5f
        const val DIM_AT = 4f
    }
}

private object DoorLayout {
    val rise = 64.dp
    val corner = 28.dp

    /** Pulled this far, or let go at this speed (a second), it leaves. */
    val close = 120.dp
    val speed = 900.dp

    /** Pulled this far it is as small as it gets. */
    val far = 260.dp
    val aside = 20.dp
}

/**
 * The [ProfileDoor] of the page being opened: [fromCard] over the deck's own
 * card, [writing] while the message sheet over it takes Back for itself.
 * [onGone] once nothing of the page is on screen.
 */
@Composable
internal fun rememberProfileDoor(fromCard: Boolean, writing: Boolean, onGone: () -> Unit): ProfileDoor {
    val origins = LocalPhotoOrigins.current
    // Over the card nothing flies: its photo is where the page's is. It is taken off the list of what was tapped all the same.
    val flight = if (fromCard) remember { origins.take().let { PhotoFlight(null) } } else rememberPhotoFlight()
    val calm = LocalReducedMotion.current
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    val gone by rememberUpdatedState(onGone)
    val door = remember(flight) { ProfileDoor(flight, fromCard, calm, density, scope, { haptics(Touch.Threshold) }, { gone() }) }
    LaunchedEffect(door) { door.open() }
    PredictiveBackHandler(enabled = !writing && !door.leaving) { gesture ->
        try {
            gesture.collect { door.follow(it.progress, it.swipeEdge != BackEventCompat.EDGE_RIGHT) }
            door.leave()
        } catch (cancelled: CancellationException) {
            door.letGo()
            throw cancelled
        }
    }
    return door
}

/**
 * The page's own window comes at once, with no picture and no shade of the
 * system's: the page draws its way in itself, over the screen it was opened
 * from. Where that screen takes it away (a like, a pass) it fades.
 */
@Composable
internal fun ProfileWindow() {
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window ?: return
    DisposableEffect(window) {
        window.setWindowAnimations(R.style.Motion_Profile)
        window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        onDispose { }
    }
}
