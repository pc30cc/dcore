package app.core.ui.components

import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.EaseInOutSine
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.node.GlobalPositionAwareModifierNode
import androidx.compose.ui.node.LayoutAwareModifierNode
import androidx.compose.ui.node.LayoutModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.invalidateMeasurement
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlin.math.abs
import kotlin.math.roundToInt

/** The photograph behind one page, asked for by what is on it ([PagePhoto]) and drawn by the page ([PagePhotoBox]). */
private class PagePhotoState {
    @get:DrawableRes var photo: Int? by mutableStateOf(null)

    /** Where the page's words begin now, in px from the page's top (not a number until they are placed). Read while drawing only. */
    var words by mutableFloatStateOf(Float.NaN)

    /** The page, to say how far down it something lies. */
    var page: LayoutCoordinates? = null
}

private val LocalPagePhoto = compositionLocalOf<PagePhotoState?> { null }

/**
 * A page of the page's colour which can carry a photograph: clear and at
 * full strength from the top edge down, under the status bar and the page's
 * own title, melting into the page just over the words ([PagePhotoLead]).
 * Pages in it share the one place, so they draw no background of their own
 * over it. One photograph dissolves into the next.
 */
@Composable
fun PagePhotoBox(modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    val state = remember { PagePhotoState() }
    val still = LocalReducedMotion.current
    Box(modifier.background(AppTheme.template.colors.bg).onPlaced { state.page = it }) {
        AnimatedContent(
            targetState = state.photo,
            modifier = Modifier.fillMaxSize(),
            transitionSpec = {
                val comes = if (still) Motion.REDUCED_MS else Motion.EMPHASIZED_MS
                val goes = if (still) Motion.REDUCED_MS else Motion.MEDIUM_MS
                fadeIn(tween(comes, easing = Motion.Standard)) togetherWith fadeOut(tween(goes, easing = Motion.Standard)) using null
            },
            label = "page photo",
        ) { photo -> if (photo != null) PagePhotoLayer(photo, state) }
        CompositionLocalProvider(LocalPagePhoto provides state) { content() }
    }
}

/** While composed, [photo] lies behind the page it is on (nothing where the page has no place for one). */
@Composable
fun PagePhoto(@DrawableRes photo: Int) {
    val state = LocalPagePhoto.current ?: return
    DisposableEffect(state, photo) {
        state.photo = photo
        onDispose { if (state.photo == photo) state.photo = null }
    }
}

/** Whether a photograph lies behind this page now. */
@Composable
internal fun pageCarriesPhoto(): Boolean = LocalPagePhoto.current?.photo != null

/** Whether this page has a place for a photograph ([PagePhotoBox]); a sheet has none. */
@Composable
internal fun pageTakesPhoto(): Boolean = LocalPagePhoto.current != null

/**
 * Room over a page's words that leaves the photograph free: the words under
 * it in the same column begin [WORDS_AT] of the page's height down, whatever
 * stands over them and however the page places them. Where that leaves them
 * too little room over the tab bar they move up, never above [WORDS_HIGHEST]
 * (from there the page scrolls), and the photograph melts away above them.
 */
@Composable
fun PagePhotoLead() {
    val state = LocalPagePhoto.current ?: return
    val under = (LocalTabBarSpace.current ?: WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()) + Space.lg
    Spacer(Modifier.then(WordsUnderPhoto(state, with(LocalDensity.current) { under.roundToPx() })))
}

private data class WordsUnderPhoto(val state: PagePhotoState, val under: Int) : ModifierNodeElement<WordsUnderPhotoNode>() {
    override fun create() = WordsUnderPhotoNode(state, under)

    override fun update(node: WordsUnderPhotoNode) {
        node.state = state
        node.under = under
        node.settle()
    }

    override fun InspectorInfo.inspectableProperties() {
        name = "wordsUnderPhoto"
    }
}

/**
 * A spacer that finds its own height: it looks where it came to lie and
 * asks for more or less until its end is where the words belong. The page
 * may centre them (then they move by half of what the spacer grows) or
 * start them at its top, so the step after the first goes by how far the
 * last one moved them. All of it happens in the layout of one frame.
 */
