package app.core.feature.match

import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.RenderEffect
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.feature.onboarding.LocalPreview
import app.core.media.PhotoImage
import app.core.media.blurHashBitmap
import app.core.ui.components.Celebration
import app.core.ui.components.CelebrationKind
import app.core.ui.components.HeartSeal
import app.core.ui.components.PersonSilhouette
import app.core.ui.components.auroraColors
import app.core.ui.components.heartPath
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.OnPhoto
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Touch
import app.core.ui.theme.outerShadow
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * How far each part of the match has come, 0 to 1: the two cards fly in and
 * meet ([cards], a little past 1 while they push each other), which sets off
 * the [heart], one ring of [light] and then the [words]. Everything reads
 * its value while it is drawn. [done] is the finished picture at once.
 */
@Stable
internal class MatchShow(done: Boolean) {
    private val start = if (done) 1f else 0f
    val cards = Animatable(start)
    val heart = Animatable(start)
    val light = Animatable(start)
    val words = Animatable(start)

    /** The cards have met while the reader watched: the burst belongs to this second and to no other. */
    var met by mutableStateOf(false)

    /** How far the [index]th thing under the photos has come: each starts a little after the one above it. */
    fun part(index: Int): Float {
        val from = index * STEP
        return Motion.EmphasizedDecelerate.transform(((words.value - from) / (1f - LAST * STEP)).coerceIn(0f, 1f))
    }

    companion object {
        const val TITLE = 0
        const val LINE = 1
        const val OPENERS = 2
        const val WRITE = 3
        const val LATER = 4
        private const val LAST = LATER
        private const val STEP = 0.1f
    }
}

/**
 * Plays the match once: a screen made again (a turned phone) and a reader
 * who asked for less motion get the finished picture. One touch when the
 * two meet, whichever way they do.
 */
@Composable
internal fun rememberMatchShow(): MatchShow {
    val reduced = LocalReducedMotion.current
    val touch = rememberHaptics()
    var seen by rememberSaveable { mutableStateOf(false) }
    val show = remember { MatchShow(done = reduced || seen) }
    LaunchedEffect(show) {
        if (seen) return@LaunchedEffect
        if (reduced) {
            seen = true
            touch(Touch.Success)
            return@LaunchedEffect
        }
        coroutineScope {
            show.cards.animateTo(1f, spring(dampingRatio = 0.66f, stiffness = 105f)) {
                if (show.met || value < 1f) return@animateTo
                show.met = true
                seen = true
                touch(Touch.Success)
                launch {
                    show.heart.animateTo(1f, spring(dampingRatio = 0.45f, stiffness = 420f))
                    delay(HEART_WAITS_MS)
                    show.heart.animateTo(1f, keyframes { durationMillis = BEAT_MS; 1.13f at 110; 1f at 250; 1.09f at 360; 1f at BEAT_MS })
                }
                launch { show.light.animateTo(1f, tween(LIGHT_MS, easing = LinearEasing)) }
                launch { show.words.animateTo(1f, tween(WORDS_MS, delayMillis = WORDS_AFTER_MS, easing = LinearEasing)) }
            }
        }
    }
    return show
}

/**
 * What the match lies on: both photos, large and blurred, melting into each
 * other and into the festive ground under this (`aurora`), dimmed just
 * enough for white words. Where the phone may not blur, the photos' own soft
 * colours stand in.
 */
@Composable
internal fun MatchGround(mine: MatchPhoto?, hers: MatchPhoto?, modifier: Modifier = Modifier) {
    val template = AppTheme.template
    val deep = remember(template) { lerp(auroraColors(template).ground, Color.Black, SceneLayout.DEEP) }
    Box(modifier.fillMaxSize().clearAndSetSemantics {}) {
        // Left and right as the cards are, in every language.
        Melted(mine, left = true, Modifier.align(AbsoluteAlignment.TopLeft))
        Melted(hers, left = false, Modifier.align(AbsoluteAlignment.TopRight))
        Box(
            Modifier.fillMaxSize().drawWithCache {
                // On a page on its side the words lie where the ground is lightest, so it is a little darker.
                val more = if (size.width > size.height) SceneLayout.WIDE_DARKER else 1f
                val veil = Brush.verticalGradient(*SceneLayout.VEIL.map { (at, dark) -> at to deep.copy(alpha = dark * more) }.toTypedArray())
                onDrawBehind { drawRect(veil) }
            },
        )
    }
}

