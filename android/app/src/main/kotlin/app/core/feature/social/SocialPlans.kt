@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.social

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.distanceText
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.ChatClockText
import app.core.feature.chat.rememberChatClock
import app.core.feature.safety.DatePlan
import app.core.feature.safety.dayWord
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.PhotoImage
import app.core.model.MyPlans
import app.core.model.PlanLimits
import app.core.model.PlanRequest
import app.core.model.PlanRequestStatus
import app.core.model.PlanStatus
import app.core.model.PublicUid
import app.core.model.SocialConfig
import app.core.model.SocialPlan
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppDialog
import app.core.ui.components.AppTextField
import app.core.ui.components.Avatar
import app.core.ui.components.ChipRow
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.EmptyState
import app.core.ui.components.Pill
import app.core.ui.components.PrimaryButton
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SectionLabel
import app.core.ui.components.TextAction
import app.core.ui.components.VerifiedBadge
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * Others' plans near this account, with "New plan" and "My plans" above
 * them: skeleton rows while the first page is on its way, the offline text
 * or the failure with «دوباره», the empty text once read.
 */
@Composable
internal fun PlansList(
    plans: PlansUiState,
    labels: Map<Int, String>,
    onOpen: (SocialPlan) -> Unit,
    onNew: () -> Unit,
    onMine: () -> Unit,
    onMore: () -> Unit,
    onRetry: () -> Unit,
) {
    val list = rememberLazyListState()
    val nearEnd by remember { derivedStateOf { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= list.layoutInfo.totalItemsCount - 4 } == true } }
    LaunchedEffect(nearEnd, plans.nextCursor) { if (nearEnd && plans.nextCursor != null) onMore() }
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val clock = rememberChatClock()
    val today = remember { LocalDate.now() }
    val waiting = plans.mine?.hosting?.sumOf { it.pending ?: 0 } ?: 0
    val language = screenLanguage()
    LazyColumn(
        state = list,
        modifier = Modifier.fillMaxSize().testTag(PLANS_TAG),
        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = Space.sm, bottom = bottom + Space.xl),
        verticalArrangement = Arrangement.spacedBy(Space.sm),
    ) {
        item(key = "actions") {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
                PrimaryButton(brandString(R.string.social_plan_new), onNew, modifier = Modifier.weight(1f).testTag(PLAN_NEW_TAG), medium = true)
                SecondaryButton(
                    if (waiting > 0) brandString(R.string.social_plans_mine_waiting, Numerals.format(waiting, language)) else brandString(R.string.social_plans_mine),
                    onMine,
                    modifier = Modifier.weight(1f).testTag(PLANS_MINE_TAG),
                    medium = true,
                )
            }
        }
        when {
            plans.plans.isEmpty() && plans.status.firstPageOnItsWay -> item(key = "loading") { SkeletonRows(Modifier.fillMaxWidth()) }
            plans.status == LoadStatus.Offline && plans.plans.isEmpty() -> item(key = "offline") {
                EmptyState(brandString(R.string.error_offline), action = brandString(R.string.action_try_again), onAction = onRetry)
            }
            plans.status == LoadStatus.Failed && plans.plans.isEmpty() -> item(key = "failed") {
                EmptyState(brandString(R.string.error_generic), action = brandString(R.string.social_retry), onAction = onRetry)
            }
            plans.status == LoadStatus.Ready && plans.plans.isEmpty() -> item(key = "empty") {
                EmptyState(brandString(R.string.social_plans_empty), body = brandString(R.string.social_plans_empty_body))
            }
            else -> items(plans.plans, key = { it.id }) { plan -> PlanRow(plan, labels, clock, today, onOpen = { onOpen(plan) }) }
        }
    }
}

