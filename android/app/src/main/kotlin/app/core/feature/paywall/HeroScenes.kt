package app.core.feature.paywall

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.util.lerp
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.HeartSeal
import app.core.ui.components.LockedPerson
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.outerShadow
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** The box every scene is drawn in, before it is fitted to the room it gets (dp). */
internal object SceneLayout {
    val width = 252.dp
    val height = 158.dp

    /** How far a scene may grow over its own size on a tall page. */
    const val grow = 1.5f

    val card = 86.dp
    val cardHeight = 114.dp
    val cardCorner = 20.dp
    val cardEdge = 2.5.dp
    val fan = 64.dp
    val medal = 112.dp
}

/** What lies over the title, by the place the paywall was opened from. */
@Composable
internal fun HeroScene(entry: PaywallEntry, look: OfferLook, modifier: Modifier = Modifier) {
    val drift = rememberDrift()
    val arrival = rememberArrival()
    Fitted(SceneLayout.width, SceneLayout.height, SceneLayout.grow, modifier.clearAndSetSemantics { }) {
        when (entry) {
            PaywallEntry.SEE_LIKES -> Fan(drift, arrival) { HeartSeal(46.dp, ring = 3.dp) }
            PaywallEntry.PROFILE_VIEWS -> Fan(drift, arrival) { Seal(AppIcons.Eye) }
            PaywallEntry.SECOND_LOOK -> Fan(drift, arrival) { Seal(AppIcons.Rotate) }
            PaywallEntry.MESSAGES, PaywallEntry.READ_RECEIPTS, PaywallEntry.CHAT_PHOTOS, PaywallEntry.CHAT_VOICE, PaywallEntry.CHAT_GIFS -> Bubbles(entry, drift, arrival)
            PaywallEntry.BOOSTS -> BoltAndRings(drift, arrival)
            else -> MedalAndGlass(look.metal, entry.engraving ?: look.icon, drift, arrival)
        }
    }
}

/** What the medal carries when the page was opened for one thing; null: the chosen plan's own mark. */
private val PaywallEntry.engraving: ImageVector?
    get() = when (this) {
        PaywallEntry.REWIND -> AppIcons.Rewind
        PaywallEntry.OUT_OF_LIKES -> PaywallIcons.Endless
        PaywallEntry.OUT_OF_SUPERLIKES -> AppIcons.Star
        PaywallEntry.INCOGNITO -> PaywallIcons.Unseen
        PaywallEntry.ADVANCED_FILTERS -> AppIcons.Tune
        PaywallEntry.TRAVEL -> AppIcons.Globe
        else -> null
    }

/** One slow round of everything that floats in a scene; standing still with reduced motion and on a weak phone. */
@Composable
internal fun rememberDrift(): State<Float> =
    if (LocalBlur.current && !LocalReducedMotion.current) {
        rememberInfiniteTransition(label = "scene").animateFloat(0f, 1f, infiniteRepeatable(tween(DRIFT_MS, easing = LinearEasing)), label = "drift")
    } else {
        remember { mutableFloatStateOf(0f) }
    }

/** 0 to 1 with a short spring, once: a scene coming together. */
@Composable
private fun rememberArrival(): State<Float> {
    val reduced = LocalReducedMotion.current
    val at = remember { Animatable(if (reduced) 1f else 0f) }
    LaunchedEffect(Unit) { at.animateTo(1f, spring(dampingRatio = 0.62f, stiffness = 170f)) }
    return at.asState()
}

/** Floats [up] and down once a round from its own [phase], turning by [turn] degrees; read in the layer. */
private fun Modifier.floats(drift: State<Float>, phase: Float, up: Dp = 4.dp, turn: Float = 0f): Modifier = graphicsLayer {
    val angle = 2f * PI.toFloat() * (drift.value + phase)
    translationY = up.toPx() * sin(angle)
    if (turn != 0f) rotationZ = turn * cos(angle)
}

