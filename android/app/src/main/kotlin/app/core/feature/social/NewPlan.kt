package app.core.feature.social

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.ChatClockText
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.safety.DatePlan
import app.core.feature.safety.dayWord
import app.core.i18n.brandPlural
import app.core.i18n.brandString
import app.core.model.PlanLimits
import app.core.model.PlanStatus
import app.core.model.SocialCard
import app.core.model.SocialConfig
import app.core.model.SocialPlan
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppTextField
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.IconButtonKind
import app.core.ui.components.LocalRowReach
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PrimaryButton
import app.core.ui.components.RollingNumber
import app.core.ui.components.SectionLabel
import app.core.ui.components.SheetTitle
import app.core.ui.components.SoftScroll
import app.core.ui.components.StepProgress
import app.core.ui.components.Unfolding
import app.core.ui.components.choiceFrame
import app.core.ui.components.reaching
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import kotlin.math.roundToInt

/**
 * A plan while it is being written, and how far: kept over a turn of the
 * phone and while its sheet is closed, until it is posted ([startOver]).
 */
@Stable
internal class PlanDraft(step: Int = 0, purpose: Int? = null, title: String = "", note: String = "", date: LocalDate? = null, time: LocalTime? = null, seats: Int = SEATS) {
    var step by mutableIntStateOf(step)
    var purpose by mutableStateOf(purpose)
    var title by mutableStateOf(title)
    var note by mutableStateOf(note)

    /** The day and the time; null until there is a day to offer ([settle]). */
    var date by mutableStateOf(date)
    var time by mutableStateOf(time)
    var seats by mutableIntStateOf(seats)

    val written: Boolean get() = purpose != null && title.isNotBlank()

    fun startsAt(zone: ZoneId): Instant? = date?.let { day -> time?.let { day.atTime(it).atZone(zone).toInstant() } }

    /** Offers a sensible start where none was chosen yet, or its day has gone by. */
    fun settle(now: LocalDateTime) {
        val day = date
        if (day != null && time != null && !day.isBefore(now.toLocalDate())) return
        val start = sensibleStart(now)
        date = start.toLocalDate()
        time = start.toLocalTime()
    }

    /** Another day: the time stays where it can, else the first one that day still has. */
    fun choose(day: LocalDate, times: List<LocalTime>) {
        date = day
        if (time !in times) time = times.firstOrNull { it >= (time ?: LocalTime.MIN) } ?: times.firstOrNull()
    }

    /** Back to its words, which somebody has to change. */
    fun rewrite() {
        step = STEP_WHAT
    }

    fun startOver(purpose: Int? = null) {
        step = STEP_WHAT
        this.purpose = purpose
        title = ""
        note = ""
        date = null
        time = null
        seats = SEATS
    }

    companion object {
        /** How many others a plan is for until its host says otherwise. */
        const val SEATS = 3

        val Saver = listSaver<PlanDraft, Any?>(
            save = { listOf(it.step, it.purpose, it.title, it.note, it.date?.toEpochDay(), it.time?.toSecondOfDay(), it.seats) },
            restore = {
                PlanDraft(
                    step = it[0] as Int,
                    purpose = it[1] as Int?,
                    title = it[2] as String,
                    note = it[3] as String,
                    date = (it[4] as Long?)?.let(LocalDate::ofEpochDay),
                    time = (it[5] as Int?)?.let { second -> LocalTime.ofSecondOfDay(second.toLong()) },
                    seats = it[6] as Int,
                )
            },
        )
    }
}

/** What a new plan starts from; with one purpose on offer there is nothing to choose. */
@Composable
internal fun rememberPlanDraft(social: SocialConfig): PlanDraft =
    rememberSaveable(saver = PlanDraft.Saver) { PlanDraft(purpose = social.purposes.singleOrNull()?.id) }

