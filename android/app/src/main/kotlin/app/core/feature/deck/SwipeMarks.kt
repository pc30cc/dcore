package app.core.feature.deck

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.HeartSeal
import app.core.ui.components.LiquidStyle
import app.core.ui.components.liquidGlass
import app.core.ui.icons.AppIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import kotlin.random.Random

/**
 * What letting go of the card would do, on the card itself: a disc of glass
 * grows on the side the card is going away from, with the heart for a like
 * (the left of the screen, while the card goes right), a white cross for a
 * pass (the right) or a gold star for a super like (over the name, while it
 * goes up), and the photo takes a breath of its colour from there. At the
 * moment letting go would act, the disc jumps to its full size. The sides are
 * the screen's in every language; the corners, never the face. However far up
 * the card is pulled, a disc waits under the header instead of going behind it.
 *
 * [top] is the room the deck's header takes, [bottom] what the name block
 * and the actions take. [glass] is the card's photo in its shade.
 */
@Composable
internal fun BoxScope.SwipeMarks(state: SwipeCardState, glass: GlassBackdrop?, top: Dp, bottom: Dp) {
    val up by remember(state) { derivedStateOf { state.goesUp } }
    val upward by animateFloatAsState(if (up) 1f else 0f, tween(Motion.REDUCED_MS), label = "upward")
    fun sideways(toLike: Boolean): Float = rising(if (toLike) state.progress else -state.progress) * (1f - upward)
    fun rises(): Float = rising(state.upProgress) * upward

    Box(
        Modifier.fillMaxSize().drawWithCache {
            val reach = size.width * MarkLayout.WASH_REACH
            fun wash(color: Color, at: Offset) = Brush.radialGradient(0f to color, 1f to color.copy(alpha = 0f), center = at, radius = reach)
            val like = wash(MarkLayout.rose, Offset(0f, size.height * MarkLayout.WASH_AT))
            val pass = wash(MarkLayout.night, Offset(size.width, size.height * MarkLayout.WASH_AT))
            val star = wash(MarkLayout.gold, Offset(size.width / 2f, size.height))
            onDrawBehind {
                sideways(true).let { if (it > 0f) drawRect(like, alpha = it * MarkLayout.WASH) }
                sideways(false).let { if (it > 0f) drawRect(pass, alpha = it * MarkLayout.WASH_NIGHT) }
                rises().let { if (it > 0f) drawRect(star, alpha = it * MarkLayout.WASH_GOLD, blendMode = BlendMode.Screen) }
            }
        },
    )
    val edge = Modifier.padding(start = MarkLayout.edge, end = MarkLayout.edge, top = top).underHeader(state, top) { top.toPx() }
    val overName = Modifier.padding(bottom = bottom).underHeader(state, top) { state.size.height - bottom.toPx() - MarkLayout.disc.toPx() }
    Mark({ sideways(true) }, state.armed == SwipeDecision.Like, -MarkLayout.TILT, glass, MarkLayout.clear, Modifier.align(AbsoluteAlignment.TopLeft).then(edge)) {
        HeartSeal(MarkLayout.seal)
    }
    Mark({ sideways(false) }, state.armed == SwipeDecision.Pass, MarkLayout.TILT, glass, MarkLayout.smoked, Modifier.align(AbsoluteAlignment.TopRight).then(edge)) {
        Icon(AppIcons.CloseBold, contentDescription = null, tint = Color.White, modifier = Modifier.size(MarkLayout.cross))
    }
    Mark({ rises() }, state.armed == SwipeDecision.Superlike, 0f, glass, MarkLayout.smoked, Modifier.align(Alignment.BottomCenter).then(overName)) {
        Icon(AppIcons.Star, contentDescription = null, tint = MarkLayout.gold, modifier = Modifier.size(MarkLayout.star))
    }
}

/** Slides what stands [at] this height of the card down by as much as the hand has pulled it past [top]. */
private fun Modifier.underHeader(state: SwipeCardState, top: Dp, at: Density.() -> Float): Modifier = graphicsLayer {
    translationY = (top.toPx() - at() - state.pulled).coerceAtLeast(0f)
}

/** How much of a mark shows at [progress] of the way to acting: nothing at the first touch, all of it well before. */
private fun rising(progress: Float): Float = ((progress - MarkLayout.FROM) / MarkLayout.RUN).coerceIn(0f, 1f)

/** One disc of glass, [tilt]ed as a stamp set by hand, growing with [much] and jumping to its full size once [armed]. */
@Composable
private fun Mark(much: () -> Float, armed: Boolean, tilt: Float, glass: GlassBackdrop?, style: LiquidStyle, modifier: Modifier, content: @Composable BoxScope.() -> Unit) {
    val reduced = LocalReducedMotion.current
    val full by animateFloatAsState(if (armed) 1f else 0f, if (reduced) tween(0) else Motion.likeRelease(), label = "armed")
    Box(
        modifier
            .size(MarkLayout.disc)
            .graphicsLayer {
                val k = much()
                alpha = k
                val grown = if (reduced) 1f else lerp(MarkLayout.SMALL, MarkLayout.HELD, k) + (1f - MarkLayout.HELD) * full
                scaleX = grown
                scaleY = grown
                rotationZ = tilt
            }
            .liquidGlass(CircleShape, style, glass),
        contentAlignment = Alignment.Center,
        content = content,
    )
}

