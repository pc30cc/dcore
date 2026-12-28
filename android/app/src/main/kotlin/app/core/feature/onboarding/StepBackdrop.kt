package app.core.feature.onboarding

import androidx.annotation.DrawableRes
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.BarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.SystemBarsOverride
import app.core.ui.theme.Templates
import kotlin.math.PI
import kotlin.math.sin
import kotlin.random.Random

/**
 * The photograph behind a sign-up step (owner, 2026-12-28), and how much of
 * it the step covers: a [full] step (the photo grid, the questions, the
 * rules) darkens all of it so everything on it reads; the others leave the
 * upper half clear. Made for this app by a model (Z-Image Turbo, Apache
 * 2.0): the people in them are nobody.
 */
internal enum class Backdrop(@param:DrawableRes val photo: Int, val full: Boolean = false) {
    Name(R.drawable.onboarding_name),
    Birthday(R.drawable.onboarding_birthday),
    Gender(R.drawable.onboarding_gender),
    Interest(R.drawable.onboarding_interest),
    Intention(R.drawable.onboarding_intention),
    Photos(R.drawable.onboarding_photos, full = true),
    Prompts(R.drawable.onboarding_prompts),
    About(R.drawable.onboarding_about, full = true),
    Location(R.drawable.onboarding_location),
    Notifications(R.drawable.onboarding_notifications),
    Rules(R.drawable.onboarding_rules, full = true),
    ;

    companion object {
        /** The photo of [step]; the privacy notice is a document and has none. */
        fun of(step: OnboardingStep): Backdrop? = when (step) {
            OnboardingStep.Privacy -> null
            OnboardingStep.Name -> Name
            OnboardingStep.BirthDate -> Birthday
            OnboardingStep.Gender -> Gender
            OnboardingStep.InterestedIn -> Interest
            OnboardingStep.Intention -> Intention
            OnboardingStep.Photos -> Photos
            OnboardingStep.Prompts -> Prompts
            OnboardingStep.Fields -> About
            OnboardingStep.Location -> Location
            OnboardingStep.Notifications -> Notifications
            OnboardingStep.Guidelines -> Rules
        }
    }
}

/** Whether what is drawn lies on a step's photograph: the step's words and answers then sit at the bottom of the page. */
internal val LocalOnPhoto = staticCompositionLocalOf { false }

/** [content] on a photograph, whatever the app's template: white words, answers and buttons on dark glass, light bar icons. */
@Composable
internal fun OnPhoto(content: @Composable () -> Unit) {
    val template = remember { Templates.of("neon").onPhoto() }
    AppTheme(template) {
        SystemBarsOverride(BarIcons(lightStatus = true, lightNavigation = true))
        CompositionLocalProvider(LocalOnPhoto provides true, content = content)
    }
}

private fun AppTemplate.onPhoto(): AppTemplate {
    val glass = Color(0xFF0E0C12).copy(alpha = 0.46f)
    val white = Color.White
    return copy(
        switches = switches.copy(glow = false),
        colors = colors.copy(
            bg = Color.Transparent,
            surface1 = glass,
            surface2 = white.copy(alpha = 0.16f),
            surface3 = white.copy(alpha = 0.20f),
            surfaceOption = glass,
            surfaceField = glass,
            surfaceEmpty = glass,
            photoPlaceholder = glass,
            text = white,
            text2 = white.copy(alpha = 0.86f),
            text3 = white.copy(alpha = 0.72f),
            line = white.copy(alpha = 0.18f),
            lineStrong = white.copy(alpha = 0.34f),
            tileEmptyLine = white.copy(alpha = 0.34f),
            outline = white.copy(alpha = 0.72f),
            progressTrack = white.copy(alpha = 0.30f),
            sliderTrack = white.copy(alpha = 0.30f),
            primary = white,
            onPrimary = Color(0xFF111114),
            primaryTint = white.copy(alpha = 0.20f),
            caret = white,
        ),
        paints = paints.copy(
            primaryFill = SolidColor(white),
            primaryRing = SolidColor(white),
            accentText = SolidColor(white),
            progressFill = SolidColor(white),
            sliderFill = SolidColor(white),
        ),
    )
}

/**
 * [backdrop] over the whole screen, breathing slowly (a little closer, a
 * little further), one photo dissolving into the next, under the shade that
 * keeps the words readable. Says nothing to a screen reader.
 */
@Composable
internal fun StepBackdrop(backdrop: Backdrop, modifier: Modifier = Modifier) {
    val still = LocalReducedMotion.current
    Box(modifier.fillMaxSize().background(Color(0xFF0B0A0D)).clearAndSetSemantics {}) {
        Crossfade(backdrop, animationSpec = tween(DISSOLVE_MS), label = "backdrop") { shown ->
            val zoom = if (still) {
                remember { mutableFloatStateOf(0f) }
            } else {
                rememberInfiniteTransition(label = "backdrop")
                    .animateFloat(0f, 1f, infiniteRepeatable(tween(BREATHE_MS, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "zoom")
            }
            Box(Modifier.fillMaxSize()) {
                Image(
                    painterResource(shown.photo),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    alignment = PhotoTop,
                    modifier = Modifier.fillMaxSize().graphicsLayer {
                        scaleX = 1f + ZOOM * zoom.value
                        scaleY = scaleX
                    },
                )
                Box(Modifier.fillMaxSize().background(if (shown.full) FullShade else HalfShade))
            }
        }
    }
}

/** On a wide screen the crop keeps the people, who are in the upper part. */
private val PhotoTop: Alignment = BiasAlignment(0f, -0.5f)
private val HalfShade = Brush.verticalGradient(
    0f to Color.Black.copy(alpha = 0.45f),
    0.16f to Color.Black.copy(alpha = 0.08f),
    0.38f to Color.Black.copy(alpha = 0.10f),
    0.62f to Color.Black.copy(alpha = 0.58f),
    1f to Color.Black.copy(alpha = 0.86f),
)
private val FullShade = Brush.verticalGradient(
    0f to Color.Black.copy(alpha = 0.45f),
    0.25f to Color.Black.copy(alpha = 0.50f),
    1f to Color.Black.copy(alpha = 0.80f),
)
private const val DISSOLVE_MS = 700
private const val BREATHE_MS = 14_000
private const val ZOOM = 0.07f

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

private val CONFETTI = listOf(Color(0xFFFF6B5E), Color(0xFFF5B83D), Color(0xFFFFD9C7), Color.White)
private const val PIECES = 90
private const val FALL_MS = 4_200