/** Comes out of the middle of the scene to its place as [arrival] goes to 1. */
private fun Modifier.arrives(arrival: State<Float>, fromX: Dp, fromY: Dp): Modifier = graphicsLayer {
    val at = arrival.value
    translationX = -fromX.toPx() * (1f - at)
    translationY = -fromY.toPx() * (1f - at)
    alpha = (at * 1.6f).coerceIn(0f, 1f)
    val scale = lerp(0.6f, 1f, at)
    scaleX = scale
    scaleY = scale
}

/** A child of a scene with its middle at [x], [y] from the scene's (left and right as drawn, in any language), arriving from the scene's middle. */
@Composable
private fun BoxScope.Placed(x: Dp, y: Dp, arrival: State<Float>, drift: State<Float>, phase: Float, up: Dp = 4.dp, turn: Float = 0f, content: @Composable BoxScope.() -> Unit) {
    Box(Modifier.align(Alignment.Center).absoluteOffset(x, y).arrives(arrival, x, y).floats(drift, phase, up, turn), contentAlignment = Alignment.Center, content = content)
}

/** Three people fanned out behind a lock, with what they did ([seal]) at the corner of the first. */
@Composable
private fun BoxScope.Fan(drift: State<Float>, arrival: State<Float>, seal: @Composable () -> Unit) {
    Heart(-108.dp, -42.dp, 20.dp, 0.5f, drift, arrival, 0.1f)
    Heart(108.dp, -54.dp, 15.dp, 0.42f, drift, arrival, 0.45f)
    Heart(112.dp, 46.dp, 22.dp, 0.36f, drift, arrival, 0.75f)
    FanCard(PEACH, 3, -1f, drift, arrival)
    FanCard(LILAC, 2, 1f, drift, arrival)
    Box(
        Modifier
            .align(Alignment.Center)
            .absoluteOffset(y = (-3).dp)
            .graphicsLayer {
                val scale = lerp(0.7f, 1.06f, arrival.value)
                scaleX = scale
                scaleY = scale
                alpha = (arrival.value * 2f).coerceIn(0f, 1f)
            }
            .floats(drift, 0.3f, 3.dp),
    ) {
        PersonCard(ROSE, 0, lock = 42.dp, shine = true)
        Box(Modifier.align(Alignment.BottomEnd).offset(16.dp, 14.dp)) { seal() }
    }
}

/** One of the two cards behind: [side] −1 opens to the left, 1 to the right. */
@Composable
private fun BoxScope.FanCard(tone: Color, seed: Int, side: Float, drift: State<Float>, arrival: State<Float>) {
    Box(
        Modifier
            .align(Alignment.Center)
            .graphicsLayer {
                val at = arrival.value
                translationX = side * SceneLayout.fan.toPx() * at
                translationY = 9.dp.toPx() * at + 3.dp.toPx() * sin(2f * PI.toFloat() * (drift.value + if (side < 0) 0f else 0.55f))
                rotationZ = side * FAN_DEGREES * at
                alpha = (at * 1.8f).coerceIn(0f, 1f)
            },
    ) { PersonCard(tone, seed) }
}

/** A locked person on a card with a white edge, like a photo print. */
@Composable
private fun PersonCard(tone: Color, seed: Int, lock: Dp = 0.dp, shine: Boolean = false) {
    val shape = RoundedCornerShape(SceneLayout.cardCorner)
    Box(
        Modifier
            .size(SceneLayout.card, SceneLayout.cardHeight)
            .outerShadow(shape, CARD_SHADOW)
            .background(Color.White, shape)
            .padding(SceneLayout.cardEdge),
    ) {
        LockedPerson(tone, seed, Modifier.fillMaxSize().clip(RoundedCornerShape(SceneLayout.cardCorner - SceneLayout.cardEdge)), lock = lock, shine = shine)
    }
}

/** A person in a white ring. */
@Composable
private fun PersonFace(tone: Color, seed: Int, size: Dp) {
    Box(Modifier.size(size).outerShadow(CircleShape, FACE_SHADOW).background(Color.White, CircleShape).padding(2.dp)) {
        LockedPerson(tone, seed, Modifier.fillMaxSize().clip(CircleShape), lock = 0.dp)
    }
}

