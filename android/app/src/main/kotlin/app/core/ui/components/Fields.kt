package app.core.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.AppLanguage
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.insetShadow

/**
 * A field's frame: calm at rest, a soft fill (`--surface-2`) with nothing
 * around it. As it takes the focus a 2 dp `--primary-ring` comes in over its
 * edge, in error a 2 dp `--error` one.
 */
@Composable
fun Modifier.fieldFrame(radius: Dp, focused: Boolean, error: Boolean, clear: Boolean = false): Modifier {
    val t = AppTheme.template
    val ring = animateFloatAsState(
        if (focused || error) 1f else 0f,
        tween(if (LocalReducedMotion.current) 0 else Motion.SHORT_MS, easing = Motion.Standard),
        label = "field ring",
    )
    // [clear]: on a sheet of glass, glass itself.
    val fill = if (clear) t.colors.surfaceField.copy(alpha = 0.56f) else t.colors.surface2
    val edge = if (error) SolidColor(t.colors.error) else t.paints.primaryRing
    return drawBehind {
        drawRoundRect(fill, cornerRadius = CornerRadius(radius.toPx()))
        val shown = ring.value
        if (shown > 0f) {
            val line = 2.dp.toPx()
            drawRoundRect(
                edge,
                topLeft = Offset(line / 2f, line / 2f),
                size = Size(size.width - line, size.height - line),
                cornerRadius = CornerRadius((radius.toPx() - line / 2f).coerceAtLeast(0f)),
                alpha = shown,
                style = Stroke(line),
            )
        }
    }
}

/** A helper or error line under a field: `--type-body-sm`, `--text-3` (or `--error`); never an icon. */
@Composable
fun HelperLine(text: String, modifier: Modifier = Modifier, error: Boolean = false) {
    val t = AppTheme.template
    // An error is announced as it appears (a live region); a hint is read with its field.
    val live = if (error) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier
    Text(text, style = t.type.bodySm.evenLines(), color = if (error) t.colors.error else t.colors.text3, modifier = modifier.then(live))
}

/** The clear button inside a field: a 28 dp `--surface-3` disc with a 14 dp ✕, 48 dp to touch. */
@Composable
private fun ClearButton(onClick: () -> Unit) {
    val t = AppTheme.template
    val clear = brandString(R.string.ui_clear)
    Box(
        Modifier
            .size(48.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = clear },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(28.dp).background(t.colors.surface3, CircleShape), contentAlignment = Alignment.Center) {
            Icon(AppIcons.Close, contentDescription = null, tint = t.colors.text2, modifier = Modifier.size(14.dp))
        }
    }
}

/** From this share of its limit on, a field says how much is written. */
private const val NEAR_LIMIT = 0.8f

/**
 * How much of a field's [limit] is written («۱۸ / ۲۰»), once it is worth
 * knowing: near the limit, or over it (a text kept from an older, longer
 * limit), where it turns to `--error`.
 */
@Composable
private fun LimitCounter(written: Int, limit: Int, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val language = screenLanguage()
    val ms = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.SHORT_MS
    AnimatedVisibility(written >= limit * NEAR_LIMIT, modifier, enter = fadeIn(tween(ms)), exit = fadeOut(tween(ms))) {
        Text(Numerals.digits("$written / $limit", language), style = t.type.bodySm, color = if (written > limit) t.colors.error else t.colors.text3)
    }
}

/**
 * A text field: 60 dp, `--r-field`; its label above (`--type-section`,
 * `--text-2`); the value in `--type-field`, the placeholder in `--text-3`;
 * when [clearable], the clear button at the end; a helper or the error under
 * it, and near [maxLength] the count at their end (never where it is not
 * [counted]: a search). The caret is `--caret`.
 */
