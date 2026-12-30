@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.settings

import app.core.feature.card.UnitChoice
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.auth.brandPlural
import app.core.i18n.AppLanguage
import app.core.i18n.AppLocales
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.City
import app.core.model.NotificationPrefs
import app.core.model.NotificationPrefsPatch
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.model.TravelUpdate
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppTextField
import app.core.ui.components.ChipRow
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.CityList
import app.core.ui.components.HelperLine
import app.core.ui.components.RowEnd
import app.core.ui.components.SettingsRow
import app.core.ui.components.SheetBody
import app.core.ui.components.SheetChoiceRow
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.withContext
import java.time.Instant

// The sheets Settings' rows open: a title and plain rows on the sheet, nothing to explain them.

/** «زبان»: «زبان گوشی» (follow the phone) and each language in its own name, one radio group; a pick applies at once. */
@Composable
internal fun LanguageSheet(chosen: AppLanguage?, onDismiss: () -> Unit, onChoose: (AppLanguage?) -> Unit) {
    val options: List<Pair<AppLanguage?, String>> =
        listOf<Pair<AppLanguage?, String>>(null to brandString(R.string.language_phone)) +
            AppLocales.offered.map { it to brandString(it.nameRes()) }
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_language)) {
            Column(Modifier.fillMaxWidth().selectableGroup()) {
                options.forEachIndexed { index, (language, name) ->
                    SheetChoiceRow(name, selected = language == chosen, onClick = { onChoose(language) }, divider = index < options.lastIndex)
                }
            }
        }
    }
}

/** «واحدها»: automatic (the country's), kilometres and centimetres, or miles and feet; kept on this phone. */
@Composable
internal fun UnitsSheet(chosen: UnitChoice, onDismiss: () -> Unit, onChoose: (UnitChoice) -> Unit) {
    val options = listOf(
        UnitChoice.Auto to R.string.units_auto,
        UnitChoice.Metric to R.string.units_metric,
        UnitChoice.Imperial to R.string.units_imperial,
    )
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_units)) {
            Column(Modifier.fillMaxWidth().selectableGroup()) {
                options.forEachIndexed { index, (choice, label) ->
                    SheetChoiceRow(brandString(label), selected = choice == chosen, onClick = { onChoose(choice) }, divider = index < options.lastIndex)
                }
            }
        }
    }
}

/** The Units row's value: the choice in a word. */
internal fun unitsValue(choice: UnitChoice): Int = when (choice) {
    UnitChoice.Auto -> R.string.settings_units_auto
    UnitChoice.Metric -> R.string.settings_units_km
    UnitChoice.Imperial -> R.string.settings_units_mi
}

/**
 * «اعلان‌ها»: one switch per kind (new matches, likes, messages, calls;
 * sign-up asked about them in two groups), then «پیشنهادها» with its line:
 * the marketing consent, off until the person turns it on here (sign-up
 * never asks it), then whether names and message text show in a
 * notification (off: generic texts, the lock screen included). Until the
 * account's own values are read ([loaded]) the switches cannot be moved.
 */
@Composable
internal fun NotificationsSheet(
    prefs: NotificationPrefs?,
    loaded: Boolean,
    onDismiss: () -> Unit,
    onOffers: (Boolean) -> Unit = {},
    onChange: (NotificationPrefsPatch) -> Unit,
) {
    val p = prefs ?: NotificationPrefs()
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_notifications)) {
            val kinds = listOf(
                R.string.settings_notify_matches to RowEnd.Switch(p.matches) { onChange(NotificationPrefsPatch(matches = it)) },
                R.string.settings_notify_likes to RowEnd.Switch(p.likes) { onChange(NotificationPrefsPatch(likes = it)) },
                R.string.settings_notify_messages to RowEnd.Switch(p.messages) { onChange(NotificationPrefsPatch(messages = it)) },
                R.string.settings_notify_calls to RowEnd.Switch(p.calls) { onChange(NotificationPrefsPatch(calls = it)) },
            )
            kinds.forEachIndexed { index, (label, end) ->
                SettingsRow(brandString(label), end = end, divider = index > 0, minHeight = SettingsLayout.row, enabled = loaded)
            }
            SettingsRow(
                brandString(R.string.settings_notifications_offers),
                subtitle = brandString(R.string.push_channel_offers_about),
                end = RowEnd.Switch(p.offers, onOffers),
                divider = true,
                minHeight = SettingsLayout.row,
                enabled = loaded,
            )
            SettingsRow(
                brandString(R.string.settings_notify_previews),
                subtitle = brandString(R.string.settings_notify_previews_about),
                end = RowEnd.Switch(p.previews) { onChange(NotificationPrefsPatch(previews = it)) },
                divider = true,
                minHeight = SettingsLayout.row,
                enabled = loaded,
            )
        }
    }
}

