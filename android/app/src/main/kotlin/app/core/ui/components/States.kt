package app.core.ui.components

import android.os.SystemClock
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.FlowRowScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space

/**
 * A page with nothing to show yet: a large title, at most one short line,
 * and the one thing that helps ([action]). A page that is simply empty (not
 * one that failed) carries a [photo] ([PagePhotoBox]): clear above, melting
 * into the page just over the words. A page that could not be read carries
 * a drawn picture instead ([art]); with neither given, a title that says
 * there is no connection, or that something failed, brings its own.
 */
@Composable
fun EmptyState(
    title: String,
    modifier: Modifier = Modifier,
    body: String? = null,
    action: String? = null,
    onAction: (() -> Unit)? = null,
    @DrawableRes photo: Int? = null,
    /** The action is the page's own offer, not a way out of it. A page with a picture always offers it as its button. */
    primary: Boolean = false,
    /** A picture drawn over the words where there is no photograph ([SpotArt]). */
    art: (@Composable () -> Unit)? = null,
    /** Under the action: the other ways on, as quiet chips ([QuietActions]). */
    more: (@Composable () -> Unit)? = null,
) {
    val t = AppTheme.template
    val photographed = photo != null && pageTakesPhoto()
    val failure = if (photo == null && art == null) failureOf(title) else null
    val drawn = art ?: failure?.art
    val line = body ?: failure?.line
    val pictured = photographed || drawn != null
    Box(modifier.fillMaxWidth().padding(horizontal = Space.gutter, vertical = if (photographed) 0.dp else Space.xl), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.widthIn(max = StatesLayout.most)) {
            if (photographed) {
                PagePhoto(photo)
                PagePhotoLead()
            } else if (drawn != null) {
                drawn()
                Spacer(Modifier.height(StatesLayout.underArt))
            }
            Text(
                title,
                style = (if (photographed) t.type.h1 else t.type.h2).evenLines(),
                color = t.colors.text,
                textAlign = TextAlign.Center,
                modifier = Modifier.semantics { heading() },
            )
            if (line != null) {
                Text(
                    line,
                    style = (if (pictured) t.type.body else t.type.bodySm).evenLines(),
                    color = t.colors.text2,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(top = StatesLayout.underTitle).widthIn(max = StatesLayout.lineMost),
                )
            }
            if (action != null && onAction != null) {
                Spacer(Modifier.height(if (pictured) StatesLayout.overButton else Space.xl))
                when {
                    pictured -> PrimaryButton(action, onAction, fullWidth = false, modifier = Modifier.widthIn(min = StatesLayout.buttonLeast))
                    primary -> PrimaryButton(action, onAction, medium = true, fullWidth = false)
                    else -> SecondaryButton(action, onAction, small = true)
                }
            }
            if (more != null) {
                Spacer(Modifier.height(StatesLayout.overMore))
                more()
            }
        }
    }
}

/**
 * A page that could not be read, the same everywhere: a drawn picture, one
 * human line and «دوباره امتحان کن»; never what the machine said. [offline]
 * tells a lost connection from a failure of ours.
 */
@Composable
fun FailedState(offline: Boolean, onRetry: () -> Unit, modifier: Modifier = Modifier, action: String = brandString(R.string.action_try_again)) {
    EmptyState(
        title = brandString(if (offline) R.string.state_offline_title else R.string.state_failed_title),
        modifier = modifier,
        body = brandString(if (offline) R.string.state_offline_body else R.string.state_failed_body),
        action = action,
        onAction = onRetry,
        art = if (offline) { { OfflineArt() } } else { { FailedArt() } },
    )
}

/** What a page says and shows when its title is one of the app's two failure lines. */
private class Failure(val line: String?, val art: @Composable () -> Unit)

@Composable
private fun failureOf(title: String): Failure? = when (title) {
    brandString(R.string.error_offline) -> Failure(brandString(R.string.state_offline_body)) { OfflineArt() }
    brandString(R.string.error_generic) -> Failure(null) { FailedArt() }
    else -> null
}

/** The other ways on under a page's button, side by side while they fit. */
@Composable
fun QuietActions(modifier: Modifier = Modifier, content: @Composable FlowRowScope.() -> Unit) {
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(Space.sm, Alignment.CenterHorizontally), content = content)
}

/** One of them: a small chip in the accent's soft colour, quieter than the button over it. */
@Composable
fun QuietAction(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, enabled: Boolean = true) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Box(
        modifier
            .heightIn(min = Space.minTouch)
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
                alpha = if (enabled) 1f else 0.5f
            },
        contentAlignment = Alignment.Center,
    ) { QuietChip(text, icon = icon) }
}

/** How a [QuietAction] looks: by itself in a row that is the button as a whole. */
@Composable
fun QuietChip(text: String, modifier: Modifier = Modifier, icon: ImageVector? = null) {
    val t = AppTheme.template
    val tint = t.tints.violet
    Row(
        modifier
            .heightIn(min = StatesLayout.chip)
            .background(tint.fill, RoundedCornerShape(t.radii.chip))
            .padding(horizontal = StatesLayout.chipSide, vertical = Space.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(StatesLayout.chipGap),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(StatesLayout.chipIcon))
        Text(text, style = t.type.labelSm, color = tint.ink)
    }
}

/** The layout of a page with nothing on it. */
private object StatesLayout {
    /** How wide the words may grow, and the line under the title, which reads better shorter. */
    val most = 420.dp
    val lineMost = 320.dp
    val underArt = 24.dp
    val underTitle = 8.dp
    val overButton = 22.dp
    val buttonLeast = 208.dp
    val overMore = 10.dp