/** What was done, on a white seal in the accent. */
@Composable
private fun Seal(icon: ImageVector) {
    val t = AppTheme.template
    Box(Modifier.size(46.dp).outerShadow(CircleShape, FACE_SHADOW).background(Color.White, CircleShape).padding(3.dp).background(t.paints.moneyFill, CircleShape), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = t.colors.onPrimary, modifier = Modifier.size(22.dp))
    }
}

/** A talk going on: their words in glass, and on white the one thing the page was opened for. */
@Composable
private fun BoxScope.Bubbles(entry: PaywallEntry, drift: State<Float>, arrival: State<Float>) {
    Heart(-104.dp, 52.dp, 18.dp, 0.4f, drift, arrival, 0.6f)
    Heart(106.dp, -56.dp, 16.dp, 0.5f, drift, arrival, 0.2f)
    Placed((-34).dp, (-48).dp, arrival, drift, 0f, 3.dp) {
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PersonFace(ROSE, 0, 40.dp)
            GlassBox(BUBBLE_IN, GLASS, Modifier.size(128.dp, 46.dp), contentAlignment = Alignment.CenterStart) { Lines(0.86f, 92.dp, 58.dp) }
        }
    }
    Placed(46.dp, 9.dp, arrival, drift, 0.4f, 3.dp) {
        Box(Modifier.outerShadow(BUBBLE_OUT, CARD_SHADOW).background(Color.White, BUBBLE_OUT)) { SentThing(entry) }
    }
    Placed((-46).dp, 58.dp, arrival, drift, 0.75f, 3.dp) {
        GlassBox(CircleShape, GLASS, Modifier.size(58.dp, 32.dp)) { Typing(drift) }
    }
}

/** Words nobody has to read: two bars. */
@Composable
private fun Lines(alpha: Float, first: Dp, second: Dp, color: Color = Color.White) {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.size(first, 6.dp).background(color.copy(alpha = alpha), CircleShape))
        Box(Modifier.size(second, 6.dp).background(color.copy(alpha = alpha * 0.7f), CircleShape))
    }
}

/** Three dots that take turns: the other one is writing. */
@Composable
private fun Typing(drift: State<Float>) {
    Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        repeat(3) { i ->
            Box(
                Modifier
                    .graphicsLayer { translationY = -2.dp.toPx() * sin(2f * PI.toFloat() * (drift.value * TYPING_ROUNDS - i * 0.16f)).coerceAtLeast(0f) }
                    .size(6.dp)
                    .background(Color.White.copy(alpha = 0.9f), CircleShape),
            )
        }
    }
}

/** What the white bubble carries: words before a match, a message seen, a photo, a voice, a GIF. */
@Composable
private fun SentThing(entry: PaywallEntry) {
    val t = AppTheme.template
    val ink = INK
    when (entry) {
        PaywallEntry.CHAT_PHOTOS -> Box(
            Modifier.padding(4.dp).size(116.dp, 66.dp).clip(RoundedCornerShape(16.dp)).background(Brush.linearGradient(listOf(Color(0xFFFFC38F), Color(0xFFF2578F), Color(0xFF7A3FE0)))),
            contentAlignment = Alignment.Center,
        ) { Icon(AppIcons.Image, contentDescription = null, tint = Color.White, modifier = Modifier.size(32.dp)) }
        PaywallEntry.CHAT_VOICE -> Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            Box(Modifier.size(32.dp).background(t.paints.moneyFill, CircleShape), contentAlignment = Alignment.Center) { Icon(AppIcons.Play, contentDescription = null, tint = t.colors.onPrimary, modifier = Modifier.size(16.dp)) }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.5.dp)) {
                WAVE.forEachIndexed { i, share -> Box(Modifier.size(3.dp, 26.dp * share).background(ink.copy(alpha = if (i < WAVE.size / 2) 1f else 0.35f), CircleShape)) }
            }
        }
        PaywallEntry.CHAT_GIFS -> Text("GIF", style = t.type.h2.copy(fontWeight = FontWeight.Black, letterSpacing = 1.sp, brush = Brush.linearGradient(listOf(Color(0xFF5B2FD9), Color(0xFFD12E8C)))), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 26.dp, vertical = 10.dp))
        else -> Row(Modifier.padding(vertical = 13.dp), verticalAlignment = Alignment.Bottom) {
            Lines(0.9f, 84.dp, 52.dp, ink)
            Icon(
                if (entry == PaywallEntry.READ_RECEIPTS) AppIcons.CheckDouble else AppIcons.Heart,
                contentDescription = null,
                tint = if (entry == PaywallEntry.READ_RECEIPTS) Color(0xFF1C74D8) else ROSE_STRONG,
                modifier = Modifier.padding(end = 12.dp).size(if (entry == PaywallEntry.READ_RECEIPTS) 22.dp else 18.dp),
            )
        }
    }
}

