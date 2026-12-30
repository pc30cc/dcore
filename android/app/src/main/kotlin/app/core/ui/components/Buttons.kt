package app.core.ui.components

import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.insetShadow
import app.core.ui.theme.outerShadow
import app.core.ui.theme.representative

/** A press scale (0.97 in 90 ms, spring back), or nothing with reduced motion. Read it in the layer (`graphicsLayer`), so a press composes nothing. */
@Composable
internal fun pressScale(pressed: Boolean, to: Float = 0.97f): State<Float> {
    val reduced = LocalReducedMotion.current
    return animateFloatAsState(
        targetValue = if (pressed && !reduced) to else 1f,
        animationSpec = if (pressed) tween(Motion.INSTANT_MS, easing = Motion.Standard) else Motion.buttonRelease(),
        label = "press",
    )
}

/** The button corner of the template (`--r-button`: a pill, or a rounded rectangle). */
@Composable
internal fun buttonShape(): Shape = RoundedCornerShape(AppTheme.template.radii.button)

/** What a main button is for: moving on, or something that is paid for. */
enum class ButtonTone {
    /** `--primary-fill`: the gradient in neon, ink in white. */
    Main,

    /** `--money-fill`, with a glow of its own under it and a light that crosses it now and then. */
    Money,
}

/**
 * The one primary button, in its [tone], with `--on-primary` and
 * `--btn-highlight`. One per screen. Loading keeps its width and shows a
 * spinner; disabled is `--surface-3` with `--text-3`. [small] is the 48 dp
 * form that hugs its label («ویرایش پروفایل»); [medium] the 48 dp form with
 * the full label (`.btn.md`: a request's «قبول»). [icon] stands before the
 * label of a [ButtonTone.Money] button (the crown, the lock) and of nothing else.
 */
@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
    small: Boolean = false,
    fullWidth: Boolean = !small,
    medium: Boolean = false,
    tone: ButtonTone = ButtonTone.Main,
    icon: ImageVector? = null,
) {
    val t = AppTheme.template
    val shape = buttonShape()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val active = enabled && !loading
    val scale by pressScale(pressed && active)
    val paid = tone == ButtonTone.Money
    val loadingLabel = brandString(R.string.ui_loading)
    val content = if (enabled) t.colors.onPrimary else t.colors.text3
    Box(
        modifier = modifier
            .then(if (fullWidth) Modifier.fillMaxWidth() else Modifier)
            .heightIn(min = if (small || medium) 48.dp else t.sizes.buttonH)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .then(if (paid && enabled) Modifier.outerShadow(shape, moneyGlow(t.paints.moneyFill.representative)) else Modifier)
            .clip(shape)
            .then(
                if (enabled) {
                    Modifier
                        .background(if (paid) t.paints.moneyFill else t.paints.primaryFill, shape)
                        .then(if (paid && !loading) Modifier.passingLight() else Modifier)
                        .insetShadow(shape, t.shadows.btnHighlight)
                } else {
                    Modifier.background(t.colors.surface3, shape)
                },
            )
            .then(if (pressed && active) Modifier.drawWithContent { drawContent(); drawRect(Color.White.copy(alpha = 0.08f)) } else Modifier)
            .clickable(interactionSource = interaction, indication = null, enabled = active, role = Role.Button, onClick = onClick)
            .then(if (loading) Modifier.semantics { stateDescription = loadingLabel } else Modifier)
            .padding(horizontal = if (small) 18.dp else 24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.alpha(if (loading) 0f else 1f),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (icon != null) Icon(icon, contentDescription = null, tint = content, modifier = Modifier.size(20.dp))
            ButtonLabel(text, if (small) t.type.labelSm else t.type.label, content, Modifier.weight(1f, fill = false))
        }
        if (loading) {
            CircularProgressIndicator(color = t.colors.onPrimary, trackColor = t.colors.onPrimary.copy(alpha = 0.3f), strokeWidth = 2.5.dp, modifier = Modifier.size(22.dp))
        }
    }
}

/** The coloured light a paid button throws on the page. */
private fun moneyGlow(color: Color) = listOf(ShadowLayer(0.dp, 10.dp, 24.dp, (-6).dp, color.copy(alpha = 0.42f)))

/**
 * A soft band of light that crosses this element every few seconds, over its
 * ground and under its content. Nothing with reduced motion or on a phone
 * too weak to blur.
 */
