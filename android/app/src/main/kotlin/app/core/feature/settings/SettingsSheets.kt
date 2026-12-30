@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.settings

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.brand.LocalMarket
import app.core.feature.auth.brandPlural
import app.core.feature.card.UnitChoice
import app.core.feature.hide.HideEntry
import app.core.feature.places.PlaceSheet
import app.core.i18n.AppLanguage
import app.core.i18n.AppLocales
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.City
import app.core.model.LocationSource
import app.core.model.NotificationPrefs
import app.core.model.NotificationPrefsPatch
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.model.TravelUpdate
import app.core.places.ReadPlacesAhead
import app.core.places.Town
import app.core.push.PushChannels
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppTextField
import app.core.ui.components.ChipRow
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.CityList
import app.core.ui.components.HelperLine
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.RowEnd
import app.core.ui.components.SettingsRow
import app.core.ui.components.SheetBody
import app.core.ui.components.SheetChoiceRow
import app.core.ui.components.TemplatePicker
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import java.time.Instant

// The sheets Settings' rows open, all in one style: a title and rows on the sheet, each with its icon on a tile. What
// leads elsewhere, and a choice that is made once, closes the sheet with its own motion first ([LocalSheetClose]).

/** «قالب»: the templates as small pages of the app, and the switch that follows the phone; a pick is drawn at once, behind the sheet too. */
@Composable
internal fun TemplateSheet(choice: String, offered: List<String>, drawn: String, onDismiss: () -> Unit, onChoose: (String) -> Unit) {
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_template)) {
            TemplatePicker(choice = choice, offered = offered, drawn = drawn, onChoose = onChoose, modifier = Modifier.padding(top = SettingsLayout.pickerTop))
        }
    }
}

