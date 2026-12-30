package app.core.feature.call

import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.changedToDown
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalViewConfiguration
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import kotlinx.coroutines.delay

/**
 * The name and the buttons over a picture that fills the screen: there when
 * they are wanted, gone a few seconds after the last touch, back on a tap.
 */
@Stable
internal class VideoChrome {
    var shown by mutableStateOf(true)
        private set

    /** Grows each time they come back. */
    var returns by mutableIntStateOf(0)
        private set

    /** Whether they may go: a picture fills the screen and nothing on it is waiting to be read or answered. */
    var mayGo by mutableStateOf(false)
        internal set

    /** Grows with every touch, so the wait begins anew. */
    internal var touches by mutableIntStateOf(0)
        private set

    fun touched() {
        touches += 1
    }

    fun show(on: Boolean) {
        if (on && !shown) returns += 1
        shown = on
    }

    fun toggle() {
        show(!shown)
        touched()
    }
}

/** The page's [VideoChrome]: it goes after [seconds] while it [mayGo], and is always there while it may not. */
@Composable
internal fun rememberVideoChrome(mayGo: Boolean, seconds: Int): VideoChrome {
    val chrome = remember { VideoChrome() }
    LaunchedEffect(mayGo, seconds, chrome.shown, chrome.touches) {
        chrome.mayGo = mayGo
        if (!mayGo) {
            chrome.show(true)
        } else if (chrome.shown) {
            delay(seconds * 1_000L)
            chrome.show(false)
        }
    }
    return chrome
}

/** [content] while [shown], fading in and out; its room is kept meanwhile, so nothing around it moves as it comes and goes. */
@Composable
internal fun Chrome(shown: Boolean, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val fade = tween<Float>(if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.MEDIUM_MS)
    Box(modifier.keepsRoom(), propagateMinConstraints = true) {
        AnimatedVisibility(shown, enter = fadeIn(fade), exit = fadeOut(fade), label = "chrome") { content() }
    }
}

/**
 * One thing in another's place: what was there goes before the new one comes,
 * so the two are never read over each other. The room is the new one's at once.
 */
@Composable
internal fun <S> givesWay(): AnimatedContentTransitionScope<S>.() -> ContentTransform {
    val comes = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.MEDIUM_MS
    return { fadeIn(tween(comes, delayMillis = Motion.INSTANT_MS)) togetherWith fadeOut(tween(Motion.INSTANT_MS)) using SizeTransform(clip = false) { _, _ -> snap() } }
}

/**
 * For as long as two taps may be one double tap, a finger that comes down
 * here after [what] is here has changed presses nothing, and none does as it
 * opens where [opening]: the second tap of a hurried finger, or one on its
 * way to what was here before, would press the button that came in its place.
 * TalkBack and keys press at once.
 */
@Composable
internal fun Modifier.takesNoHurriedTap(what: Any?, opening: Boolean = false): Modifier {
    val wait = LocalViewConfiguration.current.doubleTapTimeoutMillis
    val changes = remember { intArrayOf(if (opening) 1 else 0) }
    val fresh = remember(what) { mutableStateOf(changes[0]++ > 0) }
    LaunchedEffect(fresh) {
        // Counted from when it can be seen, however long its first frame took.
        withFrameNanos { }
        delay(wait)
        fresh.value = false
    }
    val now by rememberUpdatedState(fresh)
    return pointerInput(Unit) {
        awaitPointerEventScope {
            // Too soon, and so until it is lifted.
            val hurried = mutableSetOf<PointerId>()
            while (true) {
                for (finger in awaitPointerEvent(PointerEventPass.Initial).changes) {
                    if (now.value && finger.changedToDown()) hurried += finger.id
                    if (finger.id in hurried) finger.consume()
                    if (!finger.pressed) hurried -= finger.id
                }
            }
        }
    }
}

/** As high as it was while there was something in it. */
@Composable
private fun Modifier.keepsRoom(): Modifier {
    val height = remember { intArrayOf(0) }
    return layout { measurable, constraints ->
        val content = measurable.measure(constraints)
        if (content.height > 0) height[0] = content.height
        layout(content.width, height[0].coerceAtMost(constraints.maxHeight)) { content.placeRelative(0, 0) }
    }
}

/** Tells [chrome] of every finger that comes down in this place, whatever it then does there. */
internal fun Modifier.keeps(chrome: VideoChrome): Modifier = pointerInput(chrome) {
    awaitPointerEventScope {
        while (true) {
            if (awaitPointerEvent(PointerEventPass.Initial).changes.any { it.changedToDown() }) chrome.touched()
        }
    }
}

/** Whether TalkBack reads the screen by touch, as it is turned on and off: nothing then hides or closes by itself. */
@Composable
internal fun rememberTouchExploration(): Boolean {
    val context = LocalContext.current
    val manager = remember(context) { context.getSystemService(AccessibilityManager::class.java) }
    var on by remember(manager) { mutableStateOf(manager?.isTouchExplorationEnabled == true) }
    DisposableEffect(manager) {
        val listener = AccessibilityManager.TouchExplorationStateChangeListener { on = it }
        manager?.addTouchExplorationStateChangeListener(listener)
        onDispose { manager?.removeTouchExplorationStateChangeListener(listener) }
    }
    return on
}