private class WordsUnderPhotoNode(var state: PagePhotoState, var under: Int) :
    Modifier.Node(),
    LayoutModifierNode,
    LayoutAwareModifierNode,
    GlobalPositionAwareModifierNode {
    private var lead = 0
    private var steps = 0
    private var last: Pair<Int, Float>? = null

    fun settle() {
        steps = 0
        last = null
    }

    override fun MeasureScope.measure(measurable: Measurable, constraints: Constraints): MeasureResult {
        val placeable = measurable.measure(Constraints.fixed(constraints.minWidth, 0))
        return layout(placeable.width, lead) { placeable.place(0, 0) }
    }

    override fun onPlaced(coordinates: LayoutCoordinates) {
        if (steps >= MOST_STEPS) return
        val page = state.page?.takeIf { it.isAttached } ?: return
        val end = page.localPositionOf(coordinates, Offset.Zero).y + lead
        val words = coordinates.parentLayoutCoordinates?.let { it.size.height - it.localPositionOf(coordinates, Offset.Zero).y - lead } ?: 0f
        val want = minOf(page.size.height * WORDS_AT, page.size.height - under - words).coerceAtLeast(page.size.height * WORDS_HIGHEST)
        val off = want - end
        if (abs(off) < 1f) {
            steps = MOST_STEPS
            return
        }
        val moved = last?.let { (lead0, end0) -> if (lead == lead0) null else (end - end0) / (lead - lead0) }?.takeIf { it > 0.1f } ?: 1f
        last = lead to end
        steps++
        lead = (lead + off / moved).roundToInt().coerceAtLeast(0)
        invalidateMeasurement()
    }

    override fun onGloballyPositioned(coordinates: LayoutCoordinates) {
        val page = state.page?.takeIf { it.isAttached } ?: return
        state.words = page.localPositionOf(coordinates, Offset(0f, lead.toFloat())).y
    }

    override fun onDetach() {
        state.words = Float.NaN
    }
}

@Composable
private fun PagePhotoLayer(@DrawableRes photo: Int, state: PagePhotoState) {
    val t = AppTheme.template
    val drift = slowDrift()
    Box(
        Modifier.fillMaxSize().clearAndSetSemantics {}.drawWithCache {
            val bg = t.colors.bg
            val top = TOP_WASH.toPx()
            val wash = topWash(t, top)
            val band = size.height * MELT
            val melt = Brush.verticalGradient(*MELTING.map { (at, share) -> at to bg.copy(alpha = share) }.toTypedArray(), endY = band)
            onDrawWithContent {
                drawContent()
                drawRect(wash, size = Size(size.width, top))
                // The page's colour rises to the words, and with them while they scroll.
                val words = if (state.words.isNaN()) size.height * WORDS_AT else state.words
                val end = (words - MELT_GAP.toPx()).coerceAtLeast(0f)
                translate(top = end - band) { drawRect(melt, size = Size(size.width, band)) }
                drawRect(bg, topLeft = Offset(0f, end), size = Size(size.width, (size.height - end).coerceAtLeast(0f)))
            }
        },
    ) {
        Image(
            painterResource(photo),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            alignment = Alignment.TopCenter,
            modifier = Modifier.fillMaxWidth().fillMaxHeight(PHOTO_SHARE).graphicsLayer {
                val grown = 1f + DRIFT * drift.value
                scaleX = grown
                scaleY = grown
                transformOrigin = FACE
            },
        )
    }
}

/** The page's own colour over the photograph's top edge, so the title and the status bar over it stay readable. */
private fun topWash(t: AppTemplate, height: Float): Brush {
    val bg = t.colors.bg
    val most = if (t.dark) TOP_DARK else TOP_LIGHT
    return Brush.verticalGradient(
        0f to bg.copy(alpha = most),
        0.36f to bg.copy(alpha = most * 0.82f),
        0.62f to bg.copy(alpha = most * 0.42f),
        0.84f to bg.copy(alpha = most * 0.1f),
        1f to bg.copy(alpha = 0f),
        endY = height,
    )
}

/** 0 to 1 and back, slowly; 0 with reduced motion and on phones too weak to blur. */
@Composable
internal fun slowDrift(ms: Int = DRIFT_MS): State<Float> = if (LocalBlur.current && !LocalReducedMotion.current) {
    rememberInfiniteTransition(label = "drift").animateFloat(0f, 1f, infiniteRepeatable(tween(ms, easing = EaseInOutSine), RepeatMode.Reverse), label = "drift")
} else {
    remember { mutableFloatStateOf(0f) }
}

/** Where on the page the words begin, and the highest they may, as shares of its height. */
private const val WORDS_AT = 0.57f
private const val WORDS_HIGHEST = 0.44f

/** The part of the page's height the photograph is laid out in, and the part in which it melts away. */
private const val PHOTO_SHARE = 0.62f
private const val MELT = 0.17f
private val MELT_GAP = 6.dp

/** The melt, eased: how much of the page's colour lies over the photograph along it. */
private val MELTING = listOf(0f to 0f, 0.18f to 0.05f, 0.36f to 0.2f, 0.54f to 0.46f, 0.72f to 0.76f, 0.88f to 0.94f, 1f to 1f)

private val TOP_WASH = 176.dp
private const val TOP_LIGHT = 0.62f
private const val TOP_DARK = 0.78f

/** Drawn as large as [DRIFT] more at the far end of its drift, about the face. */
private const val DRIFT = 0.04f
private const val DRIFT_MS = 14_000
private val FACE = TransformOrigin(0.5f, 0.34f)

/** A layout that never settles is left where it is after this many steps. */
private const val MOST_STEPS = 8
