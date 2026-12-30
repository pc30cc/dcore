@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.safety

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import app.core.R
import app.core.feature.chat.rememberChatClock
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppTextField
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.LocalRowReach
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PrimaryButton
import app.core.ui.components.QuietAction
import app.core.ui.components.QuietActions
import app.core.ui.components.RowEnd
import app.core.ui.components.SectionLabel
import app.core.ui.components.SegmentedControl
import app.core.ui.components.SettingsRow
import app.core.ui.components.SheetBody
import app.core.ui.components.reaching
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import java.time.Duration
import java.time.Instant
import java.time.ZoneId

/**
 * A chat's «ایمنی قرار»: when and where the date is, shared with a friend
 * through the person's own apps (never with [name], never with us), and,
 * if wanted, a check-in on this phone some hours after it starts. Once the
 * place is written, the words the friend will read are shown as they go.
 */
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
    var day by rememberSaveable { mutableIntStateOf(first.dayOffset) }
    var timeIndex by rememberSaveable { mutableIntStateOf(DatePlan.TIMES.indexOf(first.time).coerceAtLeast(0)) }
    var place by rememberSaveable { mutableStateOf("") }
    var checkIn by rememberSaveable { mutableStateOf(true) }
    var checkInHours by rememberSaveable { mutableLongStateOf(DatePlan.DEFAULT_CHECK_IN.toHours()) }
    val notificationsOn = remember { NotificationManagerCompat.from(context).areNotificationsEnabled() }
    val plan = DatePlan(day, DatePlan.TIMES[timeIndex], place.trim(), if (checkIn) Duration.ofHours(checkInHours) else null)
    val starts = plan.startsAt(today, zone)
    val checkInAt = plan.checkInAt(today, zone, Instant.now())
    val dayText = dayWord(clock, today.plusDays(day.toLong()), today)
    val text = buildString {
        append(brandString(R.string.safety_share_text, name, dayText, clock.time(starts), plan.place))
        if (checkInAt != null) append("\n").append(brandString(R.string.safety_share_checkin, clock.time(checkInAt)))
    }
    val still = LocalReducedMotion.current
    AppBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(DATE_PLAN_TAG)) {
        SheetBody(title = brandString(R.string.safety_plan_title), body = brandString(R.string.safety_plan_intro, name), scrollable = false) {
            val close = LocalSheetClose.current
            Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                SectionLabel(brandString(R.string.safety_plan_day), Modifier.padding(bottom = PlanLayout.label))
                Choices(rememberScrollState()) {
                    for (offset in 0 until DatePlan.DAYS) {
                        ChoiceChip(
                            label = dayWord(clock, today.plusDays(offset.toLong()), today),
                            selected = offset == day,
                            onClick = { day = offset },
                            kind = ChoiceKind.Single,
                        )
                    }
                }
                SectionLabel(brandString(R.string.safety_plan_time), Modifier.padding(top = PlanLayout.section, bottom = PlanLayout.label))
                val times = rememberScrollState()
                Choices(times) {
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
                    modifier = Modifier.padding(top = PlanLayout.section).testTag(DATE_PLACE_TAG),
                )
                SettingsRow(
                    title = brandString(R.string.safety_checkin_switch),
                    subtitle = brandString(if (notificationsOn) R.string.safety_checkin_hint else R.string.safety_checkin_notifications_off),
                    end = RowEnd.Switch(checkIn) { checkIn = it },
                    icon = AppIcons.Clock,
                    tint = t.tints.mint,
                    modifier = Modifier.padding(top = Space.sm).testTag(DATE_CHECKIN_TAG),
                )
                Unfold(checkIn, still) {
                    SegmentedControl(
                        options = DatePlan.CHECK_IN_HOURS.map { brandString(R.string.safety_checkin_hours, Numerals.format(it, language)) },
                        selected = DatePlan.CHECK_IN_HOURS.indexOf(checkInHours).coerceAtLeast(0),
                        onSelect = { checkInHours = DatePlan.CHECK_IN_HOURS[it] },
                        modifier = Modifier.padding(top = Space.sm),
                    )
                }
                Unfold(plan.place.isNotEmpty(), still) { Preview(text, Modifier.padding(top = PlanLayout.section)) }
                QuietActions(Modifier.padding(top = Space.md)) {
                    QuietAction(brandString(R.string.safety_emergency), { close(onEmergency) }, icon = AppIcons.Phone)
                }
            }
            PrimaryButton(
                brandString(R.string.safety_plan_share),
                { onShare(text, checkInAt) },
                enabled = plan.place.isNotEmpty(),
                modifier = Modifier.padding(top = PlanLayout.button).testTag(DATE_SHARE_TAG),
            )
        }
    }
}

/** A row of chips that scrolls from one edge of the sheet to the other. */
@Composable
private fun Choices(state: ScrollState, content: @Composable () -> Unit) {
    val reach = LocalRowReach.current
    Row(
        Modifier.reaching(reach).fillMaxWidth().horizontalScroll(state).padding(horizontal = reach).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(Space.sm),
    ) { content() }
}

/** [content] while it is wanted, opening and closing in its place. */
@Composable
private fun Unfold(shown: Boolean, still: Boolean, content: @Composable () -> Unit) {
    AnimatedVisibility(
        visible = shown,
        enter = if (still) fadeIn(tween(Motion.REDUCED_MS)) else expandVertically(tween(Motion.MEDIUM_MS, easing = Motion.EmphasizedDecelerate)) + fadeIn(tween(Motion.MEDIUM_MS)),
        exit = if (still) fadeOut(tween(Motion.REDUCED_MS)) else shrinkVertically(tween(Motion.SHORT_MS, easing = Motion.Standard)) + fadeOut(tween(Motion.SHORT_MS)),
    ) { content() }
}

/** What the friend gets, word for word. */
@Composable
private fun Preview(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Column(
        modifier
            .fillMaxWidth()
            .background(t.colors.surface2, RoundedCornerShape(t.radii.card))
            .padding(Space.lg)
            .semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Space.xs),
    ) {
        Text(brandString(R.string.safety_plan_preview), style = t.type.captionStrong, color = t.colors.text3)
        Text(text, style = t.type.bodySm.copy(textDirection = TextDirection.Content), color = t.colors.text2)
    }
}

internal const val DATE_PLAN_TAG = "safety.plan"
internal const val DATE_PLACE_TAG = "safety.plan.place"
internal const val DATE_CHECKIN_TAG = "safety.plan.checkin"
internal const val DATE_SHARE_TAG = "safety.plan.share"

private object PlanLayout {
    val label = 6.dp
    val section = 16.dp
    val button = 14.dp
}
