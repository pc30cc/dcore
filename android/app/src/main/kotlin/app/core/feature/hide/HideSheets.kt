package app.core.feature.hide

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.brand.LocalMarket
import app.core.feature.auth.CountryFlag
import app.core.feature.auth.CountryPickerSheet
import app.core.feature.auth.PhoneNumbers
import app.core.feature.auth.PhoneVisualTransformation
import app.core.feature.onboarding.easesHeight
import app.core.feature.support.PageNote
import app.core.i18n.Digits
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppTextField
import app.core.ui.components.HelperLine
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PhoneField
import app.core.ui.components.SettingsRow
import app.core.ui.components.SheetBody
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.delay
import java.time.Instant

/**
 * «کی تو رو نبینه؟»: the number, and what the person calls whoever has it.
 * What is wrong with the number stands at the number, before anything is
 * sent where the phone can tell. The sheet may be closed while a number is on
 * its way: the list goes on with it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WriteSheet(form: HideForm, pause: HidePause?, now: Instant, steps: HideSteps) {
    AppBottomSheet(onDismissRequest = steps::closed, modifier = Modifier.testTag(HIDE_SHEET_TAG)) {
        val close = LocalSheetClose.current
        LaunchedEffect(form.done) { if (form.done) close {} }
        val language = screenLanguage()
        val haptics = rememberHaptics()
        val oneCountry = LocalMarket.current.only != null
        var picking by rememberSaveable { mutableStateOf(false) }
        val home = remember { form.country }
        val number = remember { FocusRequester() }
        val name = remember { FocusRequester() }
        LaunchedEffect(Unit) {
            // The keyboard comes up under a sheet that stands.
            delay(Motion.LONG_MS.toLong())
            runCatching { number.requestFocus() }
        }
        // What closes the sheet is said by the page, and not here on the way out.
        val refusal = form.refusal.takeUnless { form.done }
        LaunchedEffect(refusal) { if (refusal != null && form.open) haptics(Touch.Refuse) }

        val read = HideNumbers.read(form.number, form.country, oneCountry)
        val wrong = read is HideNumber.Wrong && PhoneNumbers.national(form.number).length >= WRONG_FROM
        val why = refusal ?: HideRefusal.Number.takeIf { wrong }
        val said = why?.let { saidOf(it, pause, now, Digits.localize(form.country.example, language)).line }
        // What holds for every number is no mistake of this one's, and is not said as one.
        val calm = why?.forAll == true
        SheetBody(
            title = brandString(R.string.hide_sheet_title),
            action = brandString(R.string.hide_sheet_action),
            onAction = steps::send,
            actionEnabled = read is HideNumber.Whole && pause == null && why?.ofNumber != true,
            actionLoading = form.busy,
        ) {
            Column(Modifier.fillMaxWidth().easesHeight().padding(top = Space.sm), verticalArrangement = Arrangement.spacedBy(SheetLayout.gap)) {
                PhoneField(
                    value = form.number,
                    onValueChange = steps::numberChanged,
                    dialCode = if (oneCountry) null else Digits.localize("+${form.country.dialCode}", language),
                    onCountryClick = { picking = true },
                    flag = { CountryFlag(form.country) },
                    placeholder = if (oneCountry) Digits.localize(home.example, language) else null,
                    contentDescription = brandString(R.string.auth_phone_label),
                    helper = brandString(if (form.instead) R.string.hide_error_contact else R.string.hide_sheet_number_line),
                    error = said.takeUnless { calm },
                    // A number that is right is not framed for a connection that is gone.
                    errorFrame = why?.ofNumber == true,
                    visualTransformation = PhoneVisualTransformation(form.country, language),
                    imeAction = ImeAction.Next,
                    keyboardActions = KeyboardActions(onNext = { runCatching { name.requestFocus() } }),
                    fieldModifier = Modifier.focusRequester(number).testTag(HIDE_NUMBER_TAG),
                )
                AppTextField(
                    value = form.name,
                    onValueChange = steps::nameChanged,
                    placeholder = brandString(R.string.hide_sheet_name),
                    helper = brandString(R.string.hide_sheet_name_line),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { steps.send() }),
                    modifier = Modifier.focusRequester(name).testTag(HIDE_NAME_TAG),
                )
                if (said != null && calm) PageNote(said, AppIcons.Clock, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
            }
        }
        if (picking) {
            CountryPickerSheet(
                selected = form.country,
                home = home,
                language = language,
                onPick = {
                    steps.countryChanged(it)
                    picking = false
                },
                onDismiss = { picking = false },
            )
        }
    }
}

/** The two ways to add somebody, where there is no room for them on the page itself (sign-up). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WaysSheet(onContacts: () -> Unit, onWrite: () -> Unit, onDismiss: () -> Unit) {
    val tints = AppTheme.template.tints
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        SheetBody(title = brandString(R.string.hide_sheet_title)) {
            SettingsRow(
                brandString(R.string.hide_contacts),
                subtitle = brandString(R.string.hide_contacts_line),
                icon = HideIcons.Contacts,
                tint = tints.violet,
                minHeight = SheetLayout.way,
                onClick = { close(onContacts) },
            )
            SettingsRow(
                brandString(R.string.hide_write),
                subtitle = brandString(R.string.hide_write_line),
                icon = HideIcons.Keys,
                tint = tints.sky,
                divider = true,
                minHeight = SheetLayout.way,
                onClick = { close(onWrite) },
            )
            // Said here too, before anybody relies on it: in sign-up nothing else on the way says it.
            HelperLine(brandString(R.string.hide_limit), Modifier.padding(top = Space.md))
        }
    }
}

internal const val HIDE_SHEET_TAG = "hide.sheet"
internal const val HIDE_NUMBER_TAG = "hide.sheet.number"
internal const val HIDE_NAME_TAG = "hide.sheet.name"

/** Digits from which a number that cannot become one is said to be wrong, as at sign-in. */
private const val WRONG_FROM = 4

private object SheetLayout {
    val gap = 14.dp
    val way = 68.dp
}
