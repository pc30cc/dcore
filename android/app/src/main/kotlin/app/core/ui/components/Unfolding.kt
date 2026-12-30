package app.core.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion

/** What opens in its place and shuts again (an answer under its question): it unfolds and folds away, or with reduced motion it fades. */
@Composable
fun Unfolding(shown: Boolean, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val still = LocalReducedMotion.current
    AnimatedVisibility(shown, modifier, enter = unfold(still), exit = foldAway(still)) { content() }
}

private fun unfold(still: Boolean): EnterTransition =
    if (still) fadeIn(tween(Motion.REDUCED_MS)) else expandVertically(tween(Motion.MEDIUM_MS, easing = Motion.EmphasizedDecelerate)) + fadeIn(tween(Motion.MEDIUM_MS))

private fun foldAway(still: Boolean): ExitTransition =
    if (still) fadeOut(tween(Motion.REDUCED_MS)) else shrinkVertically(tween(Motion.SHORT_MS, easing = Motion.Standard)) + fadeOut(tween(Motion.SHORT_MS))

/** A row of [FoldingRows]: what it shows, or showed last, and whether it is there, coming or going. */
private class Fold<T>(val id: Any, item: T, there: Boolean) {
    var item by mutableStateOf(item)
    val shown = MutableTransitionState(there)
}

/**
 * The rows of a list that one may leave while it is read (someone unblocked,
 * a phone signed out): it folds away where it stood, still saying what it
 * said, and the rows under it close up; one that comes unfolds. The first
 * ones are simply there. [row] draws an item: [first] when none that stays
 * is over it, [going] while it folds away.
 */
@Composable
fun <T> FoldingRows(items: List<T>, id: (T) -> Any, row: @Composable (item: T, first: Boolean, going: Boolean) -> Unit) {
    val still = LocalReducedMotion.current
    val folds = remember { mutableStateListOf<Fold<T>>().also { list -> items.forEach { list += Fold(id(it), it, there = true) } } }
    LaunchedEffect(items) {
        val next = folds.following(items, id)
        folds.clear()
        folds += next
    }
    val here = items.mapTo(HashSet(), id)
    val top = folds.indexOfFirst { it.id in here }
    Column {
        folds.forEachIndexed { index, fold ->
            key(fold.id) {
                AnimatedVisibility(fold.shown, enter = unfold(still), exit = foldAway(still)) {
                    row(fold.item, top < 0 || index <= top, fold.id !in here)
                }
                if (fold.shown.isIdle && !fold.shown.currentState) LaunchedEffect(fold) { folds.remove(fold) }
            }
        }
    }
}

/** The rows once the list is [items]: those in its order, and each one that is going still under the row it stood under. */
private fun <T> List<Fold<T>>.following(items: List<T>, id: (T) -> Any): List<Fold<T>> {
    val before = associateBy { it.id }
    val next = items.mapTo(mutableListOf()) { item ->
        (before[id(item)] ?: Fold(id(item), item, there = false)).also {
            it.item = item
            it.shown.targetState = true
        }
    }
    val here = next.mapTo(HashSet()) { it.id }
    forEachIndexed { i, fold ->
        if (fold.id in here) return@forEachIndexed
        fold.shown.targetState = false
        next.add(if (i == 0) 0 else next.indexOf(this[i - 1]) + 1, fold)
    }
    return next
}
