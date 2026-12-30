package app.core.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.coerceAtLeast
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DeckActionTokens
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/** What can be done with the person on the card. */
enum class DeckAction { Pass, SuperLike, Like, Message }

/** What stands between the pass and the like, from left to right, and whether it is a little [larger] than those two. */
@Immutable
data class DeckMiddle(val actions: List<DeckAction> = listOf(DeckAction.Message), val larger: Boolean = true)

/**
 * The deck's action row: pass, the [middle], like, from left to right in
 * every language (pass on the left, like on the right, as the drags go), so
 * only this row is laid out left to right inside a Persian screen. In the
 * middle stands what the panel wants there: writing to the person, the super
 * like, both or nothing; one without its callback ([onMessage],
 * [onSuperlike]) is not offered here. The row keeps the height of its
 * largest button, so nothing above it moves with the choice.
 *
 * [enabled] off (no card yet) dims the row. [progress] is the top card's
 * drag, -1 (pass) to 1 (like), and [rising] the one towards a super like (0
 * to 1): the button of that drag grows and fills with its colour while the
 * others step back. [liked] and [starred] count what a drag did, which its
 * button answers as if it had been pressed.
 */
@Composable
fun DeckActions(
    onPass: () -> Unit,
    onMessage: (() -> Unit)?,
    onLike: () -> Unit,
    modifier: Modifier = Modifier,
    onSuperlike: (() -> Unit)? = null,
    middle: DeckMiddle = DeckMiddle(),
    backdrop: GlassBackdrop? = null,
    enabled: Boolean = true,
    progress: () -> Float = { 0f },
    rising: () -> Float = { 0f },
    /** The row rests on a photo ([DeckActionButton]'s `clear`). */
    clear: Boolean = false,
    liked: Int = 0,
    starred: Int = 0,
    /** What TalkBack says of the like and of the super like where their own names are not enough («لایکش کن», how many are left). */
    likeSpoken: String? = null,
    superlikeSpoken: String? = null,
) {
    val strength by animateFloatAsState(if (enabled) 1f else DISABLED_ALPHA, tween(Motion.MEDIUM_MS), label = "enabled")
    val between = middle.actions.filter { if (it == DeckAction.Message) onMessage != null else onSuperlike != null }
    val window = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() }
    val (outer, inner) = remember(between.size, middle.larger, window) { deckSides(between.size, middle.larger, window - Space.gutter * 2) }
    // A drag up lights the star only where there is one.
    val up = { if (DeckAction.SuperLike in between) rising() else 0f }
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Row(
            modifier = modifier.fillMaxWidth().heightIn(min = DeckActionTokens.message).padding(horizontal = Space.gutter).graphicsLayer { alpha = strength },
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            DeckActionButton(DeckAction.Pass, onPass, side = outer, backdrop = backdrop, clear = clear, enabled = enabled, highlight = { if (up() > 0f) -up() else -progress() })
            between.forEach { action ->
                if (action == DeckAction.Message) {
                    DeckActionButton(action, onMessage ?: {}, side = inner, backdrop = backdrop, clear = clear, enabled = enabled, highlight = { -maxOf(up(), abs(progress())) })
                } else {
                    DeckActionButton(
                        action, onSuperlike ?: {}, side = inner, backdrop = backdrop, clear = clear, enabled = enabled,
                        highlight = { if (up() > 0f) up() else -abs(progress()) }, times = starred, description = superlikeSpoken,
                    )
                }
            }
            DeckActionButton(
                DeckAction.Like, onLike, side = outer, backdrop = backdrop, clear = clear, enabled = enabled,
                highlight = { if (up() > 0f) -up() else progress() }, times = liked, description = likeSpoken,
            )
        }
    }
}

/**
 * How large the pass and the like are, and what stands between them ([middle]
 * buttons, [larger] than those two or not), in a row [room] wide. Four of
 * them are a little smaller each; on a narrow screen all give way together
 * until they stand [LEAST_GAP] apart, never under a finger's size.
 */
internal fun deckSides(middle: Int, larger: Boolean, room: Dp): Pair<Dp, Dp> {
    val outer = DeckActionTokens.like
    val inner = if (larger) DeckActionTokens.message else outer
    val whole = outer * 2 + inner * middle
    val most = if (middle > 1) FOUR_BUTTONS else 1f
    val fits = ((room - LEAST_GAP * (middle + 3)) / whole).coerceAtMost(most)
    return (outer * fits).coerceAtLeast(Space.minTouch) to (inner * fits).coerceAtLeast(Space.minTouch)
}