/**
 * «حریم خصوصی و ایمنی»: incognito (a plan feature: without it the switch
 * opens the plans), then what others see, each said the same way (on means
 * shown): the age, the distance, being online; then pausing the profile
 * (snooze: nobody is shown it, the conversations go on); last, the people
 * blocked (a page of its own, [onBlocked]) and the account's status
 * (warnings and restrictions with their appeals, [onStanding]). Until the
 * account's own values are read ([loaded]) the switches cannot be moved.
 */
@Composable
internal fun PrivacySheet(
    settings: Settings?,
    loaded: Boolean,
    incognitoIncluded: Boolean,
    onDismiss: () -> Unit,
    onBlocked: (() -> Unit)? = null,
    onStanding: (() -> Unit)? = null,
    onChange: (SettingsPatch) -> Unit,
) {
    val s = settings ?: Settings()
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_privacy)) {
            SettingsRow(
                brandString(R.string.settings_incognito),
                end = RowEnd.Switch(incognitoIncluded && s.incognito) { onChange(SettingsPatch(incognito = it)) },
                minHeight = SettingsLayout.row,
                enabled = loaded,
            )
            // The server keeps "hide"; the switches say "show".
            SettingsRow(brandString(R.string.settings_show_age), end = RowEnd.Switch(!s.hideAge) { onChange(SettingsPatch(hideAge = !it)) }, divider = true, minHeight = SettingsLayout.row, enabled = loaded)
            SettingsRow(brandString(R.string.settings_show_distance), end = RowEnd.Switch(!s.hideDistance) { onChange(SettingsPatch(hideDistance = !it)) }, divider = true, minHeight = SettingsLayout.row, enabled = loaded)
            SettingsRow(brandString(R.string.settings_show_online), end = RowEnd.Switch(s.showOnline) { onChange(SettingsPatch(showOnline = it)) }, divider = true, minHeight = SettingsLayout.row, enabled = loaded)
            SettingsRow(
                brandString(R.string.settings_show_birthday),
                subtitle = brandString(R.string.settings_show_birthday_about),
                end = RowEnd.Switch(s.showBirthday) { onChange(SettingsPatch(showBirthday = it)) },
                divider = true,
                minHeight = SettingsLayout.row,
                enabled = loaded,
            )
            SettingsRow(
                brandString(R.string.settings_snooze),
                subtitle = brandString(R.string.settings_snooze_about),
                end = RowEnd.Switch(s.snoozed) { onChange(SettingsPatch(snoozed = it)) },
                divider = true,
                minHeight = SettingsLayout.row,
                enabled = loaded,
            )
            if (onBlocked != null) SettingsRow(brandString(R.string.blocked_title), divider = true, minHeight = SettingsLayout.row, onClick = onBlocked)
            if (onStanding != null) SettingsRow(brandString(R.string.standing_title), divider = true, minHeight = SettingsLayout.row, onClick = onStanding)
        }
    }
}

/**
 * «موقعیت»: the home city, then the two ways to change it («از جای من
 * استفاده کن», the phone's position; «انتخاب شهر», a city from the list,
 * once a week), then travel: a trip under way (its city, the day it ends,
 * «پایان سفر») or «سفر به یه شهر دیگه». The rows that write wait while a
 * write is out. [until] writes the day a trip ends.
 */
@Composable
internal fun LocationSheet(
    place: PlaceUi,
    until: (Instant) -> String,
    onDismiss: () -> Unit,
    onUseLocation: () -> Unit,
    onPickCity: () -> Unit,
    onTravel: () -> Unit,
    onEndTravel: () -> Unit,
) {
    val location = place.location
    val travel = location?.travel
    val idle = !place.busy && !place.locating
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_location), body = brandString(R.string.onboarding_location_body)) {
            SettingsRow(
                brandString(R.string.settings_location_home),
                value = location?.city?.name ?: brandString(R.string.settings_location_none),
                end = RowEnd.None,
                minHeight = SettingsLayout.row,
            )
            SettingsRow(
                brandString(R.string.onboarding_location_use),
                subtitle = if (place.locating) brandString(R.string.settings_location_finding) else null,
                end = RowEnd.None,
                divider = true,
                minHeight = SettingsLayout.row,
                enabled = idle,
                onClick = onUseLocation,
            )
            SettingsRow(
                brandString(R.string.settings_location_pick),
                subtitle = brandString(R.string.settings_location_pick_hint),
                divider = true,
                minHeight = SettingsLayout.row,
                enabled = idle,
                onClick = onPickCity,
            )
            if (travel != null) {
                SettingsRow(
                    brandString(R.string.settings_travel_now, travel.city.name),
                    subtitle = travel.until?.let { brandString(R.string.settings_travel_until, until(it)) },
                    end = RowEnd.None,
                    divider = true,
                    minHeight = SettingsLayout.row,
                )
                SettingsRow(brandString(R.string.settings_travel_end), end = RowEnd.None, divider = true, minHeight = SettingsLayout.row, enabled = idle, onClick = onEndTravel)
            } else {
                SettingsRow(
                    brandString(R.string.settings_travel_start),
                    subtitle = brandString(R.string.settings_travel_hint),
                    divider = true,
                    minHeight = SettingsLayout.row,
                    enabled = idle,
                    onClick = onTravel,
                )
            }
        }
    }
}