/**
 * The trail a super like leaves: gold sparks along the way its star went,
 * from over the name up and out, each falling a little as it goes out. It
 * plays once each time [count] grows.
 */
@Composable
internal fun StarTrail(count: Int, bottom: Dp, modifier: Modifier = Modifier) {
    if (LocalReducedMotion.current) return
    val clock = remember { Animatable(1f) }
    val before = remember { intArrayOf(count) }
    LaunchedEffect(count) {
        if (count == before[0]) return@LaunchedEffect
        before[0] = count
        clock.snapTo(0f)
        clock.animateTo(1f, tween(MarkLayout.TRAIL_MS, easing = LinearEasing))
    }
    val sparks = remember { Random(MarkLayout.SEED).let { r -> List(MarkLayout.SPARKS) { Spark(it / MarkLayout.SPARKS.toFloat(), r.nextFloat() * 2f - 1f, r.nextFloat(), r.nextFloat()) } } }
    val star = remember { sparkPath() }
    Canvas(modifier) {
        val at = clock.value
        if (at < 1f) sparks.forEach { spark(it, at, size.height - bottom.toPx() - MarkLayout.disc.toPx() / 2f, star) }
    }
}

/** [side] is -1 to 1 off the star's way, [at] when along it the star passed here. */
private class Spark(val at: Float, val side: Float, val big: Float, val hue: Float)

private fun DrawScope.spark(spark: Spark, clock: Float, from: Float, star: Path) {
    // The star is off the top by a third of the time; what it left behind glows on and goes out.
    val lit = (clock - spark.at * MarkLayout.STAR_GONE) / MarkLayout.GLOW
    if (lit <= 0f || lit >= 1f) return
    val x = size.width / 2f + spark.side * (MarkLayout.wide.toPx() * (0.35f + 0.65f * lit))
    val y = lerp(from, -size.height * 0.05f, spark.at) + MarkLayout.fall.toPx() * lit * lit
    val side = lerp(MarkLayout.smallest.toPx(), MarkLayout.largest.toPx(), spark.big) * (1f - lit * 0.6f)
    val color = if (spark.hue < 0.62f) MarkLayout.gold else Color.White
    translate(x, y) { rotate(spark.side * 40f, Offset.Zero) { scale(side, side, Offset.Zero) { drawPath(star, color, alpha = 1f - lit * lit) } } }
}

/** A four-pointed spark in a box of side 1 around the origin. */
private fun sparkPath(): Path = Path().apply {
    moveTo(0f, -0.5f)
    quadraticTo(0.07f, -0.07f, 0.5f, 0f)
    quadraticTo(0.07f, 0.07f, 0f, 0.5f)
    quadraticTo(-0.07f, 0.07f, -0.5f, 0f)
    quadraticTo(-0.07f, -0.07f, 0f, -0.5f)
    close()
}

private object MarkLayout {
    val disc = 96.dp
    val seal = 72.dp
    val cross = 44.dp
    val star = 48.dp
    val edge = 22.dp
    const val TILT = 14f

    /** The share of the way to acting at which a mark starts to show, and over which it comes. */
    const val FROM = 0.15f
    const val RUN = 0.6f
    const val SMALL = 0.55f
    const val HELD = 0.9f

    /** The colour from the edge: how far it reaches (card widths), from what height, and how strong it is at most. */
    const val WASH_REACH = 1.05f
    const val WASH_AT = 0.22f
    const val WASH = 0.42f
    const val WASH_NIGHT = 0.5f
    const val WASH_GOLD = 0.34f
    val rose = Color(0xFFE0389A)
    val night = Color(0xFF120E1C)
    val gold = Color(0xFFFFD166)

    /** The heart carries its own ground; the cross and the star need a darker glass to be seen on a bright photo. */
    val clear = glass(SolidColor(Color.White.copy(alpha = 0.16f)))
    val smoked = glass(SolidColor(Color(0xFF100E16).copy(alpha = 0.42f)))

    private fun glass(fill: Brush) = LiquidStyle(
        fill = fill,
        solid = SolidColor(Color(0x7A100E16)),
        blur = 6.dp,
        bend = 16.dp,
        strength = 30.dp,
        rim = Color.White.copy(alpha = 0.78f),
        shadow = listOf(ShadowLayer(0.dp, 8.dp, 24.dp, 0.dp, Color.Black.copy(alpha = 0.26f))),
    )

    const val TRAIL_MS = 600
    const val SPARKS = 24
    const val SEED = 11
    const val STAR_GONE = 0.4f
    const val GLOW = 0.58f
    val wide = 54.dp
    val fall = 46.dp
    val smallest = 5.dp
    val largest = 17.dp
}
