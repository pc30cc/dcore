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
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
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
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.node.CompositionLocalConsumerModifierNode
import androidx.compose.ui.node.GlobalPositionAwareModifierNode
import androidx.compose.ui.node.LayoutAwareModifierNode
import androidx.compose.ui.node.LayoutModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.node.invalidateMeasurement
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntSize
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

    /** Where what stands over the photograph ends now ([overPagePhoto]), as [words] is given; not a number where nothing does. */
    var over by mutableFloatStateOf(Float.NaN)
        private set

    /** How high all of it is together: the words find their place again when it changes. */
    var overHeight by mutableIntStateOf(0)
        private set

    private val standing = mutableMapOf<OverPhotoNode, Pair<Float, Int>>()

    /** [node] ends [bottom] px down the page now and is [height] px high; with no height it is gone. */
    fun stands(node: OverPhotoNode, bottom: Float, height: Int) {
        if (height > 0) standing[node] = bottom to height else standing.remove(node)
        over = standing.values.maxOfOrNull { it.first } ?: Float.NaN
        overHeight = standing.values.sumOf { it.second }
    }

    /**
     * Where the photograph begins on a page of [width] and [height]: at the
     * page's top; under something that stands over it, so far down that the
     * face comes out from under that.
     */
    fun begins(width: Float, height: Float): Float =
        if (over.isNaN()) 0f else (over - photoHeight(width, height) * OVER_HAIR).coerceAtLeast(0f).roundToInt().toFloat()
}

/** How high a photograph is drawn on a page of [width] and [height] (what of it lies under the page's words is not seen). */
private fun photoHeight(width: Float, height: Float): Float = maxOf(height * PHOTO_SHARE, width * PHOTO_RATIO)

private val LocalPagePhoto = compositionLocalOf<PagePhotoState?> { null }

/**
 * A page of the page's colour which can carry a photograph: clear and at
 * full strength from the top edge down, under the status bar and the page's
 * own title, melting into the page just over the words ([PagePhotoLead]).
 * What else a page keeps over it (cards, chips) says so ([overPagePhoto]).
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

/**
 * For what a page keeps over its photograph besides its title: a row of
 * cards, tabs with chips, buttons. The photograph then begins lower,
 * melting out of the page behind it, so the face comes out under it instead
 * of lying behind it. Without a photograph it does nothing.
 */
fun Modifier.overPagePhoto(): Modifier = this then OverPhoto

private data object OverPhoto : ModifierNodeElement<OverPhotoNode>() {
    override fun create() = OverPhotoNode()

    override fun update(node: OverPhotoNode) = Unit

    override fun InspectorInfo.inspectableProperties() {
        name = "overPagePhoto"
    }
}