/** «زبان»: «زبان گوشی» (follow the phone) and each language in its own name, one radio group; a pick applies as the sheet closes. */
@Composable
internal fun LanguageSheet(chosen: AppLanguage?, onDismiss: () -> Unit, onChoose: (AppLanguage?) -> Unit) {
    val options: List<Pair<AppLanguage?, String>> =
        listOf<Pair<AppLanguage?, String>>(null to brandString(R.string.language_phone)) +
            AppLocales.offered.map { it to brandString(it.nameRes()) }
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        SheetBody(title = brandString(R.string.settings_language)) {
            Column(Modifier.fillMaxWidth().selectableGroup()) {
                options.forEachIndexed { index, (language, name) ->
                    SheetChoiceRow(name, selected = language == chosen, onClick = { close { onChoose(language) } }, divider = index < options.lastIndex)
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
        val close = LocalSheetClose.current
        SheetBody(title = brandString(R.string.settings_units)) {
            Column(Modifier.fillMaxWidth().selectableGroup()) {
                options.forEachIndexed { index, (choice, label) ->
                    SheetChoiceRow(brandString(label), selected = choice == chosen, onClick = { close { onChoose(choice) } }, divider = index < options.lastIndex)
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
 *
 * Over them the truth about this phone ([NewsTruth]): it keeps the app's
 * notifications away, all ([blocked]) or some, which their rows say too
 * ([onAllow] opens its own settings), Google's do not reach it, or they are
 * on. Where Google's do not, «همیشه خبرم کن» stands right under that;
 * elsewhere it is one more choice after the others. A phone that closes apps
 * by itself has the way to its guide last ([way]).
 */
@Composable
internal fun NotificationsSheet(
    prefs: NotificationPrefs?,
    loaded: Boolean,
    onDismiss: () -> Unit,
    onOffers: (Boolean) -> Unit = {},
    blocked: Boolean = false,
    onAllow: () -> Unit = {},
    way: NewsWay = NewsWay(),
    actions: NewsActions = NewsActions(),
    onChange: (NotificationPrefsPatch) -> Unit,
) {
    val p = prefs ?: NotificationPrefs()
    val tints = AppTheme.template.tints
    val kinds = mapOf(
        PushChannels.MATCHES to p.matches,
        PushChannels.LIKES to p.likes,
        PushChannels.MESSAGES to p.messages,
        PushChannels.CALLS to p.calls,
        PushChannels.OFFERS to p.offers,
    )
    // Wanted here, and turned off on the phone all the same.
    val off = if (blocked) emptySet() else way.off.filterTo(mutableSetOf()) { kinds[it] == true }
    val phone = if (blocked) OnThePhone.Blocked else if (off.isNotEmpty()) OnThePhone.SomeOff else OnThePhone.Shown
    fun about(channel: String, usual: Int? = null) = if (channel in off) R.string.news_off_here else usual
    // With the notifications off on the phone nothing could be shown: first things first.
    val offered = way.always != null && !blocked
    val remedy = offered && way.alone != null
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_notifications)) {
            NewsTruth(phone, way.alone, wanted = true in kinds.values, onAllow)
            if (remedy) AlwaysRows(way, actions, first = true)
            SwitchRow(R.string.settings_notify_matches, AppIcons.Sparkle, tints.violet, p.matches, loaded, first = !remedy, about = about(PushChannels.MATCHES)) { onChange(NotificationPrefsPatch(matches = it)) }
            SwitchRow(R.string.settings_notify_likes, AppIcons.HeartLine, tints.rose, p.likes, loaded, about = about(PushChannels.LIKES)) { onChange(NotificationPrefsPatch(likes = it)) }
            SwitchRow(R.string.settings_notify_messages, AppIcons.Chat, tints.sky, p.messages, loaded, about = about(PushChannels.MESSAGES)) { onChange(NotificationPrefsPatch(messages = it)) }
            SwitchRow(R.string.settings_notify_calls, AppIcons.Phone, tints.mint, p.calls, loaded, about = about(PushChannels.CALLS)) { onChange(NotificationPrefsPatch(calls = it)) }
            SwitchRow(R.string.settings_notifications_offers, PageIcons.Tag, tints.sand, p.offers, loaded, about = about(PushChannels.OFFERS, R.string.push_channel_offers_about), onChange = onOffers)
            SwitchRow(R.string.settings_notify_previews, AppIcons.Eye, tints.violet, p.previews, loaded, about = R.string.settings_notify_previews_about) {
                onChange(NotificationPrefsPatch(previews = it))
            }
            if (offered && !remedy) AlwaysRows(way, actions, first = false)
            if (!blocked) GuideRow(way, actions)
        }
    }
}

/** A switch with its icon, its name and at most one line [about] it; still until the account's own values are read ([loaded]). */
@Composable
private fun SwitchRow(
    @StringRes title: Int,
    icon: ImageVector,
    tint: Tint,
    on: Boolean,
    loaded: Boolean,
    first: Boolean = false,
    @StringRes about: Int? = null,
    onChange: (Boolean) -> Unit,
) = SettingsRow(
    brandString(title),
    subtitle = about?.let { brandString(it) },
    icon = icon,
    tint = tint,
    end = RowEnd.Switch(on, onChange),
    divider = !first,
    minHeight = SettingsLayout.row,
    enabled = loaded,
)

/**
 * «حریم خصوصی و ایمنی»: the invisible mode (a plan feature: without it the
 * switch opens the plans), then what others see, each said the same way (on means
 * shown): the age, the distance, being online; then pausing the profile
 * (snooze: nobody is shown it, the conversations go on); last, whom the
 * person is hidden from ([onHidden]), the people blocked (each a page of its
 * own, [onBlocked]) and the account's status
 * (warnings and restrictions with their appeals, [onStanding]). Until the
 * account's own values are read ([loaded]) the switches cannot be moved.
 */
@Composable
internal fun PrivacySheet(
    settings: Settings?,
    loaded: Boolean,
    incognitoIncluded: Boolean,
    onDismiss: () -> Unit,
    onHidden: (() -> Unit)? = null,
    onBlocked: (() -> Unit)? = null,
    onStanding: (() -> Unit)? = null,
    onChange: (SettingsPatch) -> Unit,
) {
    val s = settings ?: Settings()
    val tints = AppTheme.template.tints
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        SheetBody(title = brandString(R.string.settings_privacy)) {
            SwitchRow(R.string.settings_incognito, PageIcons.EyeOff, tints.violet, incognitoIncluded && s.incognito, loaded, first = true, about = R.string.settings_incognito_about) {
                onChange(SettingsPatch(incognito = it))
            }
            // The server keeps "hide"; the switches say "show".
            SwitchRow(R.string.settings_show_age, AppIcons.Person, tints.sky, !s.hideAge, loaded) { onChange(SettingsPatch(hideAge = !it)) }
            SwitchRow(R.string.settings_show_distance, AppIcons.Pin, tints.mint, !s.hideDistance, loaded) { onChange(SettingsPatch(hideDistance = !it)) }
            SwitchRow(R.string.settings_show_online, AppIcons.Clock, tints.sand, s.showOnline, loaded) { onChange(SettingsPatch(showOnline = it)) }
            SwitchRow(R.string.settings_show_birthday, PageIcons.Cake, tints.rose, s.showBirthday, loaded, about = R.string.settings_show_birthday_about) { onChange(SettingsPatch(showBirthday = it)) }
            SwitchRow(R.string.settings_snooze, PageIcons.Moon, tints.violet, s.snoozed, loaded, about = R.string.settings_snooze_about) { onChange(SettingsPatch(snoozed = it)) }
            if (onHidden != null) HideEntry { close(onHidden) }
            if (onBlocked != null) {
                SettingsRow(brandString(R.string.blocked_title), icon = PageIcons.Block, tint = tints.rose, divider = true, minHeight = SettingsLayout.row, onClick = { close(onBlocked) })
            }
            if (onStanding != null) {
                SettingsRow(brandString(R.string.standing_title), icon = AppIcons.Shield, tint = tints.sky, divider = true, minHeight = SettingsLayout.row, onClick = { close(onStanding) })
            }
        }
    }
}

/**
 * «موقعیت»: the home city, then the two ways to change it («از جای من
 * استفاده کن», the phone's position; «انتخاب شهر», a city from the list,
 * once a week), then travel: a trip under way (its city, the day it ends,
 * «پایان سفر») or «سفر به یه شهر دیگه». The rows that write wait while a
 * write is out. [until] writes the day a trip ends. When the phone could not
 * tell where it is ([byHand]), the list of cities takes the sheet's place.
 */
@Composable
internal fun LocationSheet(
    place: PlaceUi,
    byHand: Boolean,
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
    val tints = AppTheme.template.tints
    if (LocalMarket.current.iran) ReadPlacesAhead()
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        LaunchedEffect(byHand) { if (byHand) close(onPickCity) }
        SheetBody(title = brandString(R.string.settings_location), body = brandString(R.string.onboarding_location_body)) {
            SettingsRow(
                brandString(R.string.settings_location_home),
                icon = AppIcons.Home,
                tint = tints.violet,
                // Nothing is said about a home that is not read yet.
                value = location?.let { it.city?.name ?: brandString(R.string.settings_location_none) },
                subtitle = when (location?.source) {
                    LocationSource.Gps, LocationSource.Network -> brandString(R.string.settings_location_follows)
                    LocationSource.City -> brandString(R.string.settings_location_by_hand)
                    else -> null
                },
                end = RowEnd.None,
                minHeight = SettingsLayout.row,
            )
            SettingsRow(
                brandString(R.string.onboarding_location_use),
                icon = PageIcons.Target,
                tint = tints.mint,
                subtitle = if (place.locating) brandString(R.string.settings_location_finding) else null,
                end = RowEnd.None,
                divider = true,
                minHeight = SettingsLayout.row,
                enabled = idle,
                onClick = onUseLocation,
            )
            SettingsRow(
                brandString(R.string.settings_location_pick),
                icon = PageIcons.City,
                tint = tints.sky,
                subtitle = brandString(R.string.settings_location_pick_hint),
                divider = true,
                minHeight = SettingsLayout.row,
                enabled = idle,
                onClick = { close(onPickCity) },
            )
            if (travel != null) {
                SettingsRow(
                    brandString(R.string.settings_travel_now, travel.city.name),
                    icon = PageIcons.Suitcase,
                    tint = tints.sand,
                    subtitle = travel.until?.let { brandString(R.string.settings_travel_until, until(it)) },
                    end = RowEnd.None,
                    divider = true,
                    minHeight = SettingsLayout.row,
                )
                SettingsRow(
                    brandString(R.string.settings_travel_end),
                    icon = AppIcons.Close,
                    tint = tints.rose,
                    end = RowEnd.None,
                    divider = true,
                    minHeight = SettingsLayout.row,
                    enabled = idle,
                    onClick = onEndTravel,
                )
            } else {
                SettingsRow(
                    brandString(R.string.settings_travel_start),
                    icon = PageIcons.Suitcase,
                    tint = tints.sand,
                    subtitle = brandString(R.string.settings_travel_hint),
                    divider = true,
                    minHeight = SettingsLayout.row,
                    enabled = idle,
                    onClick = { close(onTravel) },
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
 * chosen), and [onPick] gets it. Once the city is [saved] the sheet leaves.
 * In an app for Iran the list is its provinces and cities ([PlaceSheet]).
 */
@Composable
internal fun PlaceCitySheet(place: PlaceUi, travel: Boolean, saved: Boolean, onDismiss: () -> Unit, onSearch: (String) -> Unit, onPick: (City, Int) -> Unit) {
    var days by rememberSaveable { mutableIntStateOf(TravelUpdate.DEFAULT_DAYS) }
    val title = brandString(if (travel) R.string.settings_travel_title else R.string.onboarding_location_city_title)
    val body = when {
        travel -> R.string.settings_travel_body
        place.outside -> R.string.places_outside
        place.unavailable -> R.string.onboarding_location_unavailable
        else -> R.string.settings_location_pick_hint
    }
    if (LocalMarket.current.iran) {
        var picked by rememberSaveable { mutableStateOf<String?>(null) }
        val stands = if (travel) place.location?.travel?.city else place.location?.city
        PlaceSheet(
            title = title,
            onDismiss = onDismiss,
            onTown = { town ->
                picked = town.code
                onPick(town.city, days)
            },
            body = brandString(body),
            chosen = stands?.id?.let(Town::codeOf),
            saving = picked.takeIf { place.busy },
            saved = saved,
            head = if (travel) ({ TripDays(days) { days = it } }) else null,
        )
        return
    }
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        LaunchedEffect(saved) { if (saved) close {} }
        SheetBody(title = title, body = brandString(body)) {
            if (travel) {
                TripDays(days) { days = it }
                Spacer(Modifier.height(PlaceLayout.fieldTop))
            }
            AppTextField(
                value = place.query,
                onValueChange = onSearch,
                placeholder = brandString(R.string.onboarding_location_city_label),
                clearable = true,
                icon = AppIcons.Search,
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

/** «چند روز؟»: how long a trip is. */
@Composable
private fun TripDays(days: Int, onDays: (Int) -> Unit) {
    val t = AppTheme.template
    val language = screenLanguage()
    Text(brandString(R.string.settings_travel_days), style = t.type.bodySm, color = t.colors.text2, modifier = Modifier.semantics { heading() })
    ChipRow(Modifier.padding(top = PlaceLayout.chipsTop), group = true) {
        PlaceSettings.TRIP_DAYS.forEach { d ->
            ChoiceChip(
                brandPlural(R.plurals.settings_travel_days_value, d, Numerals.format(d, language)),
                selected = d == days,
                onClick = { onDays(d) },
                kind = ChoiceKind.Single,
            )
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
        val close = LocalSheetClose.current
        SheetBody(title = brandString(R.string.settings_account)) {
            if (onPhone != null) {
                SettingsRow(
                    brandString(R.string.settings_phone),
                    icon = AppIcons.Phone,
                    tint = t.tints.mint,
                    value = phone?.let { signInLabel(it, language) },
                    wholeValue = true,
                    minHeight = SettingsLayout.row,
                    onClick = { close(onPhone) },
                )
            }
            if (onGoogle != null) {
                SettingsRow(
                    brandString(R.string.settings_google),
                    icon = AppIcons.Mail,
                    tint = t.tints.sky,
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
                            .padding(start = SettingsLayout.words, bottom = SettingsLayout.noteBottom)
                            .semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
            }
            SettingsRow(
                brandString(R.string.settings_export),
                icon = PageIcons.Download,
                tint = t.tints.violet,
                divider = onPhone != null || onGoogle != null,
                minHeight = SettingsLayout.row,
                enabled = !exporting,
                onClick = onExport,
            )
            if (onDevices != null) {
                SettingsRow(brandString(R.string.devices_title), icon = PageIcons.Phone, tint = t.tints.sand, divider = true, minHeight = SettingsLayout.row, onClick = { close(onDevices) })
            }
            SettingsRow(
                brandString(R.string.settings_sign_out_all),
                icon = AppIcons.SignOut,
                tint = Tint(t.colors.surface3, t.colors.text2),
                end = RowEnd.None,
                divider = true,
                minHeight = SettingsLayout.row,
                onClick = { close(onSignOutEverywhere) },
            )
        }
    }
}

/**
 * «کمک و پشتیبانی»: «سؤال‌های رایج», «پیام به پشتیبانی» (the requests, with the dot while an
 * answer is unseen), «گزارش‌هام» (the reports this account filed), the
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
    val tints = AppTheme.template.tints
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        SheetBody(title = brandString(R.string.settings_help)) {
            if (onQuestions != null) {
                SettingsRow(brandString(R.string.help_title), icon = PageIcons.Question, tint = tints.violet, minHeight = SettingsLayout.row, onClick = { close(onQuestions) })
            }
            SettingsRow(
                brandString(R.string.settings_support_contact),
                icon = AppIcons.Chat,
                tint = tints.sky,
                divider = onQuestions != null,
                minHeight = SettingsLayout.row,
                dot = if (supportUnread) brandString(R.string.support_unread) else null,
                onClick = { close(onSupport) },
            )
            if (onReports != null) {
                SettingsRow(brandString(R.string.my_reports_title), icon = PageIcons.Flag, tint = tints.rose, divider = true, minHeight = SettingsLayout.row, onClick = { close(onReports) })
            }
            if (onSafety != null) {
                SettingsRow(brandString(R.string.safety_title), icon = AppIcons.Shield, tint = tints.mint, divider = true, minHeight = SettingsLayout.row, onClick = { close(onSafety) })
            }
            if (supportEmail.isNotBlank()) {
                SettingsRow(
                    brandString(R.string.settings_support_email),
                    icon = AppIcons.Mail,
                    tint = tints.sand,
                    value = "\u2066$supportEmail\u2069",
                    wholeValue = true,
                    divider = true,
                    minHeight = SettingsLayout.row,
                    onClick = { close { onEmail(supportEmail) } },
                )
            }
            SettingsRow(brandString(R.string.settings_rate), icon = AppIcons.StarLine, tint = tints.sand, divider = true, minHeight = SettingsLayout.row, onClick = { close(onRate) })
            // What the store says about it is told on the page behind the sheet.
            SettingsRow(brandString(R.string.settings_updates), icon = AppIcons.Rotate, tint = tints.violet, divider = true, minHeight = SettingsLayout.row, onClick = { close(onUpdates) })
        }
    }
}

/** «قوانین و حریم خصوصی»: the terms of use, the privacy policy, our rules (each on the website) and the open-source licences; under them, while crash reports are kept ([crashReports]), what one holds. */
@Composable
internal fun LegalSheet(
    termsUrl: String,
    privacyUrl: String,
    guidelinesUrl: String,
    onDismiss: () -> Unit,
    onOpen: (String) -> Unit,
    onLicences: () -> Unit,
    crashReports: Boolean = false,
) {
    val tints = AppTheme.template.tints
    val links = listOf(
        LegalLink(R.string.settings_terms, termsUrl, PageIcons.Paper, tints.violet),
        LegalLink(R.string.settings_privacy_policy, privacyUrl, AppIcons.Lock, tints.mint),
        LegalLink(R.string.onboarding_rules_title, guidelinesUrl, AppIcons.People, tints.sky),
    ).filter { it.url.isNotBlank() }
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        SheetBody(title = brandString(R.string.settings_legal)) {
            links.forEachIndexed { index, link ->
                SettingsRow(brandString(link.title), icon = link.icon, tint = link.tint, divider = index > 0, minHeight = SettingsLayout.row, onClick = { onOpen(link.url) })
            }
            SettingsRow(
                brandString(R.string.settings_licences),
                icon = PageIcons.Code,
                tint = tints.sand,
                divider = links.isNotEmpty(),
                minHeight = SettingsLayout.row,
                onClick = { close(onLicences) },
            )
            if (crashReports) HelperLine(brandString(R.string.crash_privacy), Modifier.padding(top = Space.md))
        }
    }
}

/** A page of the rules on the website. */
private class LegalLink(@param:StringRes val title: Int, val url: String, val icon: ImageVector, val tint: Tint)