/** One plan: the host's photo, its title, when, what for and where (rounded), and the seats. */
@Composable
private fun PlanRow(plan: SocialPlan, labels: Map<Int, String>, clock: ChatClockText, today: LocalDate, onOpen: () -> Unit) {
    val t = AppTheme.template
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(t.radii.card))
            .background(t.colors.surface1)
            .clickable(onClickLabel = brandString(R.string.social_plan_open, plan.title), onClick = onOpen)
            .padding(12.dp)
            .testTag(PLAN_ROW_TAG + plan.id),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Avatar(SocialLayout.avatar) { PhotoImage(plan.host.photos.firstOrNull(), null, Modifier.fillMaxSize()) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(plan.title, style = t.type.bodyStrong, color = t.colors.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(planWhen(clock, plan.startsAt, today), style = t.type.bodySm, color = t.colors.text2, maxLines = 1)
            planWhat(plan, labels)?.let { Text(it, style = t.type.bodySm, color = t.colors.text2, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            Text(planState(plan), style = t.type.labelSm, color = t.colors.text3, maxLines = 1)
        }
    }
}

/** «جمعه ۲۲ آذر · ۹:۰۰», «فردا · ۱۸:۳۰». */
@Composable
internal fun planWhen(clock: ChatClockText, at: Instant, today: LocalDate): String =
    "${dayWord(clock, clock.date(at), today)} · ${clock.time(at)}"

/** The purpose and where: «کوه · ۲ کیلومتر · تهران». */
@Composable
private fun planWhat(plan: SocialPlan, labels: Map<Int, String>): String? {
    val number = rememberNumbers()
    return listOfNotNull(labels[plan.purpose], distanceText(plan.distance, number), plan.city?.name).joinToString(" · ").takeIf { it.isNotEmpty() }
}

/** The plan's line for the viewer: their ask, or the seats. */
@Composable
private fun planState(plan: SocialPlan): String {
    val language = screenLanguage()
    return when {
        plan.status == PlanStatus.Cancelled -> brandString(R.string.social_plan_cancelled)
        plan.status == PlanStatus.Ended -> brandString(R.string.social_plan_ended)
        plan.myRequest == PlanRequestStatus.Pending -> brandString(R.string.social_plan_request_pending)
        plan.myRequest == PlanRequestStatus.Accepted -> brandString(R.string.social_plan_request_accepted)
        plan.myRequest == PlanRequestStatus.Declined -> brandString(R.string.social_plan_request_declined)
        plan.status == PlanStatus.Full -> brandString(R.string.social_plan_full)
        else -> brandString(R.string.social_plan_going, Numerals.format(plan.going, language), Numerals.format(plan.capacity, language))
    }
}

/** Someone else's plan: what, when and where (no place), the host, and asking to join or taking the ask back. */
@Composable
internal fun PlanSheet(
    plan: SocialPlan,
    labels: Map<Int, String>,
    busy: Boolean,
    onAsk: (String) -> Unit,
    onWithdraw: () -> Unit,
    onReport: () -> Unit,
    onBlock: () -> Unit,
    onDismiss: () -> Unit,
    /** The message was refused for contact details: said under it until it is edited ([onEdit]). */
    refused: Boolean = false,
    onEdit: () -> Unit = {},
) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    val today = remember { LocalDate.now() }
    val language = screenLanguage()
    var message by rememberSaveable(plan.id) { mutableStateOf("") }
    val contact = brandString(R.string.onboarding_error_text_contact)
    AppBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(PLAN_SHEET_TAG)) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = Space.gutter, end = Space.gutter, bottom = Space.xl),
            verticalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            Text(plan.title, style = t.type.h2, color = t.colors.text, modifier = Modifier.semantics { heading() })
            Text(planWhen(clock, plan.startsAt, today), style = t.type.body, color = t.colors.text)
            planWhat(plan, labels)?.let { Text(it, style = t.type.body, color = t.colors.text2) }
            plan.note?.let { Text(it, style = t.type.bodyLg, color = t.colors.text) }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Avatar(SocialLayout.avatar) { PhotoImage(plan.host.photos.firstOrNull(), null, Modifier.fillMaxSize()) }
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        val age = plan.host.age?.let { (if (language == app.core.i18n.AppLanguage.FA) "، " else ", ") + Numerals.format(it, language) }.orEmpty()
                        Text("${plan.host.name}$age", style = t.type.bodyStrong, color = t.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (plan.host.verified) VerifiedBadge(16.dp)
                    }
                    plan.host.line?.let { Text(it, style = t.type.bodySm, color = t.colors.text2, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                }
            }
            Pill(planState(plan))
            when {
                plan.canAsk -> {
                    AppTextField(
                        value = message,
                        onValueChange = {
                            message = it.take(PlanLimits.MESSAGE_MAX)
                            onEdit()
                        },
                        label = brandString(R.string.social_plan_message_label, isolate(plan.host.name)),
                        error = contact.takeIf { refused },
                        maxLength = PlanLimits.MESSAGE_MAX,
                        singleLine = false,
                        modifier = Modifier.testTag(PLAN_MESSAGE_TAG),
                    )
                    PrimaryButton(brandString(R.string.social_plan_ask), { onAsk(message) }, loading = busy, modifier = Modifier.testTag(PLAN_ASK_TAG))
                }
                plan.canWithdraw -> SecondaryButton(brandString(R.string.social_plan_withdraw), onWithdraw, enabled = !busy, modifier = Modifier.testTag(PLAN_WITHDRAW_TAG))
                plan.myRequest == PlanRequestStatus.Accepted ->
                    Text(brandString(R.string.social_plan_accepted_body, isolate(plan.host.name)), style = t.type.body, color = t.colors.text2)
                plan.myRequest == PlanRequestStatus.Declined ->
                    Text(brandString(R.string.social_plan_declined_body), style = t.type.body, color = t.colors.text2)
                plan.status == PlanStatus.Full -> Text(brandString(R.string.social_plan_full_body), style = t.type.body, color = t.colors.text2)
            }
            Text(brandString(R.string.social_plan_place_note), style = t.type.bodySm, color = t.colors.text3)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextAction(brandString(R.string.profile_report, isolate(plan.host.name)), onReport)
                TextAction(brandString(R.string.profile_block), onBlock)
            }
        }
    }
}