/** Says where it ends: while the page is laid out, for the words under it, and again when the page scrolls. */
private class OverPhotoNode :
    Modifier.Node(),
    LayoutAwareModifierNode,
    GlobalPositionAwareModifierNode,
    CompositionLocalConsumerModifierNode {
    private var told: PagePhotoState? = null

    override fun onPlaced(coordinates: LayoutCoordinates) = tell(coordinates)

    override fun onGloballyPositioned(coordinates: LayoutCoordinates) = tell(coordinates)

    private fun tell(coordinates: LayoutCoordinates) {
        val state = currentValueOf(LocalPagePhoto) ?: return
        val page = state.page?.takeIf { it.isAttached } ?: return
        val height = coordinates.size.height
        told = state
        state.stands(this, page.localPositionOf(coordinates, Offset(0f, height.toFloat())).y, height)
    }

    override fun onDetach() {
        told?.stands(this, Float.NaN, 0)
        told = null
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
 * it in the same column (as high as they are) begin [WORDS_AT] of the page's
 * height down, whatever stands over them and however the page places them;
 * lower where the photograph begins lower ([overPagePhoto]), so the face
 * still ends over them. Where that leaves them too little room over the tab
 * bar they move up, never above [WORDS_HIGHEST] (from there the page
 * scrolls), and the photograph melts away above them.
 */
@Composable
fun PagePhotoLead() {
    val state = LocalPagePhoto.current ?: return
    val under = (LocalTabBarSpace.current ?: WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()) + Space.lg
    Spacer(Modifier.then(WordsUnderPhoto(state, with(LocalDensity.current) { under.roundToPx() })))
}

/**
 * Where a page's words begin that keep no room for the photograph
 * ([PagePhotoLead]), because something else of the page leads them. The
 * photograph ends where it always does, and higher where they come to lie
 * higher (a short phone, large text, a scrolled page): nobody reads them on it.
 */
@Composable
fun PagePhotoWords() {
    val state = LocalPagePhoto.current ?: return
    DisposableEffect(state) { onDispose { state.words = Float.NaN } }
    Spacer(
        Modifier.onGloballyPositioned { here ->
            val page = state.page?.takeIf { it.isAttached } ?: return@onGloballyPositioned
            state.words = minOf(page.localPositionOf(here, Offset.Zero).y, page.size.height * WORDS_AT)
        },
    )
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

    /** What the page was like when the place was found: another height, or more over the photograph, and it is looked for again. */
    private var foundIn = 0
    private var foundUnder = 0

    fun settle() {
        steps = 0
        last = null
    }

    override fun MeasureScope.measure(measurable: Measurable, constraints: Constraints): MeasureResult {
        val placeable = measurable.measure(Constraints.fixed(constraints.minWidth, 0))
        val under = state.overHeight
        if (under != foundUnder) {
            foundUnder = under
            settle()
        }
        return layout(placeable.width, lead) { placeable.place(0, 0) }
    }

    override fun onPlaced(coordinates: LayoutCoordinates) {
        val page = state.page?.takeIf { it.isAttached } ?: return
        val height = page.size.height
        if (height != foundIn) {
            foundIn = height
            settle()
        }
        if (steps >= MOST_STEPS) return
        val end = page.localPositionOf(coordinates, Offset.Zero).y + lead
        val words = coordinates.parentLayoutCoordinates?.let { it.size.height - it.localPositionOf(coordinates, Offset.Zero).y - lead } ?: 0f
        val face = Snapshot.withoutReadObservation { underTheFace(page.size) }
        val want = minOf(maxOf(height * WORDS_AT, face), height - under - words).coerceAtLeast(height * WORDS_HIGHEST)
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

    /** Where words under a photograph that begins lower than the page leave its face free of the melt. */
    private fun underTheFace(page: IntSize): Float {
        if (state.over.isNaN()) return 0f
        val (width, height) = page.width.toFloat() to page.height.toFloat()
        return state.begins(width, height) + photoHeight(width, height) * CHIN + height * MELT * (1f - MELT_CLEAR)
    }

    override fun onGloballyPositioned(coordinates: LayoutCoordinates) {
        val page = state.page?.takeIf { it.isAttached } ?: return
        state.words = page.localPositionOf(coordinates, Offset(0f, lead.toFloat())).y
    }

    override fun onDetach() {
        state.words = Float.NaN
    }
}

/** Where a photograph lies: from where it is drawn, where it has melted away, and whether it begins under something. */
private class PhotoPlace {
    var from = 0f
    var end = Float.NaN
    var under = false
}

@Composable
private fun PagePhotoLayer(@DrawableRes photo: Int, state: PagePhotoState) {
    val t = AppTheme.template
    val drift = slowDrift()
    val place = remember { PhotoPlace() }
    Box(
        Modifier.fillMaxSize().clearAndSetSemantics {}.drawWithCache {
            val bg = t.colors.bg
            val wash = topWash(t, TOP_WASH.toPx())
            val high = photoHeight(size.width, size.height)
            val band = size.height * MELT
            val melt = Brush.verticalGradient(*MELTING.map { (at, share) -> at to bg.copy(alpha = share) }.toTypedArray(), endY = band)
            val rise = high * RISE
            val rising = Brush.verticalGradient(*MELTING.map { (at, share) -> 1f - at to bg.copy(alpha = share) }.reversed().toTypedArray(), endY = rise)
            onDrawWithContent {
                // One that gives way to the next, or to a page without any, dissolves where it lay.
                if (state.photo == photo || place.end.isNaN()) {
                    val words = if (state.words.isNaN()) size.height * WORDS_AT else state.words
                    place.from = state.begins(size.width, size.height)
                    // The page's colour rises to the words, and with them while they scroll. On a
                    // whole pixel: a melt that ends inside one lets the photograph through as a line.
                    place.end = (words - MELT_GAP.toPx()).coerceAtLeast(0f).roundToInt().toFloat()
                    place.under = !state.over.isNaN()
                }
                val from = place.from
                val end = place.end
                translate(top = from) { this@onDrawWithContent.drawContent() }
                if (!place.under) {
                    drawRect(wash, size = Size(size.width, TOP_WASH.toPx()))
                } else {
                    drawRect(bg, size = Size(size.width, from))
                    translate(top = from) { drawRect(rising, size = Size(size.width, rise)) }
                    // No face in what is left between the two: then no photograph either.
                    val seen = ((end - band / 2 - from) / high - EYES) / EYES_ROOM
                    if (seen < 1f) drawRect(bg.copy(alpha = 1f - seen.coerceAtLeast(0f)), size = Size(size.width, end))
                }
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

/** The melt, eased: how much of the page's colour lies over the photograph along it, and how far into it the photograph is still clear. */
private val MELTING = listOf(0f to 0f, 0.18f to 0.05f, 0.36f to 0.2f, 0.54f to 0.46f, 0.72f to 0.76f, 0.88f to 0.94f, 1f to 1f)
private const val MELT_CLEAR = 0.36f

/**
 * The photographs: their height over their width, and, as shares of that
 * height, what lies over the hair, where the eyes and the chin are. One that
 * begins under something melts out of the page in its first [RISE]: what
 * stands over it is still on the page's colour, and what follows is clear.
 */
private const val PHOTO_RATIO = 1.3f
private const val OVER_HAIR = 0.07f
private const val EYES = 0.3f
private const val EYES_ROOM = 0.06f
private const val CHIN = 0.5f
private const val RISE = 0.15f

private val TOP_WASH = 176.dp
private const val TOP_LIGHT = 0.62f
private const val TOP_DARK = 0.78f

/** Drawn as large as [DRIFT] more at the far end of its drift, about the face. */
private const val DRIFT = 0.04f
private const val DRIFT_MS = 14_000
private val FACE = TransformOrigin(0.5f, 0.34f)

/** A layout that never settles is left where it is after this many steps. */
private const val MOST_STEPS = 8