/**
 * The city list of «موقعیت»: a search field and the cities it finds; a tap
 * keeps one. For the home ([travel] false) the line under the title says a
 * city picked by hand changes once a week (or that the phone could not
 * tell); for a trip, its length comes first (1, 3, 7 or 14 days, a week
 * chosen), and [onPick] gets it.
 */
@Composable
internal fun PlaceCitySheet(place: PlaceUi, travel: Boolean, onDismiss: () -> Unit, onSearch: (String) -> Unit, onPick: (City, Int) -> Unit) {
    val t = AppTheme.template
    val language = screenLanguage()
    var days by rememberSaveable { mutableIntStateOf(TravelUpdate.DEFAULT_DAYS) }
    val body = when {
        travel -> R.string.settings_travel_body
        place.unavailable -> R.string.onboarding_location_unavailable
        else -> R.string.settings_location_pick_hint
    }
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(if (travel) R.string.settings_travel_title else R.string.onboarding_location_city_title), body = brandString(body)) {
            if (travel) {
                Text(brandString(R.string.settings_travel_days), style = t.type.bodySm, color = t.colors.text2, modifier = Modifier.semantics { heading() })
                ChipRow(Modifier.padding(top = PlaceLayout.chipsTop), group = true) {
                    PlaceSettings.TRIP_DAYS.forEach { d ->
                        ChoiceChip(
                            brandPlural(R.plurals.settings_travel_days_value, d, Numerals.format(d, language)),
                            selected = d == days,
                            onClick = { days = d },
                            kind = ChoiceKind.Single,
                        )
                    }
                }
                Spacer(Modifier.height(PlaceLayout.fieldTop))
            }
            AppTextField(
                value = place.query,
                onValueChange = onSearch,
                placeholder = brandString(R.string.onboarding_location_city_label),
                clearable = true,
            )
            val error = place.searchError
            when {
                error != null -> HelperLine(brandString(error), Modifier.padding(top = PlaceLayout.lineTop), error = true)
                place.query.trim().length >= 2 && !place.searching && place.results.isEmpty() ->
                    HelperLine(brandString(R.string.onboarding_location_no_city), Modifier.padding(top = PlaceLayout.lineTop))
            }
            CityList(place.results, enabled = !place.busy, Modifier.padding(top = PlaceLayout.lineTop)) { city -> onPick(city, days) }
        }
    }
}

private object PlaceLayout {
    val chipsTop = 8.dp
    val fieldTop = 16.dp
    val lineTop = 8.dp
}

/**
 * «حساب»: «شماره‌ی موبایل» (the number this phone knows, when [onPhone] is
 * given), «حساب گوگل» (Play build: connected or not, when [onGoogle] is
 * given; [google] null while unread), a copy of the account's data, and
 * signing out on every device.
 */