/** Posting a plan: what for, a title, a note, the day and time (30 minutes to 14 days ahead) and how many can come. */
@Composable
internal fun NewPlanSheet(
    social: SocialConfig,
    posting: Boolean,
    inTime: (Instant) -> Boolean,
    onPost: (purpose: Int, title: String, note: String, startsAt: Instant, capacity: Int) -> Unit,
    onDismiss: () -> Unit,
    /** The field refused for contact details: said under it until a text is edited ([onEdit]). */
    refused: PlanField? = null,
    onEdit: () -> Unit = {},
) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    val language = screenLanguage()
    val zone = remember { ZoneId.systemDefault() }
    val today = remember { LocalDate.now(zone) }
    val first = remember { DatePlan.default(Instant.now(), zone) }
    var purpose by rememberSaveable { mutableStateOf(social.purposes.singleOrNull()?.id) }
    var title by rememberSaveable { mutableStateOf("") }
    var note by rememberSaveable { mutableStateOf("") }
    var day by rememberSaveable { mutableIntStateOf(first.dayOffset) }
    var timeIndex by rememberSaveable { mutableIntStateOf(DatePlan.TIMES.indexOf(first.time).coerceAtLeast(0)) }
    var capacity by rememberSaveable { mutableIntStateOf(DEFAULT_CAPACITY) }
    val startsAt = today.plusDays(day.toLong()).atTime(DatePlan.TIMES[timeIndex]).atZone(zone).toInstant()
    val timeOk = inTime(startsAt)
    val contact = brandString(R.string.onboarding_error_text_contact)
    AppBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(PLAN_NEW_SHEET_TAG)) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = Space.gutter, end = Space.gutter, bottom = Space.xl),
            verticalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            Text(brandString(R.string.social_plan_new), style = t.type.h3, color = t.colors.text, modifier = Modifier.semantics { heading() })
            SectionLabel(brandString(R.string.social_plan_purpose))
            ChipRow(group = true) {
                social.purposes.forEach { option ->
                    ChoiceChip(option.label, purpose == option.id, { purpose = option.id }, kind = ChoiceKind.Single)
                }
            }
            AppTextField(
                value = title,
                onValueChange = {
                    title = it.replace('\n', ' ').take(PlanLimits.TITLE_MAX)
                    onEdit()
                },
                label = brandString(R.string.social_plan_title_label),
                placeholder = brandString(R.string.social_plan_title_hint),
                error = contact.takeIf { refused == PlanField.Title },
                maxLength = PlanLimits.TITLE_MAX,
                modifier = Modifier.testTag(PLAN_TITLE_TAG),
            )
            AppTextField(
                value = note,
                onValueChange = {
                    note = it.take(PlanLimits.NOTE_MAX)
                    onEdit()
                },
                label = brandString(R.string.social_plan_note_label),
                placeholder = brandString(R.string.social_plan_note_hint),
                error = contact.takeIf { refused == PlanField.Note },
                maxLength = PlanLimits.NOTE_MAX,
                singleLine = false,
                modifier = Modifier.testTag(PLAN_NOTE_TAG),
            )
            SectionLabel(brandString(R.string.safety_plan_day))
            ScrollingChips {
                for (offset in 0 until PlanLimits.DAYS_AHEAD) {
                    ChoiceChip(dayWord(clock, today.plusDays(offset.toLong()), today), offset == day, { day = offset }, kind = ChoiceKind.Single)
                }
            }
            SectionLabel(brandString(R.string.safety_plan_time))
            val times = rememberScrollState()
            ScrollingChips(times) {
                DatePlan.TIMES.forEachIndexed { index, time ->
                    ChoiceChip(clock.time(today.atTime(time).atZone(zone).toInstant()), index == timeIndex, { timeIndex = index }, kind = ChoiceKind.Single)
                }
            }
            LaunchedEffect(times.maxValue) {
                if (times.maxValue > 0) times.scrollTo((times.maxValue * timeIndex / DatePlan.TIMES.size).coerceAtMost(times.maxValue))
            }
            if (!timeOk) Text(brandString(R.string.social_plan_time_invalid), style = t.type.bodySm, color = t.colors.error)
            SectionLabel(brandString(R.string.social_plan_capacity))
            ScrollingChips {
                for (n in 1..PlanLimits.CAPACITY_MAX) {
                    ChoiceChip(Numerals.format(n, language), n == capacity, { capacity = n }, kind = ChoiceKind.Single)
                }
            }
            Text(brandString(R.string.social_plan_place_note), style = t.type.bodySm, color = t.colors.text3)
            PrimaryButton(
                brandString(R.string.social_plan_post),
                { purpose?.let { onPost(it, title, note, startsAt, capacity) } },
                enabled = purpose != null && title.isNotBlank() && timeOk,
                loading = posting,
                modifier = Modifier.testTag(PLAN_POST_TAG),
            )
        }
    }
}