/** One photo as light: its half of the page and a little of the other, gone towards the middle and the foot. */
@Composable
private fun Melted(photo: MatchPhoto?, left: Boolean, modifier: Modifier) {
    if (photo == null) return
    // On a page on its side the words lie here, beside the cards.
    val underWords = left == (LocalLayoutDirection.current == LayoutDirection.Rtl)
    Box(
        modifier
            .fillMaxWidth(SceneLayout.MELT_W)
            .fillMaxHeight(SceneLayout.MELT_H)
            .graphicsLayer {
                compositingStrategy = CompositingStrategy.Offscreen
                alpha = if (underWords && size.width > size.height) SceneLayout.MELT_UNDER_WORDS else SceneLayout.MELT
            }
            .drawWithCache {
                val across = Brush.horizontalGradient(0f to Color.Black, 0.52f to Color.Black, 1f to Color.Transparent, startX = if (left) 0f else size.width, endX = if (left) size.width else 0f)
                val down = Brush.verticalGradient(0f to Color.Black, 0.5f to Color.Black, 1f to Color.Transparent)
                onDrawWithContent {
                    drawContent()
                    drawRect(across, blendMode = BlendMode.DstIn)
                    drawRect(down, blendMode = BlendMode.DstIn)
                }
            },
    ) {
        if (LocalBlur.current && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Picture(photo, Modifier.fillMaxSize().blurredSmall())
        } else {
            val soft = remember(photo) { (photo as? MatchPhoto.Remote)?.photo?.blurhash?.let(::blurHashBitmap) }
            if (soft != null) Image(soft, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
    }
}

/**
 * Blurred at a quarter of its size and drawn four times as large: it costs a
 * sixteenth, and nothing this soft shows the difference.
 */
@RequiresApi(Build.VERSION_CODES.S)
private fun Modifier.blurredSmall(): Modifier = layout { measurable, constraints ->
    val width = constraints.maxWidth
    val height = constraints.maxHeight
    val small = measurable.measure(Constraints.fixed(ceilDiv(width), ceilDiv(height)))
    val radius = SceneLayout.blur.toPx() / SMALLER
    layout(width, height) {
        small.placeWithLayer(0, 0) {
            transformOrigin = TransformOrigin(0f, 0f)
            scaleX = SMALLER.toFloat()
            scaleY = SMALLER.toFloat()
            renderEffect = festive(radius)
        }
    }
}

/** Blurred and more vivid: skin, walls and streets become light in the photo's colours instead of grey. */
@RequiresApi(Build.VERSION_CODES.S)
private fun festive(radius: Float): RenderEffect {
    val vivid = ColorMatrix().apply { setSaturation(SceneLayout.VIVID) }
    val blurred = android.graphics.RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP)
    return android.graphics.RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(vivid), blurred).asComposeRenderEffect()
}

private fun ceilDiv(side: Int): Int = (side + SMALLER - 1) / SMALLER

/**
 * The hearts that stay in the air around the two, never where words are:
 * thrown from the heart between them ([MatchShow.light] 0) to their places
 * (1). [flip]: laid out for a page whose close is on the right, mirrored for
 * the other.
 */
@Composable
private fun Hearts(show: MatchShow, flip: Boolean) {
    val heart = remember { heartPath() }
    // A layer of its own: the drifting ground under it does not draw these again.
    Canvas(Modifier.fillMaxSize().graphicsLayer {}) {
        val out = Motion.EmphasizedDecelerate.transform(show.light.value)
        if (out <= 0f) return@Canvas
        val from = Offset(size.width / 2f, (SceneLayout.heartTop + SceneLayout.heart / 2).toPx())
        for (h in STAY) {
            val x = size.width * if (flip) 1f - h.x else h.x
            val side = h.side.dp.toPx() * out
            withTransform({
                translate(lerp(from.x, x, out), lerp(from.y, size.height * h.y, out))
                rotate(if (flip) -h.turn else h.turn, Offset.Zero)
            }) {
                // Out of focus: many of the same heart inside each other, so faint that no edge shows.
                val steps = if (h.soft) SOFT_STEPS else 1
                repeat(steps) { i ->
                    val s = side * (1f - 0.55f * i / steps)
                    withTransform({ scale(s, s, Offset.Zero) }) { drawPath(heart, h.color, alpha = h.alpha / steps) }
                }
            }
        }
    }
}

/**
 * The two portraits where they met: mine on the left turned to it, hers on
 * the right turned to hers and in front, in every language; each comes in
 * from its own side, they push each other a little, and the heart lands on
 * their seam with one ring of light and a burst. The one under the page's
 * close sits a little lower, clear of it. A missing photo is the person
 * silhouette on the page's photo placeholder, never an empty card.
 */
