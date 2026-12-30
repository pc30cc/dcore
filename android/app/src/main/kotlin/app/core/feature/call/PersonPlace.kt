package app.core.feature.call

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.unit.dp
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * The [person] a little above the middle of the room, and what is said
 * [under] them. They stand as if nothing were under them, so a notice that
 * comes and goes moves nobody; only where the room is too small for both do
 * they make way. To another place, as the buttons below take or give room,
 * they go with a soft spring: one layout, then a layer that catches up.
 */
@Composable
internal fun PersonPlace(modifier: Modifier, under: @Composable () -> Unit, person: @Composable () -> Unit) {
    val scope = rememberCoroutineScope()
    val steps = remember(scope) { Steps(scope) }
    val still = LocalReducedMotion.current
    Layout(contents = listOf(person, under), modifier = modifier) { (persons, unders), constraints ->
        val free = constraints.copy(minWidth = 0, minHeight = 0)
        val above = persons.map { it.measure(free) }
        val below = unders.map { it.measure(free) }
        val tall = above.sumOf { it.height }
        val deep = below.sumOf { it.height }.let { it + minOf(it, CLEAR.roundToPx()) }
        val height = maxOf(constraints.minHeight, tall + deep)
        val top = minOf(ABOVE_MIDDLE.align(tall, height), height - tall - deep)
        val behind = steps.to(top, still)
        layout(constraints.maxWidth, height) {
            var y = top
            (above + below).forEach {
                it.placeWithLayer((constraints.maxWidth - it.width) / 2, y) { translationY = behind() }
                y += it.height
            }
        }
    }
}

/** A height reached with a spring: the first one at once, every other from where they stand. */
private class Steps(private val scope: CoroutineScope) {
    private var at: Animatable<Float, AnimationVector1D>? = null
    private var goal = 0

    /** They belong at [top] from this layout on. The answer says how far they still are from it, for a layer to read while they move. */
    fun to(top: Int, still: Boolean): () -> Float {
        val now = at ?: Animatable(top.toFloat()).also {
            at = it
            goal = top
        }
        if (top != goal) {
            goal = top
            scope.launch { if (still) now.snapTo(top.toFloat()) else now.animateTo(top.toFloat(), Motion.photo()) }
        }
        return { now.value - top }
    }
}

/** From the top of the room (-1) to its foot (1). */
private val ABOVE_MIDDLE = BiasAlignment.Vertical(-0.1f)

/** What is said keeps this far from the buttons under the room. */
private val CLEAR = 14.dp