@Composable
fun AppTextField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    label: String? = null,
    placeholder: String? = null,
    helper: String? = null,
    error: String? = null,
    maxLength: Int? = null,
    clearable: Boolean = false,
    enabled: Boolean = true,
    singleLine: Boolean = true,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    interactionSource: MutableInteractionSource = remember { MutableInteractionSource() },
    /** On a sheet of glass: the field lets it through. */
    clear: Boolean = false,
    counted: Boolean = true,
    /** What the field is for, drawn at its start (a search's glass). */
    icon: ImageVector? = null,
) {
    val t = AppTheme.template
    val focused by interactionSource.collectIsFocusedAsState()
    val isError = error != null
    val textStyle = t.type.field.copy(color = t.colors.text).let { style ->
        if (keyboardOptions.keyboardType in DigitKeyboards) {
            style.ofDigits(LocalLayoutDirection.current)
        } else {
            style
        }
    }
    val description = label ?: placeholder
    var edited by remember { mutableStateOf(TextFieldValue(value, TextRange(value.length))) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (label != null) {
            Text(label, style = t.type.section, color = t.colors.text2)
        }
        BasicTextField(
            // A value set from outside (a suggestion picked, the field cleared) puts the caret at its end, with no
            // composition left over; what is typed keeps the keyboard's own selection and composition.
            value = if (edited.text == value) edited else TextFieldValue(value, TextRange(value.length)),
            onValueChange = { next ->
                val kept = if (maxLength != null) keepTyped(next.text, value, maxLength) else next.text
                edited = if (kept == next.text) next else TextFieldValue(kept, TextRange(kept.length))
                if (kept != value) onValueChange(kept)
            },
            enabled = enabled,
            singleLine = singleLine,
            textStyle = textStyle,
            cursorBrush = SolidColor(t.colors.caret),
            keyboardOptions = keyboardOptions,
            keyboardActions = keyboardActions,
            visualTransformation = visualTransformation,
            interactionSource = interactionSource,
            modifier = Modifier
                .fillMaxWidth()
                .semantics {
                    if (description != null) contentDescription = description
                    if (error != null) error(error)
                },
            decorationBox = { inner ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 60.dp)
                        .fieldFrame(t.radii.field, focused, isError, clear)
                        .padding(start = 18.dp, end = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (icon != null) {
                        Icon(
                            icon,
                            contentDescription = null,
                            tint = if (focused) t.colors.primary else t.colors.text3,
                            modifier = Modifier.padding(end = 12.dp).size(20.dp),
                        )
                    }
                    Box(Modifier.weight(1f).padding(vertical = 14.dp)) {
                        if (value.isEmpty() && placeholder != null) {
                            Text(
                                placeholder,
                                style = t.type.fieldPlaceholder,
                                color = if (clear) t.colors.text.copy(alpha = 0.72f) else t.colors.text3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        inner()
                    }
                    if (clearable && value.isNotEmpty() && enabled) ClearButton { onValueChange("") } else Spacer(Modifier.width(FIELD_END))
                }
            },
        )
        val under = error ?: helper
        val limit = maxLength.takeIf { counted }
        if (under != null || (limit != null && value.length >= limit * NEAR_LIMIT)) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (under != null) HelperLine(under, Modifier.weight(1f), error = isError) else Spacer(Modifier.weight(1f))
                if (limit != null) LimitCounter(value.length, limit)
            }
        }
    }
}

/** The room at the end of a field's row where no button is. */
private val FIELD_END = 12.dp

/** Over the first line of a text area, and under the last. */
private val AREA_PAD = 14.dp

/**
 * A text area (`.field.area`): at least [minHeight], the field's frame, the
 * text in `--type-body` from the top, the placeholder in `--text-3`, and near
 * [maxLength] the count («۴۲۰ / ۵۰۰») under the text at the end. However long
 * the text gets, the line that is written stays over the keyboard
 * ([GrowingField]). TalkBack reads it by its placeholder.
 */
@Composable
fun AppTextArea(
    value: String,
    onValueChange: (String) -> Unit,
    maxLength: Int,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    enabled: Boolean = true,
    minHeight: Dp = 120.dp,
    interactionSource: MutableInteractionSource = remember { MutableInteractionSource() },
) {
    val t = AppTheme.template
    val focused by interactionSource.collectIsFocusedAsState()
    GrowingField(
        value = value,
        onValueChange = { next -> onValueChange(keepTyped(next, value, maxLength)) },
        enabled = enabled,
        textStyle = t.type.body.copy(color = t.colors.text),
        cursorBrush = SolidColor(t.colors.caret),
        over = AREA_PAD,
        interactionSource = interactionSource,
        modifier = modifier
            .fillMaxWidth()
            .semantics { if (placeholder != null) contentDescription = placeholder },
        decorationBox = { inner ->
            Column(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = minHeight)
                    .fieldFrame(t.radii.field, focused, error = false)
                    .padding(horizontal = 18.dp, vertical = AREA_PAD),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(Modifier.fillMaxWidth()) {
                    if (value.isEmpty() && placeholder != null) Text(placeholder, style = t.type.body, color = t.colors.text3)
                    inner()
                }
                // Text written under an older, longer limit is kept whole; the count says it is over.
                LimitCounter(value.length, maxLength, Modifier.align(Alignment.End))
            }
        },
    )
}

