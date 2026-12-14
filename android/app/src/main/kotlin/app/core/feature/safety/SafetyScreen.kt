package app.core.feature.safety

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.chat.rememberChatClock
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.EmergencyKind
import app.core.model.EmergencyNumber
import app.core.model.Id
import app.core.ui.components.AppBarTitle
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppTextField
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.PrimaryButton
import app.core.ui.components.PushedAppBar
import app.core.ui.components.RowEnd
import app.core.ui.components.SectionLabel
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.components.TextAction
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * The safety page: the emergency numbers of the country the phone is in
 * (each opens the dialer, which needs no permission and still asks the
 * person to press call), the date check-ins waiting on this phone, and a
 * few plain tips.
 */
@Composable
fun SafetyRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val config by graph.config.config.collectAsStateWithLifecycle()
    val checkIns by graph.safetyCheckIns.list.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    LaunchedEffect(graph) { graph.safetyCheckIns.load() }
    val numbers = remember(config?.safety) { EmergencyNumbers.forCountry(config?.safety, deviceCountry(context)) }
    SafetyScreen(
        numbers = numbers,
        checkIns = checkIns,
        onBack = onBack,
        onDial = { number -> runCatching { context.startActivity(Intent(Intent.ACTION_DIAL, "tel:${number.number}".toUri())) } },
        onCancelCheckIn = { id -> scope.launch { graph.safetyCheckIns.cancel(id) } },
    )
}

@Composable
fun SafetyScreen(
    numbers: List<EmergencyNumber>,
    checkIns: List<CheckIn>,
    onBack: () -> Unit,
    onDial: (EmergencyNumber) -> Unit,
    onCancelCheckIn: (Id) -> Unit,
) {
    val t = AppTheme.template
    val language = screenLanguage()
    val clock = rememberChatClock()
    val today = remember { LocalDate.now() }
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    Column(Modifier.fillMaxSize().background(t.colors.bg).testTag(SAFETY_SCREEN_TAG)) {
        PushedAppBar(onBack = onBack) { AppBarTitle(brandString(R.string.safety_title)) }
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(start = Space.gutter, end = Space.gutter, top = Space.md, bottom = bottom + Space.xl),
            verticalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            Text(brandString(R.string.safety_emergency_intro), style = t.type.body, color = t.colors.text2)
            SectionLabel(brandString(R.string.safety_emergency))
            SettingsGroup {
                numbers.forEachIndexed { index, number ->
                    SettingsRow(
                        title = brandString(emergencyLabel(number.kind)),
                        value = "\u2066${Numerals.digits(number.number, language)}\u2069",
                        divider = index > 0,
                        modifier = Modifier.testTag(EMERGENCY_ROW_TAG + number.number),
                        onClick = { onDial(number) },
                    )
                }
            }
            if (checkIns.isNotEmpty()) {
                SectionLabel(brandString(R.string.safety_checkins))
                SettingsGroup {
                    checkIns.sortedBy { it.atMillis }.forEachIndexed { index, checkIn ->
                        val at = Instant.ofEpochMilli(checkIn.atMillis)
                        SettingsRow(
                            title = brandString(R.string.safety_checkin_with, checkIn.name),
                            subtitle = brandString(R.string.safety_checkin_at, dayWord(clock, clock.date(at), today), clock.time(at)),
                            value = brandString(R.string.safety_checkin_cancel),
                            divider = index > 0,
                            ownWords = true,
                            onClick = { onCancelCheckIn(checkIn.conversationId) },
                        )
                    }
                }
            }
            SectionLabel(brandString(R.string.safety_tips))
            for (tip in TIPS) {
                Text("• " + brandString(tip), style = t.type.body, color = t.colors.text2)
            }
        }
    }
}

