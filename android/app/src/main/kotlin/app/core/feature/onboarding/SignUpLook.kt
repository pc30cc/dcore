package app.core.feature.onboarding

import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.Image
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppRadio
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.overhangingTarget
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Scheme
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * Sign-up's own look, over the app's template: rounder buttons, cards and
 * fields, and in the light template the accent for what is chosen.
 */
@Composable
internal fun SignUpTheme(content: @Composable () -> Unit) {
    val app = AppTheme.template
    val template = remember(app) {
        app.copy(
            radii = app.radii.copy(button = SignUpLook.buttonRadius, card = SignUpLook.radius, option = SignUpLook.radius, field = SignUpLook.radius, tile = SignUpLook.tileRadius),
            paints = if (app.switches.scheme == Scheme.Light) app.paints.copy(primaryRing = SolidColor(app.colors.primary)) else app.paints,
        )
    }
    AppTheme(template, content)
}

/** What a step says over its title, and the photograph behind its top. */
internal class StepOpening(val kicker: String, @param:DrawableRes val photo: Int)

/**
 * A step's photograph: faint, behind the top of the page, melting into the
 * page's own colour before the answers begin. Words that begin higher up take
 * it along, so they stay on its pale part, and where they leave next to none
 * of it free ([room]) it goes. [aside] is how far it is from its place on the
 * way in or out (1 to the right, -1 to the left, read while drawing).
 * Made for this app by a model (Z-Image Turbo, Apache 2.0): the people are
 * nobody. Says nothing to a screen reader.
 */
@Composable
internal fun StepPhoto(@DrawableRes photo: Int, room: PhotoRoom, aside: () -> Float, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val bg = t.colors.bg
    val most = with(LocalDensity.current) { SignUpLook.photoRoom.toPx() }
    Box(
        modifier
            .fillMaxWidth()
            .height(SignUpLook.photoHeight)
            .clearAndSetSemantics {}
            .graphicsLayer {
                // On whole pixels: between two of them its last row would shine through as a line across the page.
                translationY = -(room.scroll.value + ((most - room.lead) * GOES_ALONG).roundToInt()).toFloat()
                alpha = FAINTEST + (1f - FAINTEST) * (room.lead / (most * ENOUGH)).coerceIn(0f, 1f)
                clip = true
            },
    ) {
        Image(
            painterResource(photo),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            alpha = if (t.dark) 0.62f else 0.66f,
            modifier = Modifier.fillMaxSize().graphicsLayer {
                // Larger on its way by just what the way would uncover at its edge.
                val way = aside()
                scaleX = 1f + ASIDE_ZOOM * abs(way)
                scaleY = scaleX
                translationX = way * size.width * ASIDE_ZOOM / 2f
            },
        )
        Box(
            Modifier.fillMaxSize().background(
                Brush.verticalGradient(0f to bg.copy(alpha = 0.80f), 0.22f to bg.copy(alpha = 0.36f), 0.42f to bg.copy(alpha = 0.36f), 0.64f to bg.copy(alpha = 0.84f), 0.86f to bg),
            ),
        )
    }
}

/**
 * The top row: back in a round button, the way so far ([StepsBar]) on a page
 * that is counted, and «رد شو» on an optional one; the line gives way to that
 * and takes its room back. Without [onBack] its place stays empty.
 */
@Composable
internal fun SignUpHeader(steps: StepChrome?, onBack: (() -> Unit)?, onSkip: (() -> Unit)?, modifier: Modifier = Modifier) {
    val end by animateDpAsState(if (onSkip != null) SignUpLook.skipEnd else Space.gutter, tween(Motion.MEDIUM_MS, easing = Motion.Standard), label = "headerEnd")
    val skip = remember { arrayOfNulls<() -> Unit>(1) }
    if (onSkip != null) skip[0] = onSkip
    Row(modifier.fillMaxWidth().height(SignUpLook.header).padding(start = Space.gutter, end = end), verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null) SignUpHeaderBack(onBack) else Spacer(Modifier.size(Space.minTouch))
        if (steps != null) StepsBar(steps.position, steps.count, Modifier.weight(1f).padding(start = SignUpLook.barStart)) else Spacer(Modifier.weight(1f))
        AnimatedVisibility(
            onSkip != null,
            enter = expandHorizontally(tween(Motion.MEDIUM_MS, easing = Motion.Standard)) + fadeIn(tween(Motion.MEDIUM_MS)),
            exit = shrinkHorizontally(tween(Motion.MEDIUM_MS, easing = Motion.Standard)) + fadeOut(tween(Motion.INSTANT_MS)),
            label = "skip",
        ) {
            TextAction(brandString(R.string.onboarding_skip), { skip[0]?.invoke() }, kind = TextActionKind.Neutral)
        }
    }
}