/** When somebody would really meet: two hours from now while that is in the day, from ten in a morning still early, else tomorrow at six in the evening. */
internal fun sensibleStart(now: LocalDateTime): LocalDateTime {
    val today = now.toLocalDate()
    val soon = today.atTime(now.hour, 0).plusHours(2)
    return when {
        now.hour < SOONEST_HOUR -> today.atTime(MORNING_HOUR, 0)
        soon.toLocalDate() == today && soon.hour <= LATEST_HOUR -> soon
        else -> today.plusDays(1).atTime(EVENING_HOUR, 0)
    }
}

private const val SOONEST_HOUR = 6
private const val MORNING_HOUR = 10
private const val EVENING_HOUR = 18
private const val LATEST_HOUR = 21

/**
 * A new plan in three light steps in one sheet: what it is, when and for how
 * many, and then the finished ticket to look at and post. Back goes a step
 * back before it closes the sheet. A text the server refused opens its step
 * again, with the reason under it ([refused]).
 */
@Composable
internal fun NewPlanSheet(
    social: SocialConfig,
    posting: Boolean,
    inTime: (Instant) -> Boolean,
    onPost: (purpose: Int, title: String, note: String, startsAt: Instant, capacity: Int) -> Unit,
    onDismiss: () -> Unit,
    refused: PlanField? = null,
    onEdit: () -> Unit = {},
    draft: PlanDraft = rememberPlanDraft(social),
    own: SocialCard? = null,
    /** The server took it: the sheet leaves. */
    posted: Boolean = false,
) {
    val zone = remember { ZoneId.systemDefault() }
    val now = rememberMinuteNow()
    val today = rememberToday(now)
    val days = remember(now) { (0 until PlanLimits.DAYS_AHEAD).map { today.plusDays(it.toLong()) }.filter { timesOn(it, zone, inTime).isNotEmpty() } }
    LaunchedEffect(today) { draft.settle(now.atZone(zone).toLocalDateTime()) }
    LaunchedEffect(refused) { if (refused != null) draft.rewrite() }
    // What it was for may have been taken off the panel's list since.
    LaunchedEffect(social.purposes) { if (social.purposes.none { it.id == draft.purpose }) draft.purpose = social.purposes.singleOrNull()?.id }
    val startsAt = draft.startsAt(zone)
    val onTime = startsAt != null && inTime(startsAt)
    PlansSheet(onDismiss, PLAN_NEW_SHEET_TAG, dismissible = !posting) {
        val close = LocalSheetClose.current
        val haptics = rememberHaptics()
        val focus = LocalFocusManager.current
        val still = LocalReducedMotion.current
        LaunchedEffect(posted) {
            if (!posted) return@LaunchedEffect
            haptics(Touch.Success)
            close {}
        }
        BackHandler(enabled = draft.step > STEP_WHAT && !posting) { draft.step-- }
        Column(Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, bottom = SheetLayout.bottom)) {
            StepTitle(draft.step, enabled = !posting) { draft.step-- }
            StepProgress(draft.step + 1, STEPS, Modifier.padding(top = Space.sm, bottom = NewPlanLayout.underSteps))
            SheetMiddle {
                AnimatedContent(draft.step, Modifier.fillMaxWidth(), transitionSpec = { turnPage(still) }, label = "step") { step ->
                    SoftScroll(AppTheme.template.colors.surfaceSheet, Modifier.fillMaxWidth(), reach = Space.gutter) {
                        when (step) {
                            STEP_WHAT -> What(social, draft, refused, onEdit)
                            STEP_WHEN -> WhenAndHowMany(draft, days, zone, today, inTime, onTime, own)
                            else -> Finished(draft, startsAt, social.purposes.firstOrNull { it.id == draft.purpose }?.label, own, today)
                        }
                    }
                }
            }
            val last = draft.step == STEP_LOOK
            PrimaryButton(
                brandString(if (last) R.string.social_plan_post else R.string.onboarding_continue),
                onClick = {
                    focus.clearFocus()
                    val purpose = draft.purpose
                    when {
                        !last -> draft.step++
                        // It took a while: the time it was for is no longer there to have.
                        !onTime -> draft.step = STEP_WHEN
                        purpose != null -> onPost(purpose, draft.title, draft.note, startsAt, draft.seats)
                    }
                },
                modifier = Modifier.padding(top = SheetLayout.actionTop).testTag(if (last) PLAN_POST_TAG else PLAN_NEXT_TAG),
                enabled = draft.written && (draft.step != STEP_WHEN || onTime),
                loading = posting,
            )
        }
    }
}