/** This account's plans: those it hosts (with the asks waiting) and those it asked to join. */
@Composable
internal fun MyPlansSheet(
    mine: MyPlans?,
    status: LoadStatus,
    onHosting: (SocialPlan) -> Unit,
    onJoined: (SocialPlan) -> Unit,
    onRetry: () -> Unit,
    onDismiss: () -> Unit,
) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    val today = remember { LocalDate.now() }
    val language = screenLanguage()
    AppBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(PLANS_MINE_SHEET_TAG)) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = Space.gutter, end = Space.gutter, bottom = Space.xl),
            verticalArrangement = Arrangement.spacedBy(Space.sm),
        ) {
            Text(brandString(R.string.social_plans_mine), style = t.type.h3, color = t.colors.text, modifier = Modifier.semantics { heading() })
            when {
                mine == null && status == LoadStatus.Failed ->
                    EmptyState(brandString(R.string.error_generic), action = brandString(R.string.social_retry), onAction = onRetry)
                mine == null -> Unit
                mine.hosting.isEmpty() && mine.joined.isEmpty() -> Text(brandString(R.string.social_plans_mine_empty), style = t.type.body, color = t.colors.text2)
                else -> {
                    if (mine.hosting.isNotEmpty()) {
                        SectionLabel(brandString(R.string.social_plans_hosting))
                        mine.hosting.forEach { plan ->
                            val waiting = plan.pending ?: 0
                            val line = when {
                                plan.status == PlanStatus.Cancelled -> brandString(R.string.social_plan_cancelled)
                                waiting > 0 -> brandString(R.string.social_plan_waiting, Numerals.format(waiting, language))
                                plan.status == PlanStatus.Full -> brandString(R.string.social_plan_full)
                                else -> brandString(R.string.social_plan_going, Numerals.format(plan.going, language), Numerals.format(plan.capacity, language))
                            }
                            MinePlanRow(plan, planWhen(clock, plan.startsAt, today), line, waiting > 0) { onHosting(plan) }
                        }
                    }
                    if (mine.joined.isNotEmpty()) {
                        SectionLabel(brandString(R.string.social_plans_joined))
                        mine.joined.forEach { plan ->
                            MinePlanRow(plan, planWhen(clock, plan.startsAt, today), planState(plan), false) { onJoined(plan) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MinePlanRow(plan: SocialPlan, whenText: String, line: String, attention: Boolean, onClick: () -> Unit) {
    val t = AppTheme.template
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(t.radii.card))
            .background(t.colors.surface1)
            .clickable(onClickLabel = brandString(R.string.social_plan_open, plan.title), onClick = onClick)
            .padding(12.dp)
            .testTag(PLAN_MINE_ROW_TAG + plan.id),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(plan.title, style = t.type.bodyStrong, color = t.colors.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(whenText, style = t.type.bodySm, color = t.colors.text2)
        Text(line, style = t.type.labelSm, color = if (attention) t.colors.primary else t.colors.text3)
    }
}

/** The host's own plan: the asks to join (accept or decline), and cancelling it. */
@Composable
internal fun HostPlanSheet(
    plan: SocialPlan,
    requests: PlanRequestsState,
    deciding: Set<String>,
    busy: Boolean,
    onDecide: (PublicUid, Boolean) -> Unit,
    onCancel: () -> Unit,
    onRetry: () -> Unit,
    onDismiss: () -> Unit,
) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    val today = remember { LocalDate.now() }
    val language = screenLanguage()
    var confirming by remember { mutableStateOf(false) }
    AppBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(PLAN_HOST_SHEET_TAG)) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = Space.gutter, end = Space.gutter, bottom = Space.xl),
            verticalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            Text(plan.title, style = t.type.h3, color = t.colors.text, modifier = Modifier.semantics { heading() })
            Text(planWhen(clock, plan.startsAt, today), style = t.type.body, color = t.colors.text)
            Text(
                if (plan.status == PlanStatus.Cancelled) brandString(R.string.social_plan_cancelled)
                else brandString(R.string.social_plan_going, Numerals.format(plan.going, language), Numerals.format(plan.capacity, language)),
                style = t.type.bodySm,
                color = t.colors.text2,
            )
            SectionLabel(brandString(R.string.social_plan_requests))
            when {
                requests.status == LoadStatus.Failed -> EmptyState(brandString(R.string.error_generic), action = brandString(R.string.social_retry), onAction = onRetry)
                requests.status == LoadStatus.Ready && requests.requests.isEmpty() ->
                    Text(brandString(R.string.social_plan_requests_empty), style = t.type.body, color = t.colors.text2)
                else -> requests.requests.forEach { request ->
                    RequestRow(plan, request, "${plan.id}:${request.user.id}" in deciding, onDecide)
                }
            }
            if (plan.status == PlanStatus.Open || plan.status == PlanStatus.Full) {
                SecondaryButton(brandString(R.string.social_plan_cancel), { confirming = true }, destructive = true, enabled = !busy, modifier = Modifier.testTag(PLAN_CANCEL_TAG))
            }
        }
    }
    if (confirming) {
        AppDialog(
            title = brandString(R.string.social_plan_cancel_title),
            body = brandString(R.string.social_plan_cancel_body),
            confirm = brandString(R.string.social_plan_cancel),
            onConfirm = {
                confirming = false
                onCancel()
            },
            dismiss = brandString(R.string.social_plan_keep),
            onDismiss = { confirming = false },
        )
    }
}