/** What a line under a title can end with: a few words that lead somewhere. */
internal class LineLink(val words: String, val onClick: () -> Unit)

/**
 * A quiet line, and [link] after it, set apart by a gap that grows with the
 * text. The link's touch area is 48 dp tall; the line keeps its own height
 * ([overhangingTarget]).
 */
@Composable
internal fun LinkedLine(text: String, link: LineLink?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val gap = with(LocalDensity.current) { (t.type.bodySm.fontSize * SignUpLook.LINK_GAP_EM).toDp() }
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = t.type.bodySm, color = t.colors.text2, modifier = Modifier.weight(1f, fill = false))
        if (link != null) {
            Text(
                link.words,
                style = t.type.link,
                color = t.colors.primary,
                maxLines = 1,
                modifier = Modifier.overhangingTarget(link.onClick).padding(start = gap, end = SignUpLook.linkEnd),
            )
        }
    }
}

/** Back, on a round of the page's colour: it stays readable over the photograph. */
@Composable
internal fun SignUpHeaderBack(onBack: () -> Unit) {
    Box(Modifier.background(AppTheme.template.colors.bg.copy(alpha = 0.76f), CircleShape)) { AppIconButton(AppIcons.Back, brandString(R.string.ui_back), onBack) }
}

/**
 * One answer: a face or an icon, the answer, a line about it, and the radio
 * at the end. It gives under the finger; chosen, it takes the accent and its
 * check is written ([AppRadio]).
 */
@Composable
internal fun AnswerCard(label: String, about: String?, selected: Boolean, onClick: () -> Unit, lead: @Composable () -> Unit) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val touch = remember { MutableInteractionSource() }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = SignUpLook.answer)
            .answerCard(selected, touch)
            .selectable(selected = selected, interactionSource = touch, indication = LocalIndication.current, role = Role.RadioButton) {
                haptics(Touch.Select)
                onClick()
            }
            .padding(horizontal = SignUpLook.answerPadX, vertical = SignUpLook.answerPadY),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(SignUpLook.answerGap),
    ) {
        lead()
        Column(Modifier.weight(1f)) {
            Text(label, style = t.type.h3, color = t.colors.text)
            if (about != null) Text(about, style = t.type.bodySm, color = t.colors.text2)
        }
        AppRadio(selected, size = SignUpLook.radio)
    }
}

/** The card of something to choose: it gives under the finger ([touch]) and, once [chosen], takes the accent. */
@Composable
internal fun Modifier.answerCard(chosen: Boolean, touch: MutableInteractionSource): Modifier {
    val pressed by touch.collectIsPressedAsState()
    val scale = pressScale(pressed)
    val share = animateFloatAsState(if (chosen) 1f else 0f, tween(if (LocalReducedMotion.current) 0 else Motion.SHORT_MS, easing = Motion.Standard), label = "chosen")
    return graphicsLayer {
        scaleX = scale.value
        scaleY = scale.value
    }.clip(RoundedCornerShape(SignUpLook.radius)).answerGround(share::value)
}

/** An answer's ground and frame, from the quiet ones to the accent's as it is [chosen] (0..1, read while drawing). */
@Composable
private fun Modifier.answerGround(chosen: () -> Float): Modifier {
    val t = AppTheme.template
    val quiet = t.colors.bg.copy(alpha = 0.6f).compositeOver(t.colors.surfaceOption)
    return drawWithCache {
        val corner = CornerRadius(SignUpLook.radius.toPx())
        fun frame(width: Float) = Triple(Offset(width / 2f, width / 2f), Size(size.width - width, size.height - width), CornerRadius(corner.x - width / 2f))
        val thin = 1.dp.toPx()
        val thick = 2.dp.toPx()
        val (thinAt, thinSize, thinCorner) = frame(thin)
        val (thickAt, thickSize, thickCorner) = frame(thick)
        onDrawBehind {
            val at = chosen()
            drawRoundRect(quiet, cornerRadius = corner, alpha = 1f - at)
            drawRoundRect(t.colors.primaryTint, cornerRadius = corner, alpha = at)
            if (at < 1f) drawRoundRect(t.colors.line, thinAt, thinSize, thinCorner, alpha = 1f - at, style = Stroke(thin))
            if (at > 0f) drawRoundRect(t.paints.primaryRing, thickAt, thickSize, thickCorner, alpha = at, style = Stroke(thick))
        }
    }
}