@Composable
internal fun Modifier.passingLight(every: Int = LIGHT_EVERY_MS, first: Int = LIGHT_FIRST_MS, strength: Float = 0.3f): Modifier {
    if (LocalReducedMotion.current || !LocalBlur.current) return this
    val at = rememberInfiniteTransition(label = "light").animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            keyframes {
                durationMillis = every
                0f at first
                1f at first + LIGHT_CROSSING_MS using Motion.Standard
                1f at every
            },
        ),
        label = "crossing",
    )
    return drawWithCache {
        val band = size.height * 1.1f + 40.dp.toPx()
        val brush = Brush.linearGradient(
            0f to Color.White.copy(alpha = 0f),
            0.5f to Color.White.copy(alpha = strength),
            1f to Color.White.copy(alpha = 0f),
            start = Offset.Zero,
            end = Offset(band, band * 0.36f),
        )
        onDrawBehind {
            val x = -band + (size.width + 2 * band) * at.value
            if (x > -band && x < size.width + band) translate(x, 0f) { drawRect(brush, size = Size(band, size.height)) }
        }
    }
}

private const val LIGHT_EVERY_MS = 4_600
private const val LIGHT_FIRST_MS = 900
private const val LIGHT_CROSSING_MS = 1_000

/**
 * The secondary button: no fill, a 1.5 dp `--line-strong` edge, the text
 * colour. [destructive] draws the edge and the label in `--error`
 * («حسابم رو پاک کن»). There is no tonal or inverse button. [icon] is for
 * a sign-in provider's own logo before the label («ادامه با گوگل») and
 * nothing else. [medium] is the 48 dp form with the full label that hugs
 * it with 28 dp each side (one fix on an empty screen: «تا ۵۰ کیلومتر بگرد»).
 */
@Composable
fun SecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    small: Boolean = false,
    fullWidth: Boolean = !small,
    destructive: Boolean = false,
    medium: Boolean = false,
    icon: (@Composable () -> Unit)? = null,
) {
    val t = AppTheme.template
    val shape = buttonShape()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed && enabled)
    val color = if (destructive) t.colors.error else t.colors.text
    Box(
        modifier = modifier
            .then(if (fullWidth) Modifier.fillMaxWidth() else Modifier)
            .heightIn(min = if (small || medium) 48.dp else t.sizes.buttonH)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .border(1.5.dp, if (destructive) t.colors.error else t.colors.lineStrong, shape)
            .then(if (pressed && enabled) Modifier.background(t.colors.text.copy(alpha = 0.06f), shape) else Modifier)
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = if (small) 18.dp else if (medium) 28.dp else 24.dp)
            .alpha(if (enabled) 1f else 0.4f),
        contentAlignment = Alignment.Center,
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            icon?.invoke()
            ButtonLabel(text, if (small) t.type.labelSm else t.type.label, color)
        }
    }
}

/**
 * A button's label, on one line: when large text or a long price («ادامه با
 * ۱٬۲۰۰٬۰۰۰ تومان») no longer fits, its size steps down (to 12 sp at least);
 * when even that does not fit, it takes two lines before anything is cut.
 */
@Composable
private fun ButtonLabel(text: String, style: TextStyle, color: Color, modifier: Modifier = Modifier) {
    var wrap by remember(text, style) { mutableStateOf(false) }
    BasicText(
        text,
        modifier = modifier,
        style = style.copy(color = color, textAlign = TextAlign.Center),
        maxLines = if (wrap) 2 else 1,
        softWrap = wrap,
        overflow = TextOverflow.Ellipsis,
        autoSize = TextAutoSize.StepBased(minFontSize = LABEL_MIN_SP.sp, maxFontSize = style.fontSize, stepSize = LABEL_STEP_SP.sp),
        onTextLayout = { if (!wrap && it.hasVisualOverflow) wrap = true },
    )
}

private const val LABEL_MIN_SP = 12f
private const val LABEL_STEP_SP = 0.5f

/** What a text button does: move on (the accent), something neutral, or remove something (error). */
enum class TextActionKind { Primary, Neutral, Destructive }

/**
 * A text button (`--type-link`, or [style]: `--type-legal-link` in a footer): 48 dp tall, hugging its label; never an icon.
 * [onClickLabel]: what TalkBack says a tap does, where the label alone does not say it.
 */
@Composable
fun TextAction(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    kind: TextActionKind = TextActionKind.Primary,
    enabled: Boolean = true,
    style: TextStyle = AppTheme.template.type.link,
    onClickLabel: String? = null,
) {
    val t = AppTheme.template
    val color = when (kind) {
        TextActionKind.Primary -> t.colors.primary
        TextActionKind.Neutral -> t.colors.text2
        TextActionKind.Destructive -> t.colors.error
    }
    Box(
        modifier = modifier
            .heightIn(min = 48.dp)
            .widthIn(min = 48.dp)
            .clip(buttonShape())
            .clickable(enabled = enabled, onClickLabel = onClickLabel, role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp)
            .alpha(if (enabled) 1f else 0.4f),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = style, color = color, maxLines = 1)
    }
}

/**
 * How a bare icon button looks. Every kind is a 48 dp target.
 * [Glass] sits on photos: `--glass-fill` blurred (glass on) or
 * `--glass-solid` with `--glass-shadow` (glass off). [Photo] is the clear
 * glass of the deck's own actions, white icon in every template.
 */