@Composable
internal fun AccountSheet(
    exporting: Boolean,
    onDismiss: () -> Unit,
    onExport: () -> Unit,
    onSignOutEverywhere: () -> Unit,
    phone: String? = null,
    onPhone: (() -> Unit)? = null,
    google: Boolean? = null,
    onGoogle: (() -> Unit)? = null,
    /** What the last Google action came to; shown here because the sheet covers the screen's snackbar. */
    googleNote: String? = null,
    /** The devices the account is signed in on; no row without it. */
    onDevices: (() -> Unit)? = null,
) {
    val language = screenLanguage()
    val t = AppTheme.template
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_account)) {
            if (onPhone != null) {
                SettingsRow(brandString(R.string.settings_phone), value = phone?.let { signInLabel(it, language) }, minHeight = SettingsLayout.row, onClick = onPhone)
            }
            if (onGoogle != null) {
                SettingsRow(
                    brandString(R.string.settings_google),
                    value = google?.let { brandString(if (it) R.string.settings_google_on else R.string.settings_google_off) },
                    divider = onPhone != null,
                    minHeight = SettingsLayout.row,
                    onClick = onGoogle,
                )
                if (googleNote != null) {
                    Text(
                        googleNote,
                        style = t.type.bodySm,
                        color = t.colors.text2,
                        modifier = Modifier
                            .padding(bottom = SettingsLayout.noteBottom)
                            .semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
            }
            SettingsRow(brandString(R.string.settings_export), divider = onPhone != null || onGoogle != null, minHeight = SettingsLayout.row, onClick = if (exporting) null else onExport)
            if (onDevices != null) SettingsRow(brandString(R.string.devices_title), divider = true, minHeight = SettingsLayout.row, onClick = onDevices)
            SettingsRow(brandString(R.string.settings_sign_out_all), end = RowEnd.None, divider = true, minHeight = SettingsLayout.row, onClick = onSignOutEverywhere)
        }
    }
}

/**
 * «کمک و پشتیبانی»: «سؤال‌های رایج», «پیام به پشتیبانی» (the requests, with the dot while an
 * answer is unseen), «گزارش‌هایم» (the reports this account filed), the
 * safety page, write to us (the support address, when there is one), rate
 * us, look for an update.
 */
@Composable
internal fun HelpSheet(
    supportEmail: String,
    onDismiss: () -> Unit,
    onEmail: (String) -> Unit,
    onRate: () -> Unit,
    onUpdates: () -> Unit,
    supportUnread: Boolean = false,
    onSupport: () -> Unit = {},
    /** The safety page (emergency numbers, date check-ins); no row without it. */
    onSafety: (() -> Unit)? = null,
    /** The reports this account filed; no row without it. */
    onReports: (() -> Unit)? = null,
    /** The common questions; no row without it. */
    onQuestions: (() -> Unit)? = null,
) {
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_help)) {
            if (onQuestions != null) {
                SettingsRow(brandString(R.string.help_title), minHeight = SettingsLayout.row, onClick = onQuestions)
            }
            SettingsRow(
                brandString(R.string.settings_support_contact),
                divider = onQuestions != null,
                minHeight = SettingsLayout.row,
                dot = if (supportUnread) brandString(R.string.support_unread) else null,
                onClick = onSupport,
            )
            if (onReports != null) {
                SettingsRow(brandString(R.string.my_reports_title), divider = true, minHeight = SettingsLayout.row, onClick = onReports)
            }
            if (onSafety != null) {
                SettingsRow(brandString(R.string.safety_title), divider = true, minHeight = SettingsLayout.row, onClick = onSafety)
            }
            if (supportEmail.isNotBlank()) {
                SettingsRow(brandString(R.string.settings_support_email), value = "\u2066$supportEmail\u2069", divider = true, minHeight = SettingsLayout.row, onClick = { onEmail(supportEmail) })
            }
            SettingsRow(brandString(R.string.settings_rate), divider = true, minHeight = SettingsLayout.row, onClick = onRate)
            SettingsRow(brandString(R.string.settings_updates), divider = true, minHeight = SettingsLayout.row, onClick = onUpdates)
        }
    }
}

/** «قوانین و حریم خصوصی»: the terms of use, the privacy policy, our rules (each on the website) and the open-source licences. */
@Composable
internal fun LegalSheet(
    termsUrl: String,
    privacyUrl: String,
    guidelinesUrl: String,
    onDismiss: () -> Unit,
    onOpen: (String) -> Unit,
    onLicences: () -> Unit,
) {
    val links = listOfNotNull(
        termsUrl.takeIf { it.isNotBlank() }?.let { R.string.settings_terms to it },
        privacyUrl.takeIf { it.isNotBlank() }?.let { R.string.settings_privacy_policy to it },
        guidelinesUrl.takeIf { it.isNotBlank() }?.let { R.string.onboarding_rules_title to it },
    )
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_legal)) {
            links.forEachIndexed { index, (label, url) ->
                SettingsRow(brandString(label), divider = index > 0, minHeight = SettingsLayout.row, onClick = { onOpen(url) })
            }
            SettingsRow(brandString(R.string.settings_licences), divider = links.isNotEmpty(), minHeight = SettingsLayout.row, onClick = onLicences)
        }
    }
}