@Composable
internal fun AnswerIcon(icon: ImageVector) {
    val c = AppTheme.template.colors
    Box(Modifier.size(SignUpLook.lead).background(c.primary.copy(alpha = 0.12f), RoundedCornerShape(SignUpLook.tileRadius)), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = c.primary, modifier = Modifier.size(SignUpLook.leadIcon))
    }
}

/** One round face, or two that overlap. */
@Composable
internal fun AnswerFaces(@DrawableRes first: Int, @DrawableRes second: Int? = null) {
    Box {
        Face(first, Modifier)
        if (second != null) {
            Face(second, Modifier.padding(start = SignUpLook.overlap).border(2.dp, AppTheme.template.colors.bg, CircleShape))
        }
    }
}

@Composable
private fun Face(@DrawableRes face: Int, modifier: Modifier) {
    Image(painterResource(face), contentDescription = null, contentScale = ContentScale.Crop, modifier = modifier.size(SignUpLook.lead).clip(CircleShape))
}

/**
 * Takes on a new height smoothly instead of at once, so that what stands
 * around it moves aside. What it has no room for yet is not seen; at rest
 * nothing is cut off (a photo in the hand reaches over the edge).
 */
@Composable
internal fun Modifier.easesHeight(): Modifier {
    val still = LocalReducedMotion.current
    val scope = rememberCoroutineScope()
    val ease = remember(scope) { HeightEase(scope) }
    return graphicsLayer { clip = ease.tight }.layout { measurable, constraints ->
        val content = measurable.measure(constraints)
        layout(content.width, ease.towards(content.height, still)) { content.place(0, 0) }
    }
}

/** A height on its way to the one asked for last. */
@Stable
private class HeightEase(private val scope: CoroutineScope) {
    private var way: Animatable<Float, AnimationVector1D>? = null

    /** There is more than it has room for yet. */
    var tight by mutableStateOf(false)
        private set

    fun towards(height: Int, still: Boolean): Int {
        val to = height.toFloat()
        val now = way?.takeIf { !still || it.targetValue == to } ?: Animatable(to).also { way = it }
        if (now.targetValue != to) scope.launch { now.animateTo(to, spring(dampingRatio = 0.9f, stiffness = 420f, visibilityThreshold = 0.5f)) }
        // Rounded, so that the spring's last breath is not a pixel's step back.
        val room = now.value.roundToInt()
        tight = room < height
        return room
    }
}

/** How much of the photograph is left where the words need the whole page, and the share of its room from which on nothing is taken from it. */
private const val FAINTEST = 0.12f
private const val ENOUGH = 0.6f

/** How far the photograph follows words that begin higher up. */
private const val GOES_ALONG = 0.5f

/** How much larger a photograph is a whole step away from its place. */
private const val ASIDE_ZOOM = 0.08f

internal object SignUpLook {
    val radius = 22.dp
    val tileRadius = 16.dp
    val buttonRadius = 29.dp
    val photoHeight = 430.dp
    /** The most the title is pushed down to let the photograph show. */
    val photoRoom: Dp = 150.dp
    val header = 60.dp
    val skipEnd = 6.dp
    val barStart = 14.dp
    val bar = 4.dp
    val answer = 72.dp
    val answerPadX = 13.dp
    val answerPadY = 9.dp
    val answerGap = 14.dp
    val lead = 50.dp
    val leadIcon = 24.dp
    val overlap = 24.dp
    val radio = 26.dp
    /** The space before a line's link, in the line's own text size. */
    const val LINK_GAP_EM = 0.6f
    val linkEnd = 4.dp
}