/**
 * A chat's «ایمنی قرار»: when and where the date is, shared with a friend
 * through the person's own apps (never with [name], never with us), and,
 * if wanted, a check-in on this phone some hours after it starts.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DatePlanSheet(
    name: String,
    onShare: (text: String, checkInAt: Instant?) -> Unit,
    onEmergency: () -> Unit,
    onDismiss: () -> Unit,
) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    val language = screenLanguage()
    val context = LocalContext.current
    val zone = remember { ZoneId.systemDefault() }
    val now = remember { Instant.now() }
    val today = remember { now.atZone(zone).toLocalDate() }
    val first = remember { DatePlan.default(now, zone) }
    var day by rememberSaveable { mutableStateOf(first.dayOffset) }
    var timeIndex by rememberSaveable { mutableStateOf(DatePlan.TIMES.indexOf(first.time).coerceAtLeast(0)) }
    var place by rememberSaveable { mutableStateOf("") }
    var checkIn by rememberSaveable { mutableStateOf(true) }
    var checkInHours by rememberSaveable { mutableStateOf(DatePlan.DEFAULT_CHECK_IN.toHours()) }
    val notificationsOn = remember { NotificationManagerCompat.from(context).areNotificationsEnabled() }
    val plan = DatePlan(day, DatePlan.TIMES[timeIndex], place.trim(), if (checkIn) Duration.ofHours(checkInHours) else null)
    val starts = plan.startsAt(today, zone)
    val checkInAt = plan.checkInAt(today, zone, Instant.now())
    val dayText = dayWord(clock, today.plusDays(day.toLong()), today)
    val text = buildString {
        append(brandString(R.string.safety_share_text, name, dayText, clock.time(starts), plan.place))
        if (checkInAt != null) append("\n").append(brandString(R.string.safety_share_checkin, clock.time(checkInAt)))
    }
    AppBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(DATE_PLAN_TAG)) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = Space.gutter),
            verticalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            Text(brandString(R.string.safety_plan_title), style = t.type.h3, color = t.colors.text)
            Text(brandString(R.string.safety_plan_intro, name), style = t.type.bodySm, color = t.colors.text2)
            SectionLabel(brandString(R.string.safety_plan_day))
            ChipRow {
                for (offset in 0 until DatePlan.DAYS) {
                    ChoiceChip(
                        label = dayWord(clock, today.plusDays(offset.toLong()), today),
                        selected = offset == day,
                        onClick = { day = offset },
                        kind = ChoiceKind.Single,
                    )
                }
            }
            SectionLabel(brandString(R.string.safety_plan_time))
            val times = rememberScrollState()
            ChipRow(times) {
                DatePlan.TIMES.forEachIndexed { index, time ->
                    ChoiceChip(
                        label = clock.time(today.atTime(time).atZone(zone).toInstant()),
                        selected = index == timeIndex,
                        onClick = { timeIndex = index },
                        kind = ChoiceKind.Single,
                    )
                }
            }
            // The chosen time in view at first (the row starts at midnight).
            LaunchedEffect(times.maxValue) {
                if (times.maxValue > 0) times.scrollTo((times.maxValue * timeIndex / DatePlan.TIMES.size).coerceAtMost(times.maxValue))
            }
            AppTextField(
                value = place,
                onValueChange = { place = it.take(DatePlan.PLACE_MAX) },
                label = brandString(R.string.safety_plan_place),
                placeholder = brandString(R.string.safety_plan_place_hint),
                modifier = Modifier.testTag(DATE_PLACE_TAG),
            )
            SettingsRow(
                title = brandString(R.string.safety_checkin_switch),
                subtitle = brandString(if (notificationsOn) R.string.safety_checkin_hint else R.string.safety_checkin_notifications_off),
                end = RowEnd.Switch(checkIn) { checkIn = it },
                modifier = Modifier.testTag(DATE_CHECKIN_TAG),
            )
            if (checkIn) {
                ChipRow {
                    for (hours in DatePlan.CHECK_IN_HOURS) {
                        ChoiceChip(
                            label = brandString(R.string.safety_checkin_hours, Numerals.format(hours, language)),
                            selected = hours == checkInHours,
                            onClick = { checkInHours = hours },
                            kind = ChoiceKind.Single,
                        )
                    }
                }
            }
            PrimaryButton(
                brandString(R.string.safety_plan_share),
                { onShare(text, checkInAt) },
                enabled = plan.place.isNotEmpty(),
                modifier = Modifier.testTag(DATE_SHARE_TAG),
            )
            TextAction(brandString(R.string.safety_emergency), onEmergency, modifier = Modifier.padding(bottom = Space.sm))
        }
    }
}

@Composable
private fun ChipRow(state: androidx.compose.foundation.ScrollState = rememberScrollState(), content: @Composable () -> Unit) {
    Row(
        Modifier.fillMaxWidth().horizontalScroll(state).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) { content() }
}

/** «امروز», «فردا», else the weekday and the date («جمعه ۲۲ آذر»), for the chips and the shared text. */
@Composable
internal fun dayWord(clock: app.core.feature.chat.ChatClockText, date: LocalDate, today: LocalDate): String = when (date) {
    today -> brandString(R.string.chat_day_today)
    today.plusDays(1) -> brandString(R.string.safety_day_tomorrow)
    else -> "${clock.weekday(date)} ${clock.shortDay(date)}"
}

private fun emergencyLabel(kind: EmergencyKind): Int = when (kind) {
    EmergencyKind.Police -> R.string.safety_kind_police
    EmergencyKind.Ambulance -> R.string.safety_kind_ambulance
    EmergencyKind.Fire -> R.string.safety_kind_fire
    EmergencyKind.Helpline -> R.string.safety_kind_helpline
    EmergencyKind.Emergency, EmergencyKind.Unknown -> R.string.safety_kind_emergency
}

private val TIPS = listOf(R.string.safety_tip_public, R.string.safety_tip_friend, R.string.safety_tip_money, R.string.safety_tip_leave)

internal const val SAFETY_SCREEN_TAG = "safety.screen"
internal const val EMERGENCY_ROW_TAG = "safety.number."
internal const val DATE_PLAN_TAG = "safety.plan"
internal const val DATE_PLACE_TAG = "safety.plan.place"
internal const val DATE_CHECKIN_TAG = "safety.plan.checkin"
internal const val DATE_SHARE_TAG = "safety.plan.share"