/**
 * «مجوزهای متن‌باز»: each bundled font with its licence text (the brand's
 * two fonts; a commercial font's licence is empty and not listed) and where
 * the poems come from. The
 * files are read off the main thread when the sheet opens. The licences are
 * English: laid out left to right in every language, their hard-wrapped
 * lines joined into paragraphs and their dashed rules drawn as hairlines.
 */
@Composable
internal fun LicencesSheet(onDismiss: () -> Unit) {
    val t = AppTheme.template
    val resources = LocalResources.current
    val io = LocalIoDispatcher.current
    val texts by produceState<List<Pair<String, List<LicenceBlock>>>?>(null, resources) {
        val names = listOf(
            resources.brandString(R.string.licences_font, resources.getString(R.string.brand_font_fa_name)) to R.raw.license_brand_fa,
            resources.brandString(R.string.licences_font, resources.getString(R.string.brand_font_latin_name)) to R.raw.license_brand_latin,
            resources.brandString(R.string.licences_poems) to R.raw.license_poems,
            resources.brandString(R.string.licences_poem_font) to R.raw.license_poem_font,
        )
        value = withContext(io) {
            names.map { (name, raw) -> name to resources.openRawResource(raw).bufferedReader().use { it.readText() } }
                .filter { (_, text) -> text.isNotBlank() }
                .map { (name, text) -> name to licenceBlocks(text) }
        }
    }
    val height = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_licences), scrollable = false) {
            Column(Modifier.fillMaxWidth().heightIn(max = height * LICENCES_HEIGHT).verticalScroll(rememberScrollState())) {
                texts.orEmpty().forEachIndexed { index, (name, blocks) ->
                    Text(
                        name,
                        style = t.type.bodyStrong,
                        color = t.colors.text,
                        modifier = Modifier.padding(top = if (index == 0) 0.dp else LicenceLayout.fontGap).semantics { heading() },
                    )
                    blocks.forEach { block ->
                        when (block) {
                            is LicenceBlock.Paragraph -> LicenceText(block.text, Modifier.padding(top = LicenceLayout.paragraphGap))
                            LicenceBlock.Rule -> HorizontalDivider(Modifier.padding(top = LicenceLayout.paragraphGap), thickness = 1.dp, color = t.colors.line)
                        }
                    }
                }
            }
        }
    }
}

/** A piece of a licence as the sheet draws it. */
internal sealed interface LicenceBlock {
    data class Paragraph(val text: String) : LicenceBlock

    /** A line of dashes in the file: a hairline. */
    data object Rule : LicenceBlock
}

/**
 * A licence file as paragraphs: blank lines split them, the lines inside one
 * are joined with spaces (the files are wrapped for a terminal), a heading in
 * capitals keeps its own line, and a line of dashes or equals signs becomes a
 * [LicenceBlock.Rule].
 */
internal fun licenceBlocks(raw: String): List<LicenceBlock> {
    val blocks = mutableListOf<LicenceBlock>()
    val lines = mutableListOf<String>()
    fun flush() {
        if (lines.isEmpty()) return
        val text = buildString {
            lines.forEachIndexed { i, line ->
                if (i > 0) append(if (isHeading(lines[i - 1])) '\n' else ' ')
                append(line)
            }
        }
        blocks += LicenceBlock.Paragraph(text)
        lines.clear()
    }
    raw.replace("\r\n", "\n").lines().forEach { rawLine ->
        val line = rawLine.trim()
        when {
            line.isEmpty() -> flush()
            line.length >= RULE_MIN && line.all { it == '-' || it == '=' } -> {
                flush()
                if (blocks.lastOrNull() != LicenceBlock.Rule) blocks += LicenceBlock.Rule
            }
            else -> lines += line
        }
    }
    flush()
    return blocks
}

/** A short line in capitals ("PREAMBLE", "PERMISSION & CONDITIONS"): a heading over its paragraph. */
private fun isHeading(line: String): Boolean = line.any { it.isLetter() } && line.none { it.isLowerCase() } && line.length <= HEADING_MAX

/** A licence's own text: English, so in the Latin face, left to right and starting at the left whatever the screen's language. */
@Composable
internal fun LicenceText(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Text(
            text,
            style = t.type.bodySm.copy(textDirection = TextDirection.Ltr, fontFamily = t.type.fontLat),
            color = t.colors.text2,
            modifier = modifier.fillMaxWidth(),
        )
    }
}

private const val LICENCES_HEIGHT = 0.7f
private const val RULE_MIN = 3
private const val HEADING_MAX = 40

private object LicenceLayout {
    val fontGap = 20.dp
    val paragraphGap = 8.dp
}