/** The times of [date] a plan may still start at. */
private fun timesOn(date: LocalDate, zone: ZoneId, inTime: (Instant) -> Boolean): List<LocalTime> =
    DatePlan.TIMES.filter { inTime(date.atTime(it).atZone(zone).toInstant()) }

/** The next step comes in from where reading goes on, and the one before from where it was left. */
private fun AnimatedContentTransitionScope<Int>.turnPage(still: Boolean): ContentTransform {
    if (still) return fadeIn(tween(Motion.REDUCED_MS)) togetherWith fadeOut(tween(Motion.REDUCED_MS))
    val on = targetState > initialState
    val towards = if (on) AnimatedContentTransitionScope.SlideDirection.Start else AnimatedContentTransitionScope.SlideDirection.End
    val enter = slideIntoContainer(towards, tween(Motion.LONG_MS, easing = Motion.EmphasizedDecelerate)) { it / TURN } + fadeIn(tween(Motion.MEDIUM_MS))
    val exit = slideOutOfContainer(towards, tween(Motion.MEDIUM_MS, easing = Motion.EmphasizedAccelerate)) { it / TURN } + fadeOut(tween(Motion.SHORT_MS))
    return enter togetherWith exit using SizeTransform(clip = false)
}

/** What this step asks, with the way to the one before. */
@Composable
private fun StepTitle(step: Int, enabled: Boolean, onBack: () -> Unit) {
    val title = when (step) {
        STEP_WHAT -> R.string.social_plan_purpose
        STEP_WHEN -> R.string.social_plan_when
        else -> R.string.social_plan_look
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        // Its arrow, not its 48 dp target, meets the sheet's edge.
        if (step > STEP_WHAT) AppIconButton(AppIcons.Back, brandString(R.string.action_back), onBack, Modifier.offset(x = -NewPlanLayout.backOut), enabled = enabled)
        SheetTitle(brandString(title), Modifier.weight(1f))
    }
}

/** What for, its title, and a word more for those who want it. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun What(social: SocialConfig, draft: PlanDraft, refused: PlanField?, onEdit: () -> Unit) {
    val t = AppTheme.template
    val contact = brandString(R.string.onboarding_error_text_contact)
    FlowRow(Modifier.fillMaxWidth().selectableGroup(), horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
        social.purposes.forEach { purpose ->
            PurposeChip(purpose.label, purposeIcon(purpose.id), t.purposeTint(purpose.id), draft.purpose == purpose.id, { draft.purpose = purpose.id }, role = Role.RadioButton)
        }
    }
    AppTextField(
        value = draft.title,
        onValueChange = {
            draft.title = it.replace('\n', ' ').take(PlanLimits.TITLE_MAX)
            onEdit()
        },
        label = brandString(R.string.social_plan_title_label),
        placeholder = brandString(R.string.social_plan_title_hint),
        error = contact.takeIf { refused == PlanField.Title },
        maxLength = PlanLimits.TITLE_MAX,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
        modifier = Modifier.padding(top = SheetLayout.part).testTag(PLAN_TITLE_TAG),
    )
    AppTextField(
        value = draft.note,
        onValueChange = {
            draft.note = it.take(PlanLimits.NOTE_MAX)
            onEdit()
        },
        label = brandString(R.string.social_plan_note_label),
        placeholder = brandString(R.string.social_plan_note_hint),
        error = contact.takeIf { refused == PlanField.Note },
        maxLength = PlanLimits.NOTE_MAX,
        singleLine = false,
        modifier = Modifier.padding(top = Space.lg).testTag(PLAN_NOTE_TAG),
    )
}

/** The days as small stubs of a ticket, the times of the chosen one, and how many others it is for. */
@Composable
private fun WhenAndHowMany(draft: PlanDraft, days: List<LocalDate>, zone: ZoneId, today: LocalDate, inTime: (Instant) -> Boolean, onTime: Boolean, own: SocialCard?) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    val times = remember(draft.date, days) { draft.date?.let { timesOn(it, zone, inTime) }.orEmpty() }
    SectionLabel(brandString(R.string.safety_plan_day), Modifier.padding(bottom = NewPlanLayout.label))
    Strip(days.indexOf(draft.date), days.size, Unit) {
        days.forEach { day -> DayChoice(clock, day, today, draft.date == day, Modifier.testTag(PLAN_DAY_TAG + day)) { draft.choose(day, timesOn(day, zone, inTime)) } }
    }
    SectionLabel(brandString(R.string.safety_plan_time), Modifier.padding(top = SheetLayout.part, bottom = NewPlanLayout.label))
    Strip(times.indexOf(draft.time), times.size, draft.date) {
        times.forEach { time ->
            ChoiceChip(clock.time((draft.date ?: today).atTime(time).atZone(zone).toInstant()), draft.time == time, { draft.time = time }, kind = ChoiceKind.Single)
        }
    }
    Unfolding(draft.time != null && !onTime) {
        Text(brandString(R.string.social_plan_time_invalid), style = t.type.bodySm, color = t.colors.error, modifier = Modifier.padding(top = Space.sm).semantics { liveRegion = LiveRegionMode.Polite })
    }
    HowMany(draft.seats, { draft.seats = it }, own, draft.purpose, Modifier.padding(top = SheetLayout.part))
}