@Composable
internal fun MatchPortraits(mine: MatchPhoto?, hers: MatchPhoto?, show: MatchShow, modifier: Modifier = Modifier) {
    val closeOnRight = LocalLayoutDirection.current == LayoutDirection.Rtl
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Box(modifier.size(SceneLayout.width, SceneLayout.height).testTag(MATCH_PORTRAITS_TAG)) {
            Hearts(show, flip = !closeOnRight)
            Portrait(mine, side = -1f, low = !closeOnRight, show, MATCH_MINE_EMPTY_TAG)
            Portrait(hers, side = 1f, low = closeOnRight, show, MATCH_THEIRS_EMPTY_TAG)
            Box(Modifier.align(Alignment.TopCenter).offset(y = SceneLayout.heartTop).size(SceneLayout.heart), contentAlignment = Alignment.Center) {
                Ring(show)
                if (show.met) Celebration(CelebrationKind.Burst(0.5f, 0.5f), Modifier.fillMaxSize())
                HeartSeal(
                    SceneLayout.heart,
                    Modifier
                        .graphicsLayer {
                            val s = show.heart.value
                            scaleX = s
                            scaleY = s
                            alpha = (s * 4f).coerceIn(0f, 1f)
                        }
                        .outerShadow(CircleShape, SceneLayout.heartShadow),
                    ring = SceneLayout.heartRing,
                )
            }
        }
    }
}

@Composable
private fun BoxScope.Portrait(photo: MatchPhoto?, side: Float, low: Boolean, show: MatchShow, emptyTag: String) {
    val inner = AppTheme.template.radii.card
    val outer = RoundedCornerShape(inner + SceneLayout.border)
    val placeholder = AppTheme.template.colors.photoPlaceholder
    Box(
        Modifier
            .align(AbsoluteAlignment.TopLeft)
            .absoluteOffset(
                x = (SceneLayout.width - SceneLayout.cardWidth) / 2 + SceneLayout.reach * side,
                y = SceneLayout.cardTop + if (low) SceneLayout.lower else 0.dp,
            )
            .size(SceneLayout.cardWidth, SceneLayout.cardHeight)
            .graphicsLayer {
                val away = 1f - show.cards.value
                translationX = side * away * SceneLayout.away.toPx()
                translationY = away * SceneLayout.sink.toPx()
                rotationZ = side * (SceneLayout.TURN + away * SceneLayout.SPIN)
                alpha = (show.cards.value * 6f).coerceIn(0f, 1f)
            }
            .outerShadow(outer, SceneLayout.cardShadow)
            .whiteBorder(inner)
            // The photo ends under the middle of the border.
            .padding(SceneLayout.border / 2)
            .clip(RoundedCornerShape(inner + SceneLayout.border / 2)),
    ) {
        Picture(photo, Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize().background(placeholder)) { PersonSilhouette(SceneLayout.silhouette, Modifier.align(SceneLayout.silhouetteAt).testTag(emptyTag)) }
        }
    }
}

/** The card's white border, drawn over its photo ([inner]: the corners inside it): a turned photo's own edge is rough, and the border's is not. */
private fun Modifier.whiteBorder(inner: Dp): Modifier = drawWithContent {
    drawContent()
    val line = SceneLayout.border.toPx()
    drawRoundRect(Color.White, Offset(line / 2f, line / 2f), Size(size.width - line, size.height - line), CornerRadius(inner.toPx() + line / 2f), Stroke(line))
}

/** One soft ring of light that opens from under the heart, once, after a short flash. */
@Composable
private fun Ring(show: MatchShow) {
    val flash = remember { Brush.radialGradient(0f to Color.White.copy(alpha = 0.85f), 0.4f to Color.White.copy(alpha = 0.3f), 1f to Color.White.copy(alpha = 0f), center = Offset.Zero, radius = 1f) }
    val ring = remember {
        Brush.radialGradient(
            0f to Color.White.copy(alpha = 0f), 0.6f to Color.White.copy(alpha = 0f), 0.86f to Color.White.copy(alpha = 0.5f),
            0.93f to Color.White.copy(alpha = 0.85f), 0.97f to Color.White.copy(alpha = 0.4f), 1f to Color.White.copy(alpha = 0f), center = Offset.Zero, radius = 1f,
        )
    }
    Canvas(Modifier.fillMaxSize()) {
        val at = show.light.value
        if (at <= 0f || at >= 1f) return@Canvas
        val open = Motion.EmphasizedDecelerate.transform(at)
        disc(ring, lerp(size.width / 2f, SceneLayout.light.toPx(), open), alpha = (1f - at) * (1f - at))
        disc(flash, lerp(size.width, size.width * 2.1f, open), alpha = (1f - at * 2.4f).coerceAtLeast(0f))
    }
}

/** [light], a brush of radius 1 around the origin, [radius] large in the middle. */
private fun DrawScope.disc(light: Brush, radius: Float, alpha: Float) = withTransform({
    translate(center.x, center.y)
    scale(radius, radius, Offset.Zero)
}) { drawCircle(light, radius = 1f, center = Offset.Zero, alpha = alpha) }

/**
 * One photo: the server's copy over its blurhash, or the phone's own upload.
 * Where there is nothing to draw (no photo, no blurhash, a file that will not
 * decode), [empty].
 */