@Composable
private fun RequestRow(plan: SocialPlan, request: PlanRequest, deciding: Boolean, onDecide: (PublicUid, Boolean) -> Unit) {
    val t = AppTheme.template
    val language = screenLanguage()
    val user = request.user
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(t.radii.card))
            .background(t.colors.surface1)
            .padding(12.dp)
            .testTag(PLAN_REQUEST_TAG + user.id),
        verticalArrangement = Arrangement.spacedBy(Space.sm),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Avatar(SocialLayout.avatar) { PhotoImage(user.photos.firstOrNull(), null, Modifier.fillMaxSize()) }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    val age = user.age?.let { (if (language == app.core.i18n.AppLanguage.FA) "، " else ", ") + Numerals.format(it, language) }.orEmpty()
                    Text("${user.name}$age", style = t.type.bodyStrong, color = t.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (user.verified) VerifiedBadge(16.dp)
                }
                request.message?.let { Text(it, style = t.type.bodySm, color = t.colors.text) }
            }
        }
        when (request.status) {
            PlanRequestStatus.Pending -> Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
                PrimaryButton(
                    brandString(R.string.social_plan_accept),
                    { onDecide(user.id, true) },
                    enabled = plan.status == PlanStatus.Open,
                    loading = deciding,
                    small = true,
                    modifier = Modifier.weight(1f).testTag(PLAN_ACCEPT_TAG + user.id),
                )
                SecondaryButton(
                    brandString(R.string.social_plan_decline),
                    { onDecide(user.id, false) },
                    enabled = !deciding,
                    small = true,
                    modifier = Modifier.weight(1f),
                )
            }
            PlanRequestStatus.Accepted -> Text(brandString(R.string.social_plan_accepted_host), style = t.type.labelSm, color = t.colors.primary)
            PlanRequestStatus.Declined -> Text(brandString(R.string.social_plan_declined_host), style = t.type.labelSm, color = t.colors.text3)
            else -> Unit
        }
    }
}

