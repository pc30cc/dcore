package app.core.feature.onboarding

import androidx.annotation.DrawableRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.components.AppIconButton
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Scheme
import app.core.ui.theme.Space
import kotlin.math.PI
import kotlin.math.sin
import kotlin.random.Random

/**
 * Sign-up's own look (owner, 2026-12-28), over the app's template: rounder
 * buttons, cards and fields, and in the light template the accent for what
 * is chosen.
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
 * page's own colour before the answers begin. [clear] (0..1, read while
 * drawing) is how much of it lies free above the title: the less, the
 * fainter. Made for this app by a model (Z-Image Turbo, Apache 2.0): the
 * people are nobody. Says nothing to a screen reader.
 */
@Composable
internal fun StepPhoto(@DrawableRes photo: Int, clear: () -> Float, scrolled: () -> Int, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val bg = t.colors.bg
    val still = LocalReducedMotion.current
    val settle = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(Unit) { settle.animateTo(1f, tween(SETTLE_MS)) }
    Box(
        modifier
            .fillMaxWidth()
            .height(SignUpLook.photoHeight)
            .clearAndSetSemantics {}
            .graphicsLayer {
                translationY = -scrolled().toFloat()
                alpha = settle.value * (0.12f + 0.88f * clear())
            },
    ) {
        Image(
            painterResource(photo),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            alpha = if (t.dark) 0.62f else 0.66f,
            modifier = Modifier.fillMaxSize().graphicsLayer {
                scaleX = 1.08f - 0.08f * settle.value
                scaleY = scaleX
                clip = true
            },
        )
        Box(
            Modifier.fillMaxSize().background(
                Brush.verticalGradient(0f to bg.copy(alpha = 0.80f), 0.22f to bg.copy(alpha = 0.36f), 0.42f to bg.copy(alpha = 0.36f), 0.64f to bg.copy(alpha = 0.84f), 0.86f to bg),
            ),
        )
    }
}

/** The step's top: back in a round button, one short bar per step, and «رد شو» on an optional one. */
@Composable
internal fun SignUpHeader(chrome: StepChrome, onSkip: (() -> Unit)?, modifier: Modifier = Modifier) {
    val c = AppTheme.template.colors
    val language = screenLanguage()
    val spoken = brandString(R.string.ui_step_of, Numerals.format(chrome.position, language), Numerals.format(chrome.count, language))
    val done by animateFloatAsState(chrome.position.toFloat(), tween(BAR_MS), label = "steps")
    Row(
        modifier.fillMaxWidth().height(SignUpLook.header).padding(start = Space.gutter, end = if (onSkip != null) SignUpLook.skipEnd else Space.gutter),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SignUpHeaderBack(chrome.onBack)
        Row(
            Modifier.weight(1f).padding(start = SignUpLook.barsStart).semantics {
                progressBarRangeInfo = ProgressBarRangeInfo(if (chrome.count > 0) (chrome.position.toFloat() / chrome.count).coerceIn(0f, 1f) else 0f, 0f..1f)
                stateDescription = spoken
            },
            horizontalArrangement = Arrangement.spacedBy(SignUpLook.barGap),
        ) {
            repeat(chrome.count) { index ->
                Box(Modifier.weight(1f).height(SignUpLook.bar).background(lerp(c.text.copy(alpha = 0.16f), c.text, (done - index).coerceIn(0f, 1f)), CircleShape))
            }
        }
        if (onSkip != null) TextAction(brandString(R.string.onboarding_skip), onSkip, kind = TextActionKind.Neutral)
    }
}

/** Back, on a round of the page's colour: it stays readable over the photograph. */
@Composable
internal fun SignUpHeaderBack(onBack: () -> Unit) {
    Box(Modifier.background(AppTheme.template.colors.bg.copy(alpha = 0.76f), CircleShape)) { AppIconButton(AppIcons.Back, brandString(R.string.ui_back), onBack) }
}