/** A row from one edge of the sheet to the other, with the [chosen] of its [count] in the middle whenever it is a new row ([of]). */
@Composable
private fun Strip(chosen: Int, count: Int, of: Any?, content: @Composable () -> Unit) {
    val reach = LocalRowReach.current
    val state = rememberScrollState()
    LaunchedEffect(of, state.maxValue) {
        val all = state.maxValue
        if (chosen < 0 || all == 0 || all == Int.MAX_VALUE) return@LaunchedEffect
        val middle = (all + state.viewportSize) * (chosen + 0.5f) / count - state.viewportSize / 2f
        state.scrollTo(middle.roundToInt().coerceIn(0, all))
    }
    Row(
        Modifier.reaching(reach).fillMaxWidth().horizontalScroll(state).padding(horizontal = reach).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(Space.sm),
    ) { content() }
}

/** A day as the ticket's stub writes it: its name, its number large, its month. */
@Composable
private fun DayChoice(clock: ChatClockText, day: LocalDate, today: LocalDate, chosen: Boolean, modifier: Modifier = Modifier, onChoose: () -> Unit) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val block = dateBlock(clock, day, today)
    val spoken = dayWord(clock, day, today)
    val shape = RoundedCornerShape(t.radii.md)
    val on = animateFloatAsState(if (chosen) 1f else 0f, tween(if (LocalReducedMotion.current) 0 else Motion.SHORT_MS, easing = Motion.Standard), label = "day")
    Box(
        modifier
            .width(NewPlanLayout.day * LocalDensity.current.fontScale.coerceIn(1f, NewPlanLayout.DAY_GROWS))
            .clip(shape)
            .choiceFrame(false, shape)
            .selectable(selected = chosen, role = Role.RadioButton) {
                if (!chosen) haptics(Touch.Select)
                onChoose()
            }
            .clearAndSetSemantics { contentDescription = spoken },
        contentAlignment = Alignment.Center,
    ) {
        Spacer(Modifier.matchParentSize().graphicsLayer { alpha = on.value }.choiceFrame(true, shape))
        Column(Modifier.padding(horizontal = Space.xxs, vertical = NewPlanLayout.dayV), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(block.top, style = t.type.caption, color = t.colors.text2, maxLines = 1, textAlign = TextAlign.Center)
            Text(block.day, style = t.type.h2, color = t.colors.text, maxLines = 1)
            Text(block.month, style = t.type.caption, color = t.colors.text2, maxLines = 1, textAlign = TextAlign.Center)
        }
    }
}