/**
 * What a field keeps of an edit [next] of [current] under [limit]: typing or
 * pasting past the limit is cut at it, but text that is already longer (kept
 * from an older, larger limit) is never shortened by the field; it can only
 * be made shorter by the person.
 */
fun keepTyped(next: String, current: String, limit: Int): String = when {
    next.length <= limit -> next
    current.length <= limit -> next.take(limit)
    next.length <= current.length -> next
    else -> current
}

/** Digits read left to right («۰۹۱۲ ۳۴۵») and stay on the start side of a field on a page in [direction]. */
private fun TextStyle.ofDigits(direction: LayoutDirection): TextStyle =
    copy(textDirection = TextDirection.Ltr, textAlign = if (direction == LayoutDirection.Rtl) TextAlign.Right else TextAlign.Left)

/** Keyboards whose text is figures only: laid out left to right in every language. */
private val DigitKeyboards = setOf(KeyboardType.Phone, KeyboardType.Number, KeyboardType.NumberPassword, KeyboardType.Decimal)

/**
 * The phone number field: left to right inside a Persian page, the country
 * pill first (44 dp, `--r-sm`, `--surface-1`; a 48 dp target that opens the
 * country list), the digits in the reader's numerals («۹۱۲ ۳۴۵ ۶۷۸۹»
 * through [visualTransformation]), the clear button at the far right.
 * Without a [dialCode] (an app for one country) there is no pill: the number
 * as it is written at home, on the start side like any other field's words.
 * [errorFrame] draws the error border (by default whenever there is an
 * [error] line; off for an error about something other than the number);
 * [fieldModifier] reaches the text field itself (focus, autofill).
 */
@Composable
fun PhoneField(
    value: String,
    onValueChange: (String) -> Unit,
    dialCode: String?,
    onCountryClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    flag: @Composable () -> Unit = {},
    placeholder: String? = null,
    helper: String? = null,
    error: String? = null,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    imeAction: ImeAction = ImeAction.Done,
    errorFrame: Boolean = error != null,
    fieldModifier: Modifier = Modifier,
    interactionSource: MutableInteractionSource = remember { MutableInteractionSource() },
) {
    val t = AppTheme.template
    val focused by interactionSource.collectIsFocusedAsState()
    val direction = if (dialCode == null) LocalLayoutDirection.current else LayoutDirection.Ltr
    val textStyle = t.type.field.copy(color = t.colors.text).ofDigits(direction)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        CompositionLocalProvider(LocalLayoutDirection provides direction) {
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = true,
                textStyle = textStyle,
                cursorBrush = SolidColor(t.colors.caret),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone, imeAction = imeAction),
                keyboardActions = keyboardActions,
                visualTransformation = visualTransformation,
                interactionSource = interactionSource,
                modifier = fieldModifier.fillMaxWidth().semantics {
                    this.contentDescription = contentDescription
                    if (error != null) error(error)
                },
                decorationBox = { inner ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 60.dp)
                            .fieldFrame(t.radii.field, focused, errorFrame)
                            .padding(start = if (dialCode == null) 18.dp else 8.dp, end = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (dialCode != null) CountryPill(dialCode, onCountryClick, flag)
                        Box(Modifier.weight(1f).padding(start = if (dialCode == null) 0.dp else 12.dp, end = 4.dp)) {
                            if (value.isEmpty() && placeholder != null) {
                                Text(placeholder, style = t.type.fieldPlaceholder.ofDigits(direction), color = t.colors.text3, maxLines = 1, modifier = Modifier.fillMaxWidth())
                            }
                            inner()
                        }
                        if (value.isNotEmpty()) ClearButton { onValueChange("") }
                    }
                },
            )
        }
        when {
            error != null -> HelperLine(error, error = true)
            helper != null -> HelperLine(helper)
        }
    }
}

