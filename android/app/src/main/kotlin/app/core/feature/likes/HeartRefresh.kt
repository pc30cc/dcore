package app.core.feature.likes

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshState
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.heartPath
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter

/**
 * Pull to read a page again, in the app's own mark. The page gives way to
 * the finger, and in the gap a heart fills with the pull; full, it is felt,
 * and let go it beats there until the page is read. A page that starts
 * under the status bar opens its gap [below] it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HeartRefreshBox(refreshing: Boolean, onRefresh: () -> Unit, modifier: Modifier = Modifier, below: Dp = 0.dp, content: @Composable BoxScope.() -> Unit) {
    val pull = rememberPullToRefreshState()
    val finger = remember { FingerOnly() }
    val haptics = rememberHaptics()
    LaunchedEffect(pull, refreshing) {
        // Under the finger only: on its way back, or while the list is read, a full heart is no news.
        if (!refreshing) snapshotFlow { pull.distanceFraction >= 1f }.distinctUntilChanged().filter { it && !pull.isAnimating }.collect { haptics(Touch.Threshold) }
    }
    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = onRefresh,
        state = pull,
        modifier = modifier,
        indicator = { PullHeart(pull, refreshing, Modifier.align(Alignment.TopCenter).padding(top = below)) },
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .graphicsLayer { translationY = HeartRefreshLayout.gap.toPx() * pull.distanceFraction }
                .nestedScroll(finger)
                .pointerInput(finger) {
                    awaitPointerEventScope { while (true) finger.down = awaitPointerEvent(PointerEventPass.Initial).changes.any { it.pressed } }
                },
            content = content,
        )
    }
}

/**
 * Lets only a finger pull. What TalkBack or a mouse wheel scrolls past the
 * top has no moment of letting go, so the page would stay pulled open.
 */
private class FingerOnly : NestedScrollConnection {
    var down = false

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset =
        if (source == NestedScrollSource.UserInput && !down && available.y > 0f) Offset(0f, available.y) else Offset.Zero
}

/** The heart in the middle of the gap the pull opens: an outline that fills from its tip, then beats. TalkBack hears that the page is read. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PullHeart(pull: PullToRefreshState, refreshing: Boolean, modifier: Modifier) {
    val t = AppTheme.template
    val beat = heartbeat(refreshing)
    val line = t.colors.like
    val fill = t.paints.likeFill
    val reading = brandString(R.string.ui_loading)
    Spacer(
        modifier
            .then(
                if (!refreshing) {
                    Modifier
                } else {
                    Modifier.semantics {
                        contentDescription = reading
                        liveRegion = LiveRegionMode.Polite
                    }
                },
            )
            .size(HeartRefreshLayout.gap)
            .graphicsLayer {
                val far = pull.distanceFraction
                alpha = ((far - 0.22f) / 0.4f).coerceIn(0f, 1f)
                val grown = (0.55f + 0.45f * far.coerceAtMost(1f)) * beat.value
                scaleX = grown
                scaleY = grown
                // Centred in what is open of the gap.
                translationY = size.height * (far - 1f) / 2f
            }
            .drawWithCache {
                val heart = heartPath().apply {
                    transform(
                        Matrix().apply {
                            translate(size.width / 2f, size.height / 2f)
                            scale(HeartRefreshLayout.heart.toPx(), HeartRefreshLayout.heart.toPx())
                        },
                    )
                }
                val box = heart.getBounds()
                val edge = Stroke(HeartRefreshLayout.line.toPx(), join = StrokeJoin.Round)
                onDrawBehind {
                    val full = if (refreshing) 1f else pull.distanceFraction.coerceIn(0f, 1f)
                    drawPath(heart, line, style = edge)
                    clipRect(top = box.bottom - box.height * full) { drawPath(heart, fill) }
                }
            },
    )
}

/** 1 at rest; while [beating] two quick beats and a pause, as a heart does (still with reduced motion). */
@Composable
private fun heartbeat(beating: Boolean): State<Float> {
    if (!beating || LocalReducedMotion.current) return remember { mutableFloatStateOf(1f) }
    return rememberInfiniteTransition(label = "heart").animateFloat(
        initialValue = 1f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            keyframes {
                durationMillis = BEAT_MS
                1f at 0 using Motion.Standard
                1.22f at 130 using Motion.Standard
                1.02f at 280 using Motion.Standard
                1.16f at 420 using Motion.Standard
                1f at 640
            },
            RepeatMode.Restart,
        ),
        label = "beat",
    )
}

private const val BEAT_MS = 1_050

private object HeartRefreshLayout {
    /** How far the list gives way at a full pull. */
    val gap = 64.dp
    val heart = 30.dp
    val line = 1.8.dp
}
