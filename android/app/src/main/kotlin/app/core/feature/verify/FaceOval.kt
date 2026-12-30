package app.core.feature.verify

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.feature.paywall.AuroraTitle
import app.core.ui.components.lineTall
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlin.math.roundToInt

/** The camera's page on the design's phone (dp). */
private object StageLayout {
    val top: Dp = 6.dp

    /** The moving face over the words: smaller on a short phone. */
    val art: Dp = 72.dp
    val artShort: Dp = 52.dp
    val short: Dp = 700.dp
    val artGap: Dp = 6.dp
    val aroundOval: Dp = 18.dp
    val side: Dp = 44.dp
    val dockBottom: Dp = 12.dp
    val dockGap: Dp = 12.dp
    val button: Dp = 56.dp

    /** A face's own shape: as wide as this share of its height. */
    const val OVAL = 0.74f

    /** The words never take more of a short phone with large text than this. */
    const val WORDS_MOST = 0.2f

    val ring: Dp = 6.dp
    val ringGap: Dp = 8.dp
    val glow: Dp = 16.dp
}

/**
 * Where things are in front of the camera, in pixels: the words, the oval
 * under them and what is pressed under it. Worked out from the page and the
 * reader's text size alone, never from what is said at the moment, so the
 * oval does not move while somebody holds their face in it.
 */
@Stable
internal class StagePlan(val words: Rect, val oval: Rect, val dock: Rect, val art: Dp)

@Composable
internal fun rememberStagePlan(width: Int, height: Int): StagePlan {
    val t = AppTheme.template
    val density = LocalDensity.current
    val top = WindowInsets.statusBars.getTop(density)
    val bottom = WindowInsets.navigationBars.getBottom(density)
    return remember(width, height, top, bottom, density, t) {
        with(density) {
            val art = if (height.toDp() < StageLayout.short) StageLayout.artShort else StageLayout.art
            val titles = minOf(lineTall(t.type.h1).toPx() * 2, height * StageLayout.WORDS_MOST)
            val words = Rect(0f, top + StageLayout.top.toPx(), width.toFloat(), top + (StageLayout.top + art + StageLayout.artGap).toPx() + titles)
            val tip = minOf(lineTall(t.type.bodySm).toPx() * 2, height * StageLayout.WORDS_MOST / 2) + Space.lg.toPx()
            val dockHeight = tip + (StageLayout.dockGap * 2 + StageLayout.button + Space.minTouch + StageLayout.dockBottom).toPx() + bottom
            val dock = Rect(0f, height - dockHeight, width.toFloat(), height.toFloat())
            val room = Rect(StageLayout.side.toPx(), words.bottom + StageLayout.aroundOval.toPx(), width - StageLayout.side.toPx(), dock.top - StageLayout.aroundOval.toPx())
            val tall = minOf(room.height, room.width / StageLayout.OVAL).coerceAtLeast(1f)
            val oval = Rect(room.center - Offset(tall * StageLayout.OVAL / 2, tall / 2), Size(tall * StageLayout.OVAL, tall))
            StagePlan(words, oval, dock, art)
        }
    }
}

/** Measured for exactly [place] of the page and put there. */
internal fun Modifier.at(place: Rect): Modifier = layout { measurable, constraints ->
    val it = measurable.measure(Constraints.fixed(place.width.roundToInt().coerceAtLeast(0), place.height.roundToInt().coerceAtLeast(0)))
    layout(constraints.maxWidth, constraints.maxHeight) { it.place(place.left.roundToInt(), place.top.roundToInt()) }
}

/** Leaves the oval [hole] out of everything drawn after it, as far as it is [open] (0 to 1). */
internal fun Modifier.cutOut(hole: Rect, open: () -> Float): Modifier = drawWithCache {
    val path = Path()
    onDrawWithContent {
        val share = open()
        if (share <= 0f) return@onDrawWithContent drawContent()
        path.reset()
        path.addOval(Rect(hole.center - Offset(hole.width, hole.height) * (share / 2f), Size(hole.width * share, hole.height * share)))
        clipPath(path, ClipOp.Difference) { this@onDrawWithContent.drawContent() }
    }
}

/**
 * The ring round the oval, in [parts] with a gap between them, filled as far
 * as [share] (0 to 1 of all of it) from the top, in the direction the
 * language is read.
 */