/** A row of choices that scrolls sideways (the days, the times, the seats). */
@Composable
private fun ScrollingChips(state: androidx.compose.foundation.ScrollState = rememberScrollState(), content: @Composable () -> Unit) {
    Row(
        Modifier.fillMaxWidth().horizontalScroll(state).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) { content() }
}

private const val DEFAULT_CAPACITY = 3

const val PLANS_TAG = "social.plans"
const val PLAN_ROW_TAG = "social.plan."
const val PLAN_NEW_TAG = "social.plans.new"
const val PLANS_MINE_TAG = "social.plans.mine"
const val PLAN_SHEET_TAG = "social.plan.sheet"
const val PLAN_MESSAGE_TAG = "social.plan.message"
const val PLAN_ASK_TAG = "social.plan.ask"
const val PLAN_WITHDRAW_TAG = "social.plan.withdraw"
const val PLAN_NEW_SHEET_TAG = "social.plan.new.sheet"
const val PLAN_TITLE_TAG = "social.plan.new.title"
const val PLAN_POST_TAG = "social.plan.new.post"
const val PLAN_NOTE_TAG = "social.plan.new.note"
const val PLANS_MINE_SHEET_TAG = "social.plans.mine.sheet"
const val PLAN_MINE_ROW_TAG = "social.plans.mine."
const val PLAN_HOST_SHEET_TAG = "social.plan.host"
const val PLAN_REQUEST_TAG = "social.plan.request."
const val PLAN_ACCEPT_TAG = "social.plan.accept."
const val PLAN_CANCEL_TAG = "social.plan.cancel"

/** The plans' sheets over Social: a plan, a new plan, this account's plans, and the asks to join one of them. */
@Composable
internal fun PlanSheets(
    plans: PlansUiState,
    model: SocialPlansModel,
    social: SocialConfig,
    labels: Map<Int, String>,
    openedPlan: app.core.model.Id?,
    onOpenPlan: (app.core.model.Id?) -> Unit,
    newPlan: Boolean,
    onNewPlan: (Boolean) -> Unit,
    myPlans: Boolean,
    onMyPlans: (Boolean) -> Unit,
    onReport: (app.core.model.SocialCard) -> Unit,
    onBlock: (app.core.model.SocialCard) -> Unit,
) {
    fun find(id: app.core.model.Id): SocialPlan? =
        plans.plans.firstOrNull { it.id == id } ?: plans.mine?.hosting?.firstOrNull { it.id == id } ?: plans.mine?.joined?.firstOrNull { it.id == id }

    openedPlan?.let(::find)?.let { plan ->
        PlanSheet(
            plan = plan,
            labels = labels,
            busy = plan.id in plans.busy,
            onAsk = { message -> model.ask(plan, message) },
            onWithdraw = { model.withdraw(plan) },
            onReport = { onOpenPlan(null); onReport(plan.host) },
            onBlock = { onOpenPlan(null); onBlock(plan.host) },
            onDismiss = {
                model.clearRefusal()
                onOpenPlan(null)
            },
            refused = plans.refused?.let { it.field == PlanField.Message && it.planId == plan.id } == true,
            onEdit = model::clearRefusal,
        )
    }
    if (newPlan) {
        NewPlanSheet(
            social = social,
            posting = plans.posting,
            inTime = model::startsInTime,
            onPost = { purpose, title, note, startsAt, capacity ->
                model.post(purpose, title, note, startsAt, capacity) { posted -> if (posted) onNewPlan(false) }
            },
            onDismiss = {
                model.clearRefusal()
                onNewPlan(false)
            },
            refused = plans.refused?.field?.takeIf { it != PlanField.Message },
            onEdit = model::clearRefusal,
        )
    }
    if (myPlans) {
        MyPlansSheet(
            mine = plans.mine,
            status = plans.mineStatus,
            onHosting = { plan ->
                onMyPlans(false)
                model.openRequests(plan)
            },
            onJoined = { plan ->
                onMyPlans(false)
                onOpenPlan(plan.id)
            },
            onRetry = model::loadMine,
            onDismiss = { onMyPlans(false) },
        )
    }
    plans.requests?.let { requests ->
        val plan = find(requests.planId) ?: return@let
        HostPlanSheet(
            plan = plan,
            requests = requests,
            deciding = plans.deciding,
            busy = plan.id in plans.busy,
            onDecide = { user, accept -> model.decide(plan, user, accept) },
            onCancel = { model.cancel(plan) },
            onRetry = { model.openRequests(plan) },
            onDismiss = model::closeRequests,
        )
    }
}