enum class IconButtonKind { Plain, Tonal, Line, Glass, Photo }

/**
 * An icon button: 48 × 48 always ([size] is what is drawn; the touch area
 * never shrinks below 48 dp), with its [contentDescription] for TalkBack.
 */
@Composable
fun AppIconButton(
    icon: ImageVector,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    kind: IconButtonKind = IconButtonKind.Plain,
    size: Dp = 48.dp,
    iconSize: Dp = 24.dp,
    tint: Color? = null,
    backdrop: GlassBackdrop? = null,
    enabled: Boolean = true,
) {
    val t = AppTheme.template
    val iconTint = tint ?: when (kind) {
        IconButtonKind.Glass -> t.colors.onGlass
        IconButtonKind.Photo -> t.colors.onPhoto
        else -> t.colors.text
    }
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed && enabled, 0.94f)
    Box(
        modifier = modifier
            .minimumInteractiveComponentSize()
            .size(maxOf(size, 48.dp))
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            // Not clipped: the glass kind's `--glass-shadow` draws outside the disc.
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { this.contentDescription = contentDescription },
        contentAlignment = Alignment.Center,
    ) {
        val inner = Modifier.size(size)
        when (kind) {
            IconButtonKind.Plain -> Box(inner, contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = iconTint, modifier = Modifier.size(iconSize))
            }
            IconButtonKind.Tonal -> Box(inner.background(t.colors.surface2, CircleShape), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = iconTint, modifier = Modifier.size(iconSize))
            }
            IconButtonKind.Line -> Box(inner.border(1.5.dp, t.colors.lineStrong, CircleShape), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = iconTint, modifier = Modifier.size(iconSize))
            }
            IconButtonKind.Glass, IconButtonKind.Photo -> GlassBox(CircleShape, if (kind == IconButtonKind.Photo) GlassStyle.photoAction(0f) else GlassStyle.photoChrome(), inner, backdrop) {
                Icon(icon, contentDescription = null, tint = iconTint, modifier = Modifier.size(iconSize))
            }
        }
        if (pressed && kind != IconButtonKind.Glass && kind != IconButtonKind.Photo) {
            Box(Modifier.size(size).clip(CircleShape).background(t.colors.text.copy(alpha = 0.10f)))
        }
    }
}

/** How a call button looks; the same in every template. */
enum class CallButtonKind {
    /** At rest: `--call-btn-fill`, blurred, with a hairline. */
    Secondary,

    /** Toggled (microphone off, camera off): `--call-btn-on-fill`. */
    Toggled,

    /** Hang up or decline: `--call-end`. */
    End,

    /** Answer: `--call-accept` (the gradient in neon, green in white). */
    Accept,
}

/**
 * A call button (68 dp, or 56 dp in the video row), always a 48 dp target at
 * least; never a glow. [toggled] makes it a switch for TalkBack, read as on
 * or off under a name that does not change ("Microphone, switch, off"); a
 * disabled one keeps its place at 40 % opacity.
 */
@Composable
fun CallButton(
    icon: ImageVector,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    kind: CallButtonKind = CallButtonKind.Secondary,
    size: Dp = 68.dp,
    backdrop: GlassBackdrop? = null,
    enabled: Boolean = true,
    toggled: Boolean? = null,
) {
    val t = AppTheme.template
    val c = t.colors
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed && enabled, 0.94f)
    val inner = Modifier.size(size)
    val iconSize = if (size >= 68.dp) 28.dp else 24.dp
    Box(
        modifier = modifier
            .size(maxOf(size, 48.dp))
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                alpha = if (enabled) 1f else DISABLED_ALPHA
            }
            .clip(CircleShape)
            .then(
                if (toggled != null) {
                    Modifier.toggleable(value = toggled, interactionSource = interaction, indication = null, enabled = enabled, role = Role.Switch, onValueChange = { onClick() })
                } else {
                    Modifier.clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
                },
            )
            .semantics { this.contentDescription = contentDescription },
        contentAlignment = Alignment.Center,
    ) {
        when (kind) {
            CallButtonKind.Secondary -> GlassBox(CircleShape, GlassStyle.callButton(), inner, backdrop) {
                Icon(icon, contentDescription = null, tint = c.onCallBtn, modifier = Modifier.size(iconSize))
            }
            CallButtonKind.Toggled -> Box(inner.background(c.callBtnOnFill, CircleShape), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = c.onCallBtnOn, modifier = Modifier.size(iconSize))
            }
            CallButtonKind.End -> Box(inner.background(c.callEnd, CircleShape), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = c.onCallEnd, modifier = Modifier.size(iconSize))
            }
            CallButtonKind.Accept -> Box(inner.background(t.paints.callAccept, CircleShape), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = c.onCallAccept, modifier = Modifier.size(iconSize))
            }
        }
    }
}

private const val DISABLED_ALPHA = 0.4f