@Composable
internal fun OvalRing(oval: Rect, parts: Int, share: () -> Float, modifier: Modifier = Modifier) {
    Canvas(modifier.fillMaxSize().clearAndSetSemantics {}) {
        val out = StageLayout.ringGap.toPx() + StageLayout.ring.toPx() / 2
        val box = oval.inflate(out)
        val way = if (layoutDirection == LayoutDirection.Rtl) -1f else 1f
        val each = 360f / parts
        val gap = if (parts > 1) GAP else 0f
        val filled = share().coerceIn(0f, 1f) * parts
        repeat(parts) { i ->
            val from = TOP + way * (each * i + gap / 2)
            val whole = way * (each - gap)
            drawArc(Color.White.copy(alpha = 0.24f), from, whole, false, box.topLeft, box.size, style = Stroke(StageLayout.ring.toPx(), cap = StrokeCap.Round))
            val part = (filled - i).coerceIn(0f, 1f)
            if (part > 0f) {
                // Its light, in a few soft steps instead of a blur.
                for (step in GLOW) {
                    drawArc(Color.White.copy(alpha = GLOW_ALPHA), from, whole * part, false, box.topLeft, box.size, style = Stroke((StageLayout.ring + StageLayout.glow * step).toPx(), cap = StrokeCap.Round))
                }
                drawArc(Color.White, from, whole * part, false, box.topLeft, box.size, style = Stroke(StageLayout.ring.toPx(), cap = StrokeCap.Round))
            }
        }
    }
}

/** What is said over the oval: a picture of it ([art]) and the words, at most two lines. */
internal class StageWords(val key: Any, val text: String, val art: @Composable (Dp) -> Unit)

/** [words] over the oval, the next ones coming up as the last ones go; TalkBack says each of them at once. */
@Composable
internal fun StageWordsAt(plan: StagePlan, words: StageWords, modifier: Modifier = Modifier) {
    val still = LocalReducedMotion.current
    AnimatedContent(
        targetState = words,
        modifier = modifier.at(plan.words),
        transitionSpec = {
            if (still) {
                fadeIn(tween(Motion.REDUCED_MS)) togetherWith fadeOut(tween(Motion.REDUCED_MS))
            } else {
                (slideInVertically(tween(Motion.LONG_MS, easing = Motion.EmphasizedDecelerate)) { it / 5 } + fadeIn(tween(Motion.MEDIUM_MS)))
                    .togetherWith(slideOutVertically(tween(Motion.SHORT_MS)) { -it / 8 } + fadeOut(tween(Motion.SHORT_MS)))
            }
        },
        contentKey = { it.key },
        label = "words",
    ) { said ->
        Column(
            Modifier.fillMaxSize().padding(horizontal = Space.gutter),
            verticalArrangement = Arrangement.spacedBy(StageLayout.artGap, Alignment.Bottom),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            said.art(plan.art)
            AuroraTitle(
                said.text,
                AppTheme.template.type.h1,
                TextAlign.Center,
                Modifier.weight(1f, fill = false).semantics {
                    heading()
                    liveRegion = LiveRegionMode.Assertive
                },
            )
        }
    }
}

/** What is pressed under the oval, at the bottom of the page. */
@Composable
internal fun StageDock(plan: StagePlan, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val density = LocalDensity.current
    val bottom = with(density) { WindowInsets.navigationBars.getBottom(density).toDp() }
    Box(modifier.at(plan.dock), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = FaceLayout.content).fillMaxSize().padding(start = Space.gutter, end = Space.gutter, bottom = bottom + StageLayout.dockBottom),
            verticalArrangement = Arrangement.spacedBy(StageLayout.dockGap, Alignment.Bottom),
            horizontalAlignment = Alignment.CenterHorizontally,
            content = content,
        )
    }
}

/** What lies in the middle of the oval: the count, how much is sent. */
@Composable
internal fun InOval(plan: StagePlan, modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) =
    Box(modifier.at(plan.oval), contentAlignment = Alignment.Center, content = content)

/** Between two parts of the ring, in degrees. */
private const val GAP = 9f

/** How far each step of the ring's light reaches, as shares of all of it. */
private val GLOW = listOf(0.3f, 0.55f, 0.8f, 1f)
private const val GLOW_ALPHA = 0.055f