/** Each of four buttons against its size in a row of three. */
private const val FOUR_BUTTONS = 0.88f
private val LEAST_GAP = 10.dp
private const val DISABLED_ALPHA = 0.45f

/**
 * One deck action at its size: a round lens of liquid glass
 * ([liquidGlass]) over the photo ([clear]). Pass is smoked, the message in
 * the brand's violet, like in the heart's own gradient (`--like-fill`); all
 * three let the photo glow through and keep white icons. Off the photo
 * they turn solid: pass and super like on `--act-fill` with their own
 * icons, the message and like in their full colour.
 *
 * It answers the finger: it squashes under it and springs back, a ring of
 * light runs out of it, and each in its own way: small hearts fly out of the
 * like, the cross makes a quarter turn, the dots of the bubble tick once.
 * [times] counts what makes it answer besides a press (a drag that did the
 * same). [highlight] is -1 to 1: above 0 a drag is choosing it (it grows and
 * fills), below 0 another one (it steps back).
 */
@Composable
fun DeckActionButton(
    action: DeckAction,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    backdrop: GlassBackdrop? = null,
    enabled: Boolean = true,
    highlight: () -> Float = { 0f },
    description: String? = null,
    /** It rests on a photo: clear glass with white icons, whatever the template. */
    clear: Boolean = false,
    times: Int = 0,
    /** Its width and height, where the row it stands in says another than its own. */
    side: Dp = action.side,
) {
    val t = AppTheme.template
    val c = t.colors
    val haptics = rememberHaptics()
    val reduced = LocalReducedMotion.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val squash by animateFloatAsState(
        targetValue = if (pressed && enabled && !reduced) ActionLayout.SQUASH else 1f,
        animationSpec = if (pressed) tween(Motion.INSTANT_MS, easing = Motion.Standard) else Motion.likeRelease(),
        label = "squash",
    )
    var presses by remember { mutableIntStateOf(0) }
    val answer = rememberAnswer(presses + times)
    val label = when (action) {
        DeckAction.Pass -> R.string.ui_pass
        DeckAction.SuperLike -> R.string.ui_super_like
        DeckAction.Like -> R.string.ui_like
        DeckAction.Message -> R.string.request_write_to
    }
    val spoken = description ?: brandString(label)
    val solid by animateFloatAsState(if (clear) 0f else 1f, label = "glass")
    val lit = when (action) {
        DeckAction.Like -> t.paints.likeFill
        DeckAction.Message -> SolidColor(c.iconGrad1)
        else -> null
    }
    val smoked = if (action == DeckAction.SuperLike) ActionLayout.smokedForGold else ActionLayout.smoked
    val glass = if (lit != null) {
        LiquidStyle(
            fill = lit,
            fillAlpha = lerp(ActionLayout.LIT, 1f, solid),
            solid = lit,
            blur = DeckGlass.blur,
            bend = DeckGlass.bend,
            strength = DeckGlass.strength,
            rim = Color.White.copy(alpha = lerp(0.72f, 0.3f, solid)),
            shadow = DeckGlass.shadow,
        )
    } else {
        LiquidStyle(
            fill = lerp(smoked, if (c.actFill.alpha < 1f) c.surface3 else c.actFill, solid),
            solid = lerp(smoked, if (c.actFill.alpha < 1f) c.surface3 else c.actFill, solid),
            blur = DeckGlass.blur,
            bend = DeckGlass.bend,
            strength = DeckGlass.strength,
            rim = lerp(Color.White.copy(alpha = 0.72f), c.actLine, solid),
            shadow = if (solid < 1f) DeckGlass.shadow else t.shadows.actShadow,
        )
    }
    val tint = when {
        lit != null -> Color.White
        action == DeckAction.SuperLike -> lerp(GOLD, c.superIcon, solid)
        else -> lerp(c.onPhoto, c.actIcon, solid)
    }
    val glow = when (action) {
        DeckAction.Like -> ActionLayout.rose
        DeckAction.Message -> ActionLayout.lilac
        DeckAction.SuperLike -> GOLD
        DeckAction.Pass -> if (clear) Color.White else c.text3
    }
    // Chosen by a drag it fills with this: its own colour whole, or for the pass white.
    val full = lit ?: SolidColor(if (action == DeckAction.Pass) Color.White else GOLD)
    val hearts = remember { heartPath() }
    Box(
        modifier = modifier
            .size(side)
            .drawBehind {
                val at = answer.value
                if (at < 1f) {
                    ring(at, glow)
                    if (action == DeckAction.Like) hearts(at, hearts)
                }
            }
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button) {
                // A like is felt when it is done (the card is thrown, the server has it), the others under the finger.
                if (action == DeckAction.Pass || action == DeckAction.Message) haptics(Touch.Tap)
                presses++
                onClick()
            }
            // One node, its word and its role (the click's, on this same node): the glow and face under the like
            // and super like are drawing only, and as semantic children they made Compose split the word and the
            // role off onto children, leaving the clickable node without either for an accessibility service.
            .clearAndSetSemantics { contentDescription = spoken },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(side).graphicsLayer {
                val chosen = highlight().coerceIn(-1f, 1f)
                val size = if (chosen >= 0f) lerp(1f, ActionLayout.GROWN, chosen) else lerp(1f, ActionLayout.BACK, -chosen)
                scaleX = squash * size
                scaleY = squash * size
                if (chosen < 0f) alpha = lerp(1f, ActionLayout.BACK_ALPHA, -chosen)
            },
            contentAlignment = Alignment.Center,
        ) {
            Box(Modifier.size(side).liquidGlass(CircleShape, glass, backdrop.takeIf { solid < 1f }))
            Box(
                Modifier.size(side).drawBehind {
                    val chosen = highlight().coerceIn(0f, 1f)
                    if (chosen > 0f) drawCircle(full, alpha = chosen)
                },
            )
            Glyph(action, side * ActionLayout.ICON, tint, dots = if (lit != null) c.iconGrad1 else tint, answer, highlight)
        }
    }
}

