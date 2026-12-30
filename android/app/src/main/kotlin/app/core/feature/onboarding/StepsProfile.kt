package app.core.feature.onboarding

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.Distances
import app.core.feature.card.LocalDistanceUnit
import app.core.feature.card.heightFact
import app.core.i18n.AppLanguage
import app.core.i18n.Digits
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.FieldDef
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppSlider
import app.core.ui.components.AppTextField
import app.core.ui.components.ChipRow
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.PrimaryButton
import app.core.ui.components.SheetBody
import app.core.ui.components.overhangingTarget
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import kotlin.math.roundToInt

/**
 * The catalogue's fields, each a section split by hairlines: the label with
 * the value at its end, then a slider (numbers: the height in
 * «سانتی‌متر»/cm, nothing while not set) or chips (44 dp, a check when
 * chosen); a short text is a row with its value and a chevron, opening a
 * sheet. A field kept off the profile says so under its label. Optional
 * unless a field is required: «رد شو» at the top.
 */
@Composable
fun FieldsStep(state: OnboardingUiState, model: OnboardingViewModel, chrome: StepChrome) {
    val fields = model.offeredFields()
    val language = screenLanguage()
    // The field whose sheet is open, by id (kept across a configuration change).
    var writing by rememberSaveable { mutableStateOf<Int?>(null) }
    OnboardingPage(
        chrome = chrome,
        title = brandString(R.string.onboarding_fields_title),
        opening = StepOpening(brandString(R.string.onboarding_fields_kicker), R.drawable.signup_about),
        onSkip = if (fields.none { it.required }) ({ model.submitFields(skip = true) }) else null,
        error = stepErrorText(state.error),
        actions = { PrimaryButton(brandString(R.string.onboarding_continue), { model.submitFields() }, enabled = model.fieldsComplete(), loading = state.busy) },
    ) {
        Gap(OnboardingLayout.sectionsTop)
        fields.forEachIndexed { index, field ->
            val answer = state.fields[field.id] ?: FieldAnswer()
            FieldSection(
                field = field,
                answer = answer,
                first = index == 0,
                last = index == fields.lastIndex,
                language = language,
                onChange = { model.fieldChanged(field.id, it) },
                onOpen = { writing = field.id },
            )
        }
    }
    val field = writing?.let { id -> fields.firstOrNull { it.id == id } }
    if (field != null) {
        TextFieldSheet(field, state.fields[field.id]?.text.orEmpty(), onDone = { text ->
            model.fieldChanged(field.id, (state.fields[field.id] ?: FieldAnswer()).copy(text = text))
            writing = null
        }, onDismiss = { writing = null })
    }
}

private const val TEXT_MAX = 60

@Composable
private fun FieldSection(
    field: FieldDef,
    answer: FieldAnswer,
    first: Boolean,
    last: Boolean,
    language: AppLanguage,
    onChange: (FieldAnswer) -> Unit,
    onOpen: () -> Unit,
) {
    val t = AppTheme.template
    Column(
        Modifier
            .fillMaxWidth()
            .padding(
                top = if (first) FieldLayout.firstTop else FieldLayout.padY,
                bottom = when (field.kind) {
                    "number" -> FieldLayout.sliderBottom
                    "single", "multi" -> FieldLayout.chipsBottom
                    else -> FieldLayout.padY
                },
            ),
    ) {
        when (field.kind) {
            "number" -> {
                val min = field.min ?: 0
                val max = (field.max ?: (min + 100)).coerceAtLeast(min + 1)
                val value = answer.number
                val shown = value?.let { numberText(field, it, language) }
                FieldHeader(
                    field,
                    shown,
                    Modifier.padding(bottom = FieldLayout.sliderTop),
                    onClear = if (value != null) ({ onChange(answer.copy(number = null)) }) else null,
                )
                AppSlider(
                    value = (value ?: (min + max) / 2).toFloat(),
                    onValueChange = { onChange(answer.copy(number = it.roundToInt())) },
                    valueRange = min.toFloat()..max.toFloat(),
                    filled = value != null,
                    modifier = Modifier.fillMaxWidth().semantics {
                        contentDescription = field.label
                        stateDescription = shown ?: ""
                    },
                )
            }
            "single", "multi" -> {
                val multi = field.kind == "multi"
                FieldHeader(field, null, Modifier.padding(bottom = FieldLayout.chipsTop), hint = choicesHint(field, language))
                // At the field's limit, only a chosen option can be tapped (to take it away).
                val full = multi && field.atChoiceLimit(answer.options)
                ChipRow(Modifier.fillMaxWidth(), group = !multi) {
                    field.options.forEach { option ->
                        val on = if (multi) option.id in answer.options else answer.option == option.id
                        ChoiceChip(option.label, on, kind = if (multi) ChoiceKind.Multi else ChoiceKind.Single, enabled = on || !full, onClick = {
                            onChange(
                                if (multi) {
                                    answer.copy(options = if (on) answer.options - option.id else answer.options + option.id)
                                } else {
                                    answer.copy(option = if (on) null else option.id)
                                },
                            )
                        })
                    }
                }
            }
            else -> TextFieldRow(field, answer.text, onOpen)
        }
    }
    if (!last) HorizontalDivider(thickness = FieldLayout.hairline, color = t.colors.line)
}

