package app.core.feature.hide

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalDensity
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.onboarding.OnboardingStep
import app.core.feature.onboarding.SignUpGuest
import app.core.feature.settings.SettingsLayout
import app.core.i18n.Numerals
import app.core.i18n.brandPlural
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.components.SettingsRow
import app.core.ui.theme.AppTheme

/** Whether there is such a list at all, as the server says now. Off, nothing of it is seen anywhere and nothing is asked for. */
@Composable
internal fun rememberHideOn(): Boolean {
    val config by LocalAppGraph.current.config.config.collectAsStateWithLifecycle()
    return config?.hiddenContacts?.enabled == true
}

/**
 * The way in, a row among the privacy settings: what it is for, and how many
 * are on the list. The list is read when the row comes into view, never when
 * the app starts.
 */
@Composable
fun HideEntry(onClick: () -> Unit) {
    if (!rememberHideOn()) return
    val hidden = LocalAppGraph.current.hiddenPeople
    LaunchedEffect(hidden) { hidden.open() }
    val list by hidden.list.collectAsStateWithLifecycle()
    HideEntryRow(list, onClick)
}

@Composable
internal fun HideEntryRow(list: HiddenList, onClick: () -> Unit) {
    val language = screenLanguage()
    val numbers = list.rows.size.takeIf { it > 0 }?.let { brandPlural(R.plurals.hide_numbers, it, Numerals.format(it, language)) }
    val large = LocalDensity.current.fontScale >= LARGE_TEXT
    SettingsRow(
        brandString(R.string.hide_title),
        subtitle = when {
            // A number that was not taken after the page was left is told here, where the way back to it is.
            list.words.any { it is HideWord.Refused } -> brandString(R.string.hide_entry_failed)
            large && numbers != null -> numbers
            else -> brandString(R.string.hide_entry_line)
        },
        value = numbers.takeUnless { large },
        icon = HideIcons.PersonOff,
        tint = AppTheme.template.tints.mint,
        divider = true,
        minHeight = SettingsLayout.row,
        onClick = onClick,
    )
}

/**
 * The offer as a page of sign-up, just before the first photo; null while
 * the list or the offer ([AppControls.HideSignUp]) is switched off. Switched
 * off while a number is on its way, it stays until what came of it was read.
 */
@Composable
fun rememberHideOffer(): SignUpGuest? {
    val offer = remember { SignUpGuest("hide", before = OnboardingStep.Photos) { done -> HideOfferStep(done) } }
    val on = rememberHideOn() && rememberControl(AppControls.HideSignUp)
    val list by LocalAppGraph.current.hiddenPeople.list.collectAsStateWithLifecycle()
    return offer.takeIf { on || list.coming.isNotEmpty() || list.words.isNotEmpty() }
}
