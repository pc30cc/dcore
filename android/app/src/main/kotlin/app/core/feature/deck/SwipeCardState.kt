package app.core.feature.deck

import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.AnimationState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateTo
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.Velocity
import app.core.model.SwipeAction
import app.core.ui.theme.Motion
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.job
import kotlin.math.abs
import kotlin.math.max

/**
 * One card in the hand: where it is, where it is held and what letting go
 * of it would do. Its place is plain state the finger writes and an
 * animation takes over, in screen pixels and never mirrored: right is like in
 * every language. All of it is read while drawing, so moving a card
 * composes nothing.
 */
@Stable
class SwipeCardState(initial: Offset = Offset.Zero) {
    var offset: Offset by mutableStateOf(initial)
        private set
    var size: IntSize by mutableStateOf(IntSize.Zero)

    /** Where the finger took hold of it: the card turns around this point, so it stays under the finger. */
    var grip: TransformOrigin by mutableStateOf(FREE)
        private set

    /** Off the stack: in the hand, or on its way out. */
    var lifted: Boolean by mutableStateOf(false)
        private set

    /** What letting go now would do. */
    var armed: SwipeDecision by mutableStateOf(SwipeDecision.Cancel)
        private set

    /** How much of it still shows, where less motion is asked for: it fades instead of flying. */
    var shown: Float by mutableFloatStateOf(1f)
        private set

    /** How far down the hand has pulled it (up is negative). Thrown, it keeps that, so what stands on it leaves with it; a card that comes by itself has none. */
    val pulled: Float get() = letGo ?: offset.y

    /** [pulled] once the hand is off it, null while the hand or its spring has it. */
    private var letGo: Float? by mutableStateOf(0f)

    private var motion: Job? = null

    /** -1 (pass) to 1 (like). */
    val progress: Float get() = SwipeThresholds.progress(offset.x, size.width.toFloat())

    /** 0 to 1 towards a super like, while it goes up more than sideways. */
    val upProgress: Float get() = SwipeThresholds.upProgress(offset.x, offset.y, size.height.toFloat())

    val goesUp: Boolean get() = offset.y < 0f && abs(offset.y) > abs(offset.x)

    /** The tilt now, in degrees. */
    val turn: Float get() = SwipeThresholds.rotation(offset.x, size.width.toFloat(), grabbedLowerHalf = grip.pivotFractionY > 0.5f)

    /** A finger takes hold of it at [at], wherever an animation had it. */
    fun take(at: Offset) {
        motion?.cancel()
        // The turn it has already is kept: a card caught in the air is not turned around another point.
        if (offset == Offset.Zero && size != IntSize.Zero) grip = TransformOrigin(at.x / size.width, at.y / size.height)
        letGo = null
        lifted = true
    }

    fun drag(by: Offset) {
        offset += by
    }

    /** What letting go would do from here on; true when that has just become something. */
    fun arm(decision: SwipeDecision): Boolean {
        if (decision == armed) return false
        armed = decision
        return decision != SwipeDecision.Cancel
    }

    /** Back to its place, with the finger's speed and a soft spring. */
    suspend fun settle(velocity: Velocity = Velocity.Zero, reduced: Boolean = false) {
        armed = SwipeDecision.Cancel
        lifted = false
        if (reduced) offset = Offset.Zero else move(Offset.Zero, Motion.snapBack(), Offset(velocity.x, velocity.y))
    }

    /**
     * Off the screen in the direction of [action], as fast as the finger
     * threw it ([velocity]); done once it is out of sight. With less motion
     * asked for it fades where it is.
     */
    suspend fun flyOut(action: SwipeAction, velocity: Velocity, reduced: Boolean) {
        letGo = pulled
        lifted = true
        armed = action.decision
        if (reduced) {
            animate(shown, 0f, animationSpec = tween(Motion.REDUCED_MS)) { value, _ -> shown = value }
            return
        }
        val w = max(size.width, 1).toFloat()
        val h = max(size.height, 1).toFloat()
        val from = offset
        val to = when (action) {
            SwipeAction.Superlike -> Offset(from.x * 0.5f, -h * FAR)
            SwipeAction.Pass -> Offset(-w * FAR, from.y + velocity.y * CARRY - h * 0.05f)
            else -> Offset(w * FAR, from.y + velocity.y * CARRY - h * 0.05f)
        }
        move(to, spring(dampingRatio = 0.9f, stiffness = Spring.StiffnessLow), Offset(velocity.x, velocity.y)) { abs(it.x) > w * GONE || it.y < -h * GONE }
    }

    /** A card coming back (rewind, a like that did not go): in from the side it left by, turning as it comes. */
    suspend fun enter(reduced: Boolean) {
        letGo = 0f
        armed = SwipeDecision.Cancel
        lifted = false
        if (reduced) {
            offset = Offset.Zero
            animate(0f, 1f, animationSpec = tween(Motion.REDUCED_MS)) { value, _ -> shown = value }
        } else {
            shown = 1f
            move(Offset.Zero, spring(dampingRatio = 0.74f, stiffness = 300f), Offset.Zero)
        }
    }

    private suspend fun move(to: Offset, spec: AnimationSpec<Offset>, velocity: Offset, until: (Offset) -> Boolean = { false }) = coroutineScope {
        motion?.cancel()
        motion = coroutineContext.job
        AnimationState(Offset.VectorConverter, offset, velocity).animateTo(to, spec) {
            offset = value
            if (until(value)) cancelAnimation()
        }
        Unit
    }

    private companion object {
        /** Nobody holds it: it turns around its middle. */
        val FREE = TransformOrigin(0.5f, 0.5f)

        /** Card widths or heights away: where a throw goes, and where even a turned card is out of sight. */
        const val FAR = 1.9f
        const val GONE = 1.5f

        /** Seconds of the finger's way up or down that a sideways throw still carries. */
        const val CARRY = 0.12f
    }
}

/** The decision a throw for this action would have been. */
internal val SwipeAction.decision: SwipeDecision
    get() = when (this) {
        SwipeAction.Like -> SwipeDecision.Like
        SwipeAction.Pass -> SwipeDecision.Pass
        SwipeAction.Superlike -> SwipeDecision.Superlike
        SwipeAction.Unknown -> SwipeDecision.Cancel
    }