/** A bolt whose light goes out in rings to the people around it. */
@Composable
private fun BoxScope.BoltAndRings(drift: State<Float>, arrival: State<Float>) {
    Rings(drift, Modifier.align(Alignment.Center).size(SceneLayout.width, SceneLayout.height))
    Placed((-98).dp, (-34).dp, arrival, drift, 0f) { PersonFace(ROSE, 0, 46.dp) }
    Placed(100.dp, (-20).dp, arrival, drift, 0.35f) { PersonFace(LILAC, 2, 52.dp) }
    Placed((-82).dp, 48.dp, arrival, drift, 0.6f) { PersonFace(PEACH, 3, 40.dp) }
    Placed(78.dp, 56.dp, arrival, drift, 0.85f) { PersonFace(TEAL, 4, 34.dp) }
    Placed(0.dp, 0.dp, arrival, drift, 0.2f, 3.dp) { Medal(OfferLook.Boost.metal, OfferLook.Boost.icon, 92.dp) }
}

/** Rings going out one after another from the middle, each fainter as it grows; below, they are gone before the words begin. */
@Composable
internal fun Rings(drift: State<Float>, modifier: Modifier = Modifier, count: Int = 3, from: Dp = 46.dp, to: Dp = 128.dp, rounds: Int = 2) {
    Box(
        modifier.drawWithCache {
            val middle = size.height / 2
            val light = Brush.verticalGradient(listOf(Color.White, Color.White.copy(alpha = 0f)), startY = middle + from.toPx() / 2, endY = middle + to.toPx() * RINGS_END)
            val line = Stroke(1.5.dp.toPx())
            onDrawBehind {
                repeat(count) { i ->
                    val at = (drift.value * rounds + (i + 0.4f) / count).mod(1f)
                    val radius = lerp(from.toPx(), to.toPx(), at)
                    drawCircle(light, radius, alpha = 0.14f * (1f - at))
                    drawCircle(light, radius, alpha = 0.55f * (1f - at), style = line)
                }
            }
        },
    )
}

/** The medal of the chosen plan, or of what is asked for, with small glass coins around it. */
@Composable
private fun BoxScope.MedalAndGlass(metal: Metal, icon: ImageVector, drift: State<Float>, arrival: State<Float>) {
    Sparks(drift, Modifier.matchParentSize())
    Placed((-100).dp, (-24).dp, arrival, drift, 0f, 5.dp) { Coin(AppIcons.Heart, 46.dp) }
    Placed(98.dp, (-40).dp, arrival, drift, 0.4f, 5.dp) { Coin(AppIcons.Star, 40.dp) }
    Placed((-80).dp, 50.dp, arrival, drift, 0.7f, 5.dp) { Coin(AppIcons.Bolt, 34.dp) }
    Placed(90.dp, 40.dp, arrival, drift, 0.15f, 5.dp) { Coin(AppIcons.MessageSolid, 44.dp) }
    Placed(0.dp, 0.dp, arrival, drift, 0.3f, 3.dp, turn = 2f) { TurningMedal(metal, icon, SceneLayout.medal) }
}

@Composable
private fun Coin(icon: ImageVector, size: Dp) {
    GlassBox(CircleShape, GLASS, Modifier.size(size)) { Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(size * 0.46f)) }
}

/** Small four-pointed lights that come and go around the medal. */
@Composable
private fun Sparks(drift: State<Float>, modifier: Modifier) {
    val still = LocalReducedMotion.current || !LocalBlur.current
    val points = remember { fourPoints() }
    Canvas(modifier) {
        SPARKS.forEach { spark ->
            val light = if (still) 0.7f else 0.5f + 0.5f * sin(2f * PI.toFloat() * (drift.value * 2 + spark.phase))
            val reach = spark.size.toPx() * (0.7f + 0.3f * light)
            withTransform({
                translate(size.width * spark.x, size.height * spark.y)
                scale(reach, reach, Offset.Zero)
            }) { drawPath(points, Color.White.copy(alpha = 0.25f + 0.65f * light)) }
        }
    }
}