/** How many others, with a little to press on both sides of the number, and the places it makes. */
@Composable
private fun HowMany(seats: Int, onSeats: (Int) -> Unit, own: SocialCard?, purpose: Int?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val number = rememberNumbers()
    val haptics = rememberHaptics()
    val people = brandPlural(R.plurals.social_plan_people, seats, number(seats))
    fun change(by: Int) {
        haptics(Touch.Select)
        onSeats((seats + by).coerceIn(1, PlanLimits.CAPACITY_MAX))
    }
    Column(modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(brandString(R.string.social_plan_capacity), style = t.type.bodyStrong, color = t.colors.text)
                Text(brandString(R.string.social_plan_capacity_hint), style = t.type.bodySm, color = t.colors.text2)
            }
            Step(AppIcons.Minus, brandString(R.string.social_plan_fewer), enabled = seats > 1) { change(-1) }
            Box(
                Modifier.width(NewPlanLayout.count * LocalDensity.current.fontScale.coerceAtLeast(1f)).clearAndSetSemantics {
                    contentDescription = people
                    liveRegion = LiveRegionMode.Polite
                },
                contentAlignment = Alignment.Center,
            ) { RollingNumber(seats, number(seats), t.type.number, t.colors.text) }
            Step(AppIcons.Plus, brandString(R.string.social_plan_more), enabled = seats < PlanLimits.CAPACITY_MAX) { change(1) }
        }
        PlacesToFill(own?.photos?.firstOrNull(), seats, purpose?.let { t.purposeTint(it) } ?: t.tints.violet, Modifier.fillMaxWidth().padding(top = Space.md))
    }
}

/** One more or one fewer; pale where there is no further to go. */
@Composable
private fun Step(icon: ImageVector, label: String, enabled: Boolean, onStep: () -> Unit) =
    AppIconButton(icon, label, onStep, Modifier.alpha(if (enabled) 1f else NewPlanLayout.NO_FURTHER), kind = IconButtonKind.Tonal, enabled = enabled)

/** The ticket as everybody nearby will see it, and what goes with it. */
@Composable
private fun Finished(draft: PlanDraft, startsAt: Instant?, label: String?, own: SocialCard?, today: LocalDate) {
    val clock = rememberChatClock()
    val purpose = draft.purpose ?: return
    val plan = SocialPlan(
        id = "",
        host = own ?: SocialCard(id = "", name = ""),
        purpose = purpose,
        title = draft.title.trim(),
        startsAt = startsAt ?: return,
        city = own?.city,
        capacity = draft.seats,
        status = PlanStatus.Open,
        // Without a name to read out, whose it is is said by that.
        mine = own == null,
    )
    PlanTicket(plan, label, clock, today)
    draft.note.trim().takeIf { it.isNotEmpty() }?.let { note ->
        if (own != null) Person(own, null, note, onOpen = null, Modifier.padding(top = SheetLayout.part)) else Said(note, Modifier.padding(top = SheetLayout.part))
    }
    PlaceNote(Modifier.padding(top = SheetLayout.part))
}

private const val STEPS = 3
private const val STEP_WHAT = 0
private const val STEP_WHEN = 1
private const val STEP_LOOK = 2

/** A step comes from this share of the sheet's width: a turn, not a journey. */
private const val TURN = 5

const val PLAN_NEW_SHEET_TAG = "social.plan.new.sheet"
const val PLAN_TITLE_TAG = "social.plan.new.title"
const val PLAN_NOTE_TAG = "social.plan.new.note"
const val PLAN_DAY_TAG = "social.plan.new.day."
const val PLAN_NEXT_TAG = "social.plan.new.next"
const val PLAN_POST_TAG = "social.plan.new.post"

/** The new plan's sheet (dp). */
private object NewPlanLayout {
    val underSteps = 16.dp
    val label = 6.dp
    val backOut = 12.dp

    /** A day is as wide as its longest name asks for, and grows with the letters. */
    val day = 68.dp
    const val DAY_GROWS = 1.5f
    const val NO_FURTHER = 0.4f
    val dayV = 8.dp
    val count = 48.dp
}