/**
 * A section's label (`--type-body-strong`), the private line under it when
 * the field is not shown, the value at the end; [onClear] (a number once
 * set) adds a clear button after the value, a 48 dp target over the row's
 * own height so the slider under it does not move.
 */
@Composable
private fun FieldHeader(field: FieldDef, value: String?, modifier: Modifier = Modifier, onClear: (() -> Unit)? = null, hint: String? = null) {
    val t = AppTheme.template
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(field.label, style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.semantics { heading() })
            if (field.isPrivate) Text(brandString(R.string.onboarding_fields_private), style = t.type.bodySm, color = t.colors.text3)
            if (hint != null) Text(hint, style = t.type.bodySm, color = t.colors.text3)
        }
        if (value != null) Text(value, style = t.type.bodySm, color = t.colors.text2)
        if (onClear != null) {
            val clear = brandString(R.string.onboarding_fields_clear, field.label)
            Box(
                Modifier
                    .overhangingTarget(onClear)
                    .widthIn(min = FieldLayout.clearTarget)
                    .semantics { contentDescription = clear },
                contentAlignment = Alignment.CenterEnd,
            ) {
                Icon(AppIcons.Close, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(FieldLayout.clearIcon))
            }
        }
    }
}

/** A short text answer as a row: the label (and the private line), the value or «انتخاب نشده», a chevron. */
@Composable
private fun TextFieldRow(field: FieldDef, text: String, onOpen: () -> Unit) {
    val t = AppTheme.template
    Row(
        Modifier.fillMaxWidth().heightIn(min = FieldLayout.textRow).clickable(role = Role.Button, onClick = onOpen),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(FieldLayout.rowGap),
    ) {
        Column(Modifier.weight(1f)) {
            Text(field.label, style = t.type.bodyStrong, color = t.colors.text)
            if (field.isPrivate) Text(brandString(R.string.onboarding_fields_private), style = t.type.bodySm, color = t.colors.text3)
        }
        Text(text.ifBlank { brandString(R.string.onboarding_fields_not_set) }, style = t.type.bodySm, color = t.colors.text2, maxLines = 1)
        Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(FieldLayout.chevron))
    }
}

/** The sheet a short text is written in: the field's label, the field, «ادامه». */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TextFieldSheet(field: FieldDef, text: String, onDone: (String) -> Unit, onDismiss: () -> Unit) {
    var value by rememberSaveable { mutableStateOf(text) }
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = field.label, action = brandString(R.string.onboarding_continue), onAction = { onDone(value.trim()) }) {
            AppTextField(value = value, onValueChange = { value = it }, maxLength = TEXT_MAX, placeholder = field.label)
        }
    }
}

/** «حداکثر ۲ تا انتخاب کن» under a multiple choice with a limit; null without one. */
@Composable
internal fun choicesHint(field: FieldDef, language: AppLanguage): String? {
    val max = field.maxChoices?.takeIf { field.kind == "multi" } ?: return null
    return brandString(R.string.fields_choose_up_to, Numerals.format(max, language))
}

/**
 * A number with its unit: a height in the screen's language («۱۷۸ سانتی‌متر», "178 cm"; where miles are shown
 * the feet and inches first, "5′ 10″ (178 cm)", since the picker moves by the centimetre), other units as the
 * catalogue names them.
 */
@Composable
internal fun numberText(field: FieldDef, value: Int, language: AppLanguage): String {
    val number = Numerals.format(value, language)
    val unit = field.unit?.trim()
    val distance = LocalDistanceUnit.current
    return when {
        unit.equals("cm", ignoreCase = true) || (unit.isNullOrEmpty() && field.key == "height") -> {
            val cm = brandString(R.string.onboarding_fields_height, number)
            if (Distances.miles(distance)) brandString(R.string.fields_height_both, heightFact(value, distance) { Numerals.format(it, language) }, cm) else cm
        }
        unit.isNullOrEmpty() -> number
        else -> "$number ${Digits.localize(unit, language)}"
    }
}

private object FieldLayout {
    val firstTop = 6.dp
    val padY = 16.dp
    /** Chips sit in 48 dp targets, 2 dp past what is drawn: 12 dp from the label and 16 dp to the hairline, as drawn. */
    val chipsTop = 10.dp
    val chipsBottom = 14.dp
    /** The slider's 48 dp target: its track sits 26 dp under the label and 30 dp over the hairline, as drawn. */
    val sliderTop = 2.dp
    val sliderBottom = 6.dp
    val textRow = 44.dp
    val rowGap = 12.dp
    val chevron = 20.dp
    val hairline = 1.dp
    val clearTarget = 48.dp
    val clearIcon = 18.dp
}