/** An action's own size: in the middle of the row, or the super like alone on a photo. */
private val DeckAction.side: Dp
    get() = when (this) {
        DeckAction.Pass -> DeckActionTokens.pass
        DeckAction.SuperLike -> DeckActionTokens.superLike
        DeckAction.Like -> DeckActionTokens.like
        DeckAction.Message -> DeckActionTokens.message
    }

/** 0 at the touch, 1 once it was answered: it runs once each time [times] grows. */
@Composable
private fun rememberAnswer(times: Int): Animatable<Float, AnimationVector1D> {
    val clock = remember { Animatable(1f) }
    val reduced = LocalReducedMotion.current
    val before = remember { intArrayOf(times) }
    LaunchedEffect(times) {
        val more = times > before[0]
        before[0] = times
        if (!more || reduced) return@LaunchedEffect
        clock.snapTo(0f)
        clock.animateTo(1f, tween(ActionLayout.ANSWER_MS, easing = LinearEasing))
    }
    return clock
}

/** The action's icon and what it does once it was pressed. */
@Composable
private fun BoxScope.Glyph(action: DeckAction, side: Dp, tint: Color, dots: Color, answer: Animatable<Float, AnimationVector1D>, highlight: () -> Float) {
    when (action) {
        DeckAction.Pass -> {
            // Over the white the drag fills it with the cross is ink.
            val turned = Modifier.size(side).graphicsLayer { rotationZ = QUARTER * Motion.Standard.transform(answer.value) }
            Icon(AppIcons.CloseBold, contentDescription = null, tint = tint, modifier = turned)
            Icon(AppIcons.CloseBold, contentDescription = null, tint = ActionLayout.ink, modifier = turned.graphicsLayer { alpha = highlight().coerceIn(0f, 1f) })
        }
        DeckAction.Message -> Box(Modifier.size(side).graphicsLayer { rotationZ = ActionLayout.LEAN * sin(PI.toFloat() * answer.value) }) {
            Icon(Bubble, contentDescription = null, tint = tint, modifier = Modifier.size(side))
            Canvas(Modifier.size(side)) {
                val unit = size.width / 24f
                for (i in 0..2) {
                    // One after the other, each up and back once.
                    val hop = sin(PI.toFloat() * ((answer.value * 1.5f - i * 0.25f)).coerceIn(0f, 1f))
                    drawCircle(dots, 1.35f * unit, Offset((8f + 4f * i) * unit, (11.45f - 2.6f * hop) * unit))
                }
            }
        }
        DeckAction.SuperLike -> Icon(AppIcons.Star, contentDescription = null, tint = tint, modifier = Modifier.size(side))
        DeckAction.Like -> Icon(AppIcons.Heart, contentDescription = null, tint = tint, modifier = Modifier.size(side))
    }
}

