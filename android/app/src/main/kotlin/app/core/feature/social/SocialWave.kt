package app.core.feature.social

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.core.R
import app.core.feature.card.ProfileWindow
import app.core.feature.card.isolate
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.model.SocialCard
import app.core.ui.components.Avatar
import app.core.ui.components.Celebration
import app.core.ui.components.CelebrationKind
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.aurora
import app.core.ui.components.evenLines
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** A hand that waves once: it swings about its wrist and comes to rest, a few sparks leaving it. With reduced motion it only is where it was. */
@Stable
internal class HandWave(private val swing: Animatable<Float, AnimationVector1D>, private val scope: CoroutineScope, private val still: Boolean, private val felt: () -> Unit) {
    /** On its way: what comes after a wave (a check) waits for its end. */
    var moving by mutableStateOf(false)
        private set

    /** 0 at rest, then to 1. */
    val gone: Float get() = if (moving) swing.value else 0f

    /** How far it is turned now, in degrees; the swings grow smaller to its end. */
    val turned: Float get() = if (moving) sin(swing.value * SWINGS * 2 * PI).toFloat() * WIDE * (1f - swing.value) else 0f

    fun wave() {
        felt()
        if (still) return
        scope.launch {
            moving = true
            try {
                swing.snapTo(0f)
                swing.animateTo(1f, tween(WAVE_MS, easing = LinearEasing))
            } finally {
                moving = false
            }
        }
    }

    private companion object {
        const val WAVE_MS = 640
        const val SWINGS = 2.5f
        const val WIDE = 26f
    }
}

@Composable
internal fun rememberHandWave(): HandWave {
    val scope = rememberCoroutineScope()
    val still = LocalReducedMotion.current
    val haptics = rememberHaptics()
    return remember(still) { HandWave(Animatable(0f), scope, still) { haptics(Touch.Success) } }
}

/** The hand's own movement: about the wrist, a little larger in the middle of it. */
internal fun Modifier.swings(hand: HandWave): Modifier = graphicsLayer {
    if (!hand.moving) return@graphicsLayer
    transformOrigin = TransformOrigin(0.5f, 0.86f)
    rotationZ = hand.turned
    val near = 1f + 0.16f * sin(hand.gone * PI).toFloat()
    scaleX = near
    scaleY = near
}

/** A light burst from a round of [from] in the hand's first half: a ring that widens and short rays leaving it, gone before the hand rests. */
internal fun Modifier.sparks(hand: HandWave, from: Dp, color: Color): Modifier = drawBehind {
    val p = hand.gone / SPARKS_END
    if (p <= 0f || p >= 1f) return@drawBehind
    val out = 1f - (1f - p) * (1f - p)
    val round = from.toPx() / 2f
    drawCircle(color, round * lerp(1f, 1.45f, out), alpha = 0.5f * (1f - p), style = Stroke(2.dp.toPx() * (1f - p)))
    val begins = round * lerp(1.1f, 1.5f, out)
    repeat(SPARKS) { index ->
        val angle = 2 * PI * (index + 0.5f) / SPARKS
        val way = Offset(cos(angle).toFloat(), sin(angle).toFloat())
        val long = (if (index % 2 == 0) 8f else 5f).dp.toPx() * sin(p * PI).toFloat()
        drawLine(color, center + way * begins, center + way * (begins + long), 2.4f.dp.toPx() * (1f - 0.5f * p), StrokeCap.Round, alpha = 1f - p * p)
    }
}

/**
 * The round of glass on somebody's photo that waves at them: the hand
 * swings, sparks leave it and it is felt, then a check says it is done. A
 * wave that did not go out gives the hand back.
 */
@Composable
internal fun WaveDisc(waved: Boolean, onWave: () -> Unit, name: String, glass: GlassBackdrop?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val hand = rememberHandWave()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed, WaveLayout.PRESSED)
    val said = if (waved) brandString(R.string.social_waved) else brandString(R.string.social_wave_to, name)
    Box(
        modifier
            .size(WaveLayout.target)
            .sparks(hand, WaveLayout.disc, t.colors.onPhoto)
            .then(
                if (waved) {
                    // A second touch is the first one's: it does not open whoever is under it.
                    Modifier.pointerInput(Unit) { detectTapGestures {} }
                } else {
                    Modifier.clickable(interactionSource = interaction, indication = null, role = Role.Button) {
                        hand.wave()
                        onWave()
                    }
                },
            )
            .semantics { contentDescription = said }
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            },
        contentAlignment = Alignment.Center,
    ) {
        GlassBox(CircleShape, GlassStyle.photoAction(0f), Modifier.size(WaveLayout.disc), glass) {
            HandOrCheck(waved && !hand.moving, hand, t.colors.onPhoto, WaveLayout.icon)
        }
    }
}