/** The number's calling code with its [flag]; a tap opens the countries. */
@Composable
private fun CountryPill(dialCode: String, onClick: () -> Unit, flag: @Composable () -> Unit) {
    val t = AppTheme.template
    val label = brandString(R.string.ui_country_code, dialCode)
    val pill = RoundedCornerShape(t.radii.sm)
    Box(
        Modifier
            .minimumInteractiveComponentSize()
            .heightIn(min = 48.dp)
            .clip(pill)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.height(44.dp).background(t.colors.surface1, pill).padding(start = 12.dp, end = 10.dp),
        ) {
            flag()
            Text(dialCode, style = t.type.labelSm, color = t.colors.text)
            Icon(AppIcons.ChevronDown, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(16.dp))
        }
    }
}

/** A flag of three horizontal bands (22 × 15, `--r-flag`), for the country pill. */
@Composable
fun BandFlag(top: Color, middle: Color, bottom: Color, modifier: Modifier = Modifier) {
    Column(modifier.size(22.dp, 15.dp).clip(RoundedCornerShape(AppTheme.template.radii.flag))) {
        Box(Modifier.fillMaxWidth().weight(1f).background(top))
        Box(Modifier.fillMaxWidth().weight(1f).background(middle))
        Box(Modifier.fillMaxWidth().weight(1f).background(bottom))
    }
}

/** How the code cells look. */
enum class OtpState { Normal, Error }

/** An empty code cell: `--surface-field` in a 1 dp `--field-line`, or the 2 dp ring of the one that is next, or of a wrong code. */
@Composable
private fun Modifier.cellFrame(shape: RoundedCornerShape, active: Boolean, error: Boolean): Modifier {
    val t = AppTheme.template
    return background(t.colors.surfaceField, shape).then(
        when {
            error -> Modifier.border(2.dp, t.colors.error, shape)
            active -> Modifier.border(2.dp, t.paints.primaryRing, shape)
            else -> Modifier.insetShadow(shape, t.shadows.fieldLine)
        },
    )
}

/**
 * The code's cells (50 × 62, `--r-md`, left to right in every language):
 * empty (`--field-line`), filled (`--otp-filled` added), the next one
 * active (a 2 dp `--primary-ring` border and the caret, no halo), or all in
 * `--error`. The digits are in [language]'s numerals.
 */
@Composable
fun OtpCells(
    code: String,
    length: Int,
    modifier: Modifier = Modifier,
    focused: Boolean = true,
    state: OtpState = OtpState.Normal,
    language: AppLanguage = screenLanguage(),
) {
    val t = AppTheme.template
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        BoxWithConstraints(modifier) {
            // 50 × 62 each, narrower (same proportions) when six do not fit.
            val gap = 10.dp
            val width = if (maxWidth == Dp.Infinity) 50.dp else minOf(50.dp, (maxWidth - gap * (length - 1)) / length)
            val shape = RoundedCornerShape(t.radii.md)
            // Centred in the row.
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap, Alignment.CenterHorizontally)) {
                for (i in 0 until length) {
                    val char = code.getOrNull(i)
                    val active = focused && state == OtpState.Normal && i == code.length
                    val error = state == OtpState.Error
                    val filled = char != null && !error
                    Box(
                        modifier = Modifier
                            .size(width, width * 1.24f)
                            .then(
                                if (filled) {
                                    // `--field-line` over `--otp-filled`: the hairline is drawn on top of the band.
                                    Modifier.background(t.colors.surfaceField, shape).insetShadow(shape, t.shadows.fieldLine + t.shadows.otpFilled)
                                } else {
                                    Modifier.cellFrame(shape, active, error)
                                },
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        when {
                            char != null -> Text(
                                Numerals.digits(char.toString(), language),
                                style = t.type.number,
                                color = if (error) t.colors.error else t.colors.text,
                                textAlign = TextAlign.Center,
                            )
                            active -> Box(Modifier.width(2.dp).height(26.dp).background(t.colors.caret, CircleShape))
                        }
                    }
                }
            }
        }
    }
}

