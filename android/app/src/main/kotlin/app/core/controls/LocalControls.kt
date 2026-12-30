package app.core.controls

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.core.common.Clock
import app.core.model.Control
import app.core.model.Controls

/** The panel's controls as the screens follow them: what they say [now], and the [turn] in which a place takes over what waits for it to be opened anew. */
@Immutable
data class ControlsHere(val now: Controls = Controls.Own, val turn: Any = Unit)

val LocalControls = staticCompositionLocalOf { ControlsHere() }

/** What [control] says for the place it is asked in: at once, or, where its value waits ([Control.later]), as it was when the place was opened. */
@Composable
fun <T> rememberControl(control: Control<T>): T {
    val here = LocalControls.current
    return if (control.later) remember(control, here.turn) { here.now[control] } else here.now[control]
}

/**
 * [said] (the configuration's; null until a copy is known, when [built], what
 * was said on the day of the build, stands in for it) with its turns: a new
 * one begins when the first copy comes in, and whenever the app comes back to
 * the front after [AWAY_MS] or more.
 */
@Composable
fun rememberControls(said: Controls?, clock: Clock, built: Controls = Controls.Own): ControlsHere {
    var returns by remember { mutableIntStateOf(0) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, clock) {
        var leftAt: Long? = null
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) leftAt = clock.nowMillis()
            if (event == Lifecycle.Event.ON_START) {
                leftAt?.let { if (clock.nowMillis() - it >= AWAY_MS) returns += 1 }
                leftAt = null
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    // The day of the build is known a moment after the start, and then only once.
    val turn = returns to (if (said == null) built else null)
    return remember(said, turn) { ControlsHere(said ?: built, turn) }
}

/** After this long somewhere else, a screen is opened anew in the person's eyes too. */
internal const val AWAY_MS = 10 * 60_000L