/** The hand until it has waved, then a check in its place. */
@Composable
internal fun HandOrCheck(done: Boolean, hand: HandWave, ink: Color, size: Dp) {
    val still = LocalReducedMotion.current
    AnimatedContent(
        targetState = done,
        transitionSpec = {
            val ms = if (still) Motion.REDUCED_MS else Motion.SHORT_MS
            val enter = fadeIn(tween(ms)).let { if (still) it else it + scaleIn(Motion.badgePop(), initialScale = 0.4f) }
            enter togetherWith fadeOut(tween(ms)).let { if (still) it else it + scaleOut(tween(ms), targetScale = 0.6f) }
        },
        label = "hand",
    ) { checked ->
        Icon(
            if (checked) AppIcons.CheckHeavy else AppIcons.Wave,
            contentDescription = null,
            tint = ink,
            modifier = Modifier.size(size).then(if (checked) Modifier else Modifier.swings(hand)),
        )
    }
}

/**
 * Two people have waved at each other: their face in the middle of the
 * brand's lights with a hand on either side, and what comes now, for as long
 * as it takes to see it. [onSeen] goes on to their chat.
 */
@Composable
internal fun MetMoment(card: SocialCard, onSeen: () -> Unit) {
    val still = LocalReducedMotion.current
    LaunchedEffect(card.id) {
        delay(if (still) WaveLayout.STILL_MS else WaveLayout.MOMENT_MS)
        onSeen()
    }
    Dialog(onDismissRequest = onSeen, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        ProfileWindow()
        MetPage(card)
    }
}

@Composable
internal fun MetPage(card: SocialCard) {
    val t = AppTheme.template
    val still = LocalReducedMotion.current
    val haptics = rememberHaptics()
    val name = isolate(card.name)
    val come = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(Unit) {
        haptics(Touch.Success)
        come.animateTo(1f, Motion.likeRelease())
    }
    Box(Modifier.fillMaxSize().aurora(), contentAlignment = Alignment.Center) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(horizontal = Space.gutter, vertical = Space.xxl).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(contentAlignment = Alignment.Center) {
                Avatar(WaveLayout.face, Modifier.graphicsLayer {
                    scaleX = lerp(0.6f, 1f, come.value)
                    scaleY = lerp(0.6f, 1f, come.value)
                }) { PhotoImage(card.photos.firstOrNull(), null, Modifier.fillMaxSize(), use = PhotoUse.Tile) }
                MeetingHand(Modifier.align(Alignment.BottomStart).offset(x = -WaveLayout.handOut), mirrored = false, come = { come.value })
                MeetingHand(Modifier.align(Alignment.BottomEnd).offset(x = WaveLayout.handOut), mirrored = true, come = { come.value })
            }
            Spacer(Modifier.height(Space.xl))
            Text(brandString(R.string.social_met_title), style = t.type.h1.evenLines(), color = Color.White, textAlign = TextAlign.Center)
            Text(brandString(R.string.social_met_body, name), style = t.type.bodyLg.evenLines(), color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.padding(top = Space.sm))
        }
        Celebration(CelebrationKind.Burst(0.5f, 0.42f), Modifier.matchParentSize(), hearts = false)
    }
}

/** A hand on its own white round beside the face, leaning towards the other. */
@Composable
private fun MeetingHand(modifier: Modifier, mirrored: Boolean, come: () -> Float) {
    val t = AppTheme.template
    Box(
        modifier
            .graphicsLayer {
                val p = come()
                scaleX = p
                scaleY = p
                rotationZ = (if (mirrored) 1f else -1f) * (1f - p) * WaveLayout.LEAN
            }
            .size(WaveLayout.hand)
            .drawBehind { drawCircle(Color.White) },
        contentAlignment = Alignment.Center,
    ) {
        Row(Modifier.graphicsLayer { scaleX = if (mirrored) -1f else 1f }) {
            Icon(AppIcons.Wave, contentDescription = null, tint = t.tints.violet.ink.takeUnless { t.dark } ?: WaveLayout.OnWhite, modifier = Modifier.size(WaveLayout.handIcon))
        }
    }
}

private const val SPARKS = 8

/** The sparks are gone at this share of the hand's way. */
private const val SPARKS_END = 0.72f

/** The wave (dp). */
private object WaveLayout {
    val target = 48.dp
    val disc = 44.dp
    val icon = 23.dp
    const val PRESSED = 0.88f

    val face = 156.dp
    val hand = 56.dp
    val handIcon = 30.dp
    val handOut = 22.dp
    const val LEAN = 60f

    /** Long enough to read the two lines, short enough not to be waited for. */
    const val MOMENT_MS = 1_700L
    const val STILL_MS = 1_200L

    /** The accent on white, where the template's own is made for a dark page. */
    val OnWhite = Color(0xFF5B2FD9)
}