/** A light with four points, one long, around the origin. */
private fun fourPoints(): Path = Path().apply {
    val waist = 0.16f
    moveTo(0f, -1f)
    quadraticTo(waist, -waist, 1f, 0f)
    quadraticTo(waist, waist, 0f, 1f)
    quadraticTo(-waist, waist, -1f, 0f)
    quadraticTo(-waist, -waist, 0f, -1f)
    close()
}

private class Spark(val x: Float, val y: Float, val size: Dp, val phase: Float)

private val SPARKS = listOf(
    Spark(0.3f, 0.1f, 7.dp, 0f),
    Spark(0.73f, 0.84f, 6.dp, 0.4f),
    Spark(0.93f, 0.5f, 4.dp, 0.7f),
    Spark(0.05f, 0.62f, 5.dp, 0.25f),
    Spark(0.66f, 0.05f, 4.dp, 0.55f),
)

/** A drifting heart, [alpha] light. */
@Composable
private fun BoxScope.Heart(x: Dp, y: Dp, size: Dp, alpha: Float, drift: State<Float>, arrival: State<Float>, phase: Float) {
    Placed(x, y, arrival, drift, phase, 6.dp, turn = 10f) { Icon(AppIcons.Heart, contentDescription = null, tint = Color.White.copy(alpha = alpha), modifier = Modifier.size(size)) }
}

/** [content], laid out in [width] by [height] and drawn as large as the room allows, at most [grow] times its size. */
@Composable
internal fun Fitted(width: Dp, height: Dp, grow: Float, modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    Layout(content = { Box(content = content) }, modifier = modifier) { boxes, constraints ->
        val w = width.roundToPx()
        val h = height.roundToPx()
        val scale = minOf(constraints.maxWidth / w.toFloat(), constraints.maxHeight / h.toFloat(), grow)
        val box = boxes.first().measure(Constraints.fixed(w, h))
        val outW = (w * scale).toInt()
        val outH = (h * scale).toInt()
        layout(outW, outH) {
            box.placeWithLayer((outW - w) / 2, (outH - h) / 2) {
                scaleX = scale
                scaleY = scale
            }
        }
    }
}

private val GLASS = GlassStyle(fill = Color.White.copy(alpha = 0.22f), fallback = Color.White.copy(alpha = 0.22f), blur = 0.dp, stroke = Color.White.copy(alpha = 0.5f))
private val BUBBLE_IN = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomEnd = 20.dp, bottomStart = 6.dp)
private val BUBBLE_OUT = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomEnd = 6.dp, bottomStart = 20.dp)
private val CARD_SHADOW = listOf(ShadowLayer(0.dp, 10.dp, 24.dp, (-4).dp, Color(0xFF1B0638).copy(alpha = 0.42f)))
private val FACE_SHADOW = listOf(ShadowLayer(0.dp, 4.dp, 12.dp, (-2).dp, Color(0xFF1B0638).copy(alpha = 0.36f)))
private val WAVE = listOf(0.35f, 0.6f, 0.9f, 0.5f, 1f, 0.7f, 0.4f, 0.8f, 0.55f, 0.9f, 0.45f, 0.3f, 0.6f, 0.35f)

/** Colours of people who are not there. */
private val ROSE = Color(0xFFE58AB0)
private val LILAC = Color(0xFF9A7DE3)
private val PEACH = Color(0xFFF0A07E)
private val TEAL = Color(0xFF6FAEC4)
private val ROSE_STRONG = Color(0xFFE23B7B)
private val INK = Color(0xFF5B3FA8)
private const val FAN_DEGREES = 13f
private const val DRIFT_MS = 9_000
private const val TYPING_ROUNDS = 6

/** How far down from the middle the rings can be seen, as a share of the widest one. */
private const val RINGS_END = 0.72f