    val chip = 40.dp
    val chipSide = 16.dp
    val chipGap = 6.dp
    val chipIcon = 18.dp

    /** How far what was loading rises into its place. */
    val rise = 8.dp
}

/**
 * What stands in for a page while it loads ([skeleton]) gives way to the
 * page itself: one fades into the other in [Motion.SHORT_MS], the content
 * rising the last [StatesLayout.rise]. Content that came within a blink of
 * the skeleton takes its place at once: a fade then would only be a flicker.
 */
@Composable
fun SkeletonSwap(loading: Boolean, modifier: Modifier = Modifier, skeleton: @Composable () -> Unit, content: @Composable () -> Unit) {
    val still = LocalReducedMotion.current
    val since = remember { SystemClock.uptimeMillis() }
    val rise = with(LocalDensity.current) { StatesLayout.rise.roundToPx() }
    AnimatedContent(
        targetState = loading,
        modifier = modifier,
        transitionSpec = {
            when {
                !targetState && SystemClock.uptimeMillis() - since < BLINK_MS -> EnterTransition.None togetherWith ExitTransition.None
                still -> fadeIn(tween(Motion.REDUCED_MS)) togetherWith fadeOut(tween(Motion.REDUCED_MS))
                else -> (fadeIn(tween(Motion.SHORT_MS, easing = Motion.Standard)) + slideInVertically(tween(Motion.MEDIUM_MS, easing = Motion.EmphasizedDecelerate)) { rise })
                    .togetherWith(fadeOut(tween(Motion.SHORT_MS, easing = Motion.Standard)))
            } using null
        },
        label = "skeleton",
    ) { waiting -> if (waiting) skeleton() else content() }
}

private const val BLINK_MS = 100L

/**
 * The shape of what is loading (`--skeleton`), swept by `--skeleton-hi`
 * from right to left every 1.2 s (still with reduced motion). No spinners
 * outside buttons.
 */
@Composable
fun Modifier.skeleton(shape: Shape = RoundedCornerShape(AppTheme.template.radii.xs)): Modifier {
    val t = AppTheme.template
    val base = clip(shape).background(t.colors.skeleton, shape)
    if (LocalReducedMotion.current) return base
    // A State, not a delegate: read only while drawing, so each frame redraws
    // this element and recomposes nothing (the caller's semantics included).
    val sweep = rememberInfiniteTransition(label = "skeleton").animateFloat(
        initialValue = 1.3f,
        targetValue = -0.3f,
        animationSpec = infiniteRepeatable(tween(Motion.SKELETON_MS, easing = LinearEasing), RepeatMode.Restart),
        label = "sweep",
    )
    val hi = t.colors.skeletonHi
    return base.drawWithContent {
        val w = size.width
        val x = w * sweep.value
        drawRect(
            Brush.linearGradient(
                listOf(Color.Transparent, hi, Color.Transparent),
                start = Offset(x - w * 0.3f, 0f),
                end = Offset(x + w * 0.3f, 0f),
            ),
        )
        drawContent()
    }
}

/** A line of words that is not here yet, where it will be. */
@Composable
fun SkeletonLine(width: Dp, modifier: Modifier = Modifier, height: Dp = 14.dp) {
    Box(modifier.size(width, height).skeleton(CircleShape))
}

/** A face, or anything else round, of [size] that is not here yet. */
@Composable
fun SkeletonDisc(size: Dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).skeleton(CircleShape))
}

/** An [IconTile] of [size] that is not here yet. */
@Composable
fun SkeletonTile(size: Dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).skeleton(RoundedCornerShape(size * 0.34f)))
}

/**
 * An onboarding step's top: back at the start, «رد شو» at the end only on
 * optional steps ([skip]), and the one 4 dp progress bar under them, inside
 * the 20 dp gutter, filled from the start. No step counter.
 */
@Composable
fun StepsHeader(
    step: Int,
    total: Int,
    onBack: (() -> Unit)?,
    modifier: Modifier = Modifier,
    skip: String? = null,
    onSkip: (() -> Unit)? = null,
) {
    Column(modifier.fillMaxWidth()) {
        // The back glyph lines up with the gutter (8 dp + the 48 dp target's 12 dp); «رد شو» keeps 6 dp at the end.
        Row(Modifier.fillMaxWidth().height(56.dp).padding(start = 8.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (onBack != null) {
                AppIconButton(AppIcons.Back, brandString(R.string.ui_back), onBack)
            } else {
                Spacer(Modifier.size(48.dp))
            }
            Spacer(Modifier.weight(1f))
            if (skip != null && onSkip != null) TextAction(skip, onSkip, kind = TextActionKind.Neutral)
        }
        StepProgress(step, total, Modifier.padding(horizontal = Space.gutter))
    }
}

/**
 * The onboarding progress on its own: one 4 dp bar, [step] of [total]
 * filled from the start. Screen readers hear the step («۳ از ۸»), which is
 * no longer drawn.
 */
@Composable
fun StepProgress(step: Int, total: Int, modifier: Modifier = Modifier) {
    val language = screenLanguage()
    val fraction = if (total <= 0) 0f else (step.toFloat() / total).coerceIn(0f, 1f)
    val spoken = brandString(R.string.ui_step_of, Numerals.format(step, language), Numerals.format(total, language))
    ProgressBar(
        fraction,
        modifier.semantics {
            progressBarRangeInfo = ProgressBarRangeInfo(fraction, 0f..1f)
            stateDescription = spoken
        },
    )
}