@Composable
private fun Picture(photo: MatchPhoto?, modifier: Modifier, empty: @Composable BoxScope.() -> Unit = {}) {
    when (photo) {
        is MatchPhoto.PhoneCopy -> LocalPreview(photo.file, modifier, SceneLayout.face, empty)
        is MatchPhoto.Remote -> PhotoImage(photo.photo, contentDescription = null, modifier = modifier, alignment = SceneLayout.face, placeholder = empty)
        null -> Box(modifier, content = empty)
    }
}

/** The portraits' area, for tests that check where it is and what lies under it. */
internal const val MATCH_PORTRAITS_TAG = "match-portraits"

/** The silhouettes that stand in for a missing photo, this account's and the other person's. */
internal const val MATCH_MINE_EMPTY_TAG = "match-mine-empty"
internal const val MATCH_THEIRS_EMPTY_TAG = "match-theirs-empty"

private const val SMALLER = 4
private const val HEART_WAITS_MS = 620L
private const val BEAT_MS = 620
private const val LIGHT_MS = 760
private const val WORDS_MS = 620
private const val WORDS_AFTER_MS = 90

/** How many hearts one out of focus is drawn of. */
private const val SOFT_STEPS = 16

/** A heart that stays: its place in shares of the portraits' box, its side in dp, and whether it is out of focus. */
private class Stay(val x: Float, val y: Float, val side: Int, val turn: Float, val alpha: Float, val soft: Boolean, val color: Color)

private val STAY = listOf(
    Stay(0.04f, 0.93f, 88, -18f, 0.55f, soft = true, OnPhoto.blush),
    Stay(0.06f, -0.03f, 58, 14f, 0.42f, soft = true, Color.White),
    Stay(0.99f, 0.98f, 50, 16f, 0.42f, soft = true, OnPhoto.blush),
    Stay(0.49f, -0.045f, 22, 12f, 0.95f, soft = false, OnPhoto.blush),
    Stay(0.37f, -0.075f, 12, -14f, 0.85f, soft = false, Color.White),
    Stay(0.73f, 0.02f, 14, 18f, 0.8f, soft = false, Color.White),
    Stay(0.985f, 0.42f, 18, 14f, 0.9f, soft = false, OnPhoto.blush),
    Stay(0.015f, 0.4f, 13, -12f, 0.8f, soft = false, Color.White),
    Stay(0.27f, 0.955f, 17, -20f, 0.95f, soft = false, OnPhoto.blush),
    Stay(0.17f, 0.985f, 10, 12f, 0.85f, soft = false, Color.White),
)

/** The scene's numbers at its full size (a phone 411 dp wide); the board scales it as a whole. */
internal object SceneLayout {
    val width = 394.dp
    val height = 348.dp
    val cardWidth = 208.dp
    val cardHeight = 286.dp
    val cardTop = 11.dp
    /** How much lower the card under the page's close is. */
    val lower = 26.dp
    /** Each card's middle from the page's. */
    val reach = 78.dp
    const val TURN = 6f
    /** How far beyond its side a card starts, how much lower, and how much more turned. */
    val away = 330.dp
    val sink = 56.dp
    const val SPIN = 20f
    val border = 6.dp
    val cardShadow = listOf(ShadowLayer(0.dp, 24.dp, 48.dp, (-12).dp, Color(0x99100420)), ShadowLayer(0.dp, 4.dp, 12.dp, 0.dp, Color(0x3D100420)))
    val heart = 64.dp
    val heartRing = 4.dp
    val heartTop = 244.dp
    val heartShadow = listOf(ShadowLayer(0.dp, 10.dp, 22.dp, (-4).dp, Color(0x80400A3C)))
    val light = 220.dp
    /** Portraits keep the face: the crop is taken from the upper part. */
    val face = BiasAlignment(0f, -0.62f)
    /** The silhouette's box (its glyph is half of it), a little above the middle, clear of the heart. */
    val silhouette: Dp = 132.dp
    val silhouetteAt = BiasAlignment(0f, -0.24f)

    /** How much of a photo's light the ground takes, and how much under words that lie beside the cards. */
    const val MELT = 0.86f
    const val MELT_UNDER_WORDS = 0.16f
    /** Each photo's part of the page: the same share both ways, so it is as wide or as tall as the page. */
    const val MELT_W = 0.7f
    const val MELT_H = 0.7f
    val blur = 48.dp
    const val VIVID = 1.55f
    const val DEEP = 0.62f
    /** How dark the ground is made, down the page: under the clock, behind the cards, under the words, at the foot. */
    val VEIL = listOf(0f to 0.4f, 0.14f to 0.12f, 0.4f to 0.14f, 0.56f to 0.32f, 0.72f to 0.26f, 1f to 0.18f)
    const val WIDE_DARKER = 1.7f
}