/** A ring of light that leaves the button's edge and goes out. */
private fun DrawScope.ring(at: Float, color: Color) {
    val run = (at / ActionLayout.RING_SHARE).coerceIn(0f, 1f)
    if (run >= 1f) return
    val out = Motion.EmphasizedDecelerate.transform(run)
    drawCircle(
        color,
        radius = size.minDimension / 2f * lerp(1f, ActionLayout.RING_TO, out),
        alpha = (1f - run) * 0.9f,
        style = Stroke(lerp(ActionLayout.ring.toPx(), 0.5.dp.toPx(), run)),
    )
}

/** Eight small hearts out of the like button, each a little on its own way. */
private fun DrawScope.hearts(at: Float, heart: Path) {
    val out = Motion.EmphasizedDecelerate.transform(at)
    val from = size.minDimension / 2f
    repeat(ActionLayout.HEARTS) { i ->
        val even = i % 2 == 0
        val angle = 2f * PI.toFloat() * i / ActionLayout.HEARTS - PI.toFloat() / 2f + if (even) 0.12f else -0.08f
        val way = from * lerp(0.8f, if (even) ActionLayout.FAR else ActionLayout.NEAR, out)
        val side = (if (even) ActionLayout.heart else ActionLayout.heart * 0.72f).toPx() * (1f - at * at * 0.5f)
        translate(center.x + cos(angle) * way, center.y + sin(angle) * way) {
            rotate(Math.toDegrees(angle.toDouble()).toFloat() * 0.18f, Offset.Zero) {
                scale(side, side, Offset.Zero) { drawPath(heart, ActionLayout.heartColors[i % ActionLayout.heartColors.size], alpha = 1f - at * at * at) }
            }
        }
    }
}

/** The solid bubble without its three dots, which are drawn apart so that they can tick. */
private val Bubble: ImageVector by lazy {
    ImageVector.Builder(name = "bubble", defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        .addPath(
            pathData = addPathNodes(
                "M12,3.4c5.2,0 9.3,3.5 9.3,8s-4.1,8 -9.3,8c-1.1,0 -2.2,-0.2 -3.2,-0.5L4.6,21c-0.6,0.3 -1.2,-0.2 -1.1,-0.8l0.7,-3.6" +
                    "C3.3,15.2 2.7,13.4 2.7,11.4c0,-4.5 4.1,-8 9.3,-8z",
            ),
            fill = SolidColor(Color.Black),
        )
        .build()
}

private const val QUARTER = 90f

private object ActionLayout {
    /** An action's icon against its disc. */
    const val ICON = 0.44f

    /** How much of the message's and the like's colour lies over the photo. */
    const val LIT = 0.82f

    /** Over the photo under the pass and the super like: the white cross and the gold star read on a white wall too (3:1). */
    val smoked = Color(0x75100E16)
    val smokedForGold = Color(0x90100E16)

    /** Under the finger; chosen by a drag; while another one is. */
    const val SQUASH = 0.82f
    const val GROWN = 1.18f
    const val BACK = 0.92f
    const val BACK_ALPHA = 0.6f

    const val ANSWER_MS = 400

    /** The ring is out before the hearts are. */
    const val RING_SHARE = 0.8f
    const val RING_TO = 1.7f
    val ring = 5.dp

    const val HEARTS = 8
    val heart = 14.dp
    const val FAR = 1.95f
    const val NEAR = 1.6f

    /** Degrees the bubble leans as its dots tick. */
    const val LEAN = -8f
    val rose = Color(0xFFFF8FB5)
    val lilac = Color(0xFFCBB6FF)
    val ink = Color(0xFF17131F)
    val heartColors = listOf(Color(0xFFFF6F9C), Color.White, Color(0xFFE0389A), Color(0xFFFFC4D8))
}

/** The lens every action is cut from. */
private object DeckGlass {
    val blur = 6.dp
    val bend = 14.dp
    val strength = 26.dp
    val shadow = listOf(ShadowLayer(0.dp, 6.dp, 18.dp, 0.dp, Color.Black.copy(alpha = 0.24f)))
}

/** The super like's star on a photo. */
private val GOLD = Color(0xFFFFD166)