/** One answer: a face or an icon, the answer, a line about it, and the radio at the end. Chosen, it takes the accent. */
@Composable
internal fun AnswerCard(label: String, about: String?, selected: Boolean, onClick: () -> Unit, lead: @Composable () -> Unit) {
    val t = AppTheme.template
    val haptics = LocalHapticFeedback.current
    val shape = RoundedCornerShape(SignUpLook.radius)
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = SignUpLook.answer)
            .clip(shape)
            .background(if (selected) t.colors.primaryTint else t.colors.surfaceOption, shape)
            .background(if (selected) Color.Transparent else t.colors.bg.copy(alpha = 0.6f), shape)
            .then(if (selected) Modifier.border(2.dp, t.paints.primaryRing, shape) else Modifier.border(1.dp, t.colors.line, shape))
            .selectable(selected = selected, role = Role.RadioButton) {
                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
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
        if (selected) {
            Box(Modifier.size(SignUpLook.radio).background(t.colors.primary, CircleShape), contentAlignment = Alignment.Center) {
                Icon(AppIcons.CheckHeavy, contentDescription = null, tint = t.colors.onPrimary, modifier = Modifier.size(SignUpLook.radioCheck))
            }
        } else {
            Box(Modifier.size(SignUpLook.radio).border(1.6.dp, t.colors.lineStrong, CircleShape))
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

private const val SETTLE_MS = 700
private const val BAR_MS = 350

internal object SignUpLook {
    val radius = 22.dp
    val tileRadius = 16.dp
    val buttonRadius = 29.dp
    val photoHeight = 430.dp
    /** The most the title is pushed down to let the photograph show. */
    val photoRoom: Dp = 150.dp
    val header = 60.dp
    val skipEnd = 6.dp
    val barsStart = 14.dp
    val bar = 4.dp
    val barGap = 5.dp
    val answer = 72.dp
    val answerPadX = 13.dp
    val answerPadY = 9.dp
    val answerGap = 14.dp
    val lead = 50.dp
    val leadIcon = 24.dp
    val overlap = 24.dp
    val radio = 26.dp
    val radioCheck = 15.dp
}

/** Paper falling once over the finished sign-up. Nothing with reduced motion. */
@Composable
internal fun Confetti(modifier: Modifier = Modifier) {
    if (LocalReducedMotion.current) return
    val pieces = remember { Random(7).let { r -> List(PIECES) { Piece(r.nextFloat(), r.nextFloat(), r.nextFloat(), r.nextFloat()) } } }
    val fall = remember { Animatable(0f) }
    LaunchedEffect(Unit) { fall.animateTo(1f, tween(FALL_MS, easing = LinearEasing)) }
    Canvas(modifier.fillMaxSize().clearAndSetSemantics {}) {
        if (fall.value >= 1f) return@Canvas
        pieces.forEachIndexed { index, p ->
            // Each starts in its own turn during the first third and is through the page by the end.
            val at = ((fall.value - p.delay * 0.35f) / (0.45f + p.speed * 0.2f)).coerceIn(0f, 1f)
            if (at <= 0f || at >= 1f) return@forEachIndexed
            val w = (7 + p.size * 6).dp.toPx()
            val x = size.width * p.x + sin((at * 2 + p.delay) * 2 * PI).toFloat() * 18.dp.toPx()
            val y = -w + (size.height + 2 * w) * at
            rotate(at * 720f * (if (index % 2 == 0) 1 else -1), Offset(x, y)) {
                val color = CONFETTI[index % CONFETTI.size]
                val fade = ((1f - at) * 4f).coerceAtMost(1f)
                if (index % 3 == 0) {
                    drawCircle(color, w / 2.6f, Offset(x, y), alpha = fade)
                } else {
                    drawRect(color, Offset(x - w / 2, y - w / 4), Size(w, w / 2), alpha = fade)
                }
            }
        }
    }
}

private class Piece(val x: Float, val delay: Float, val speed: Float, val size: Float)

private val CONFETTI = listOf(Color(0xFFFF6B5E), Color(0xFFF5B83D), Color(0xFFFFC9B3), Color(0xFF8B6CF0))
private const val PIECES = 90
private const val FALL_MS = 4_200
