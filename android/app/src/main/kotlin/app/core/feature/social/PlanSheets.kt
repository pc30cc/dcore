@file:OptIn(ExperimentalMaterial3Api::class)

package app.core.feature.social

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.NameAgeLine
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.model.Id
import app.core.model.MyPlans
import app.core.model.PlanLimits
import app.core.model.PlanRequest
import app.core.model.PlanRequestStatus
import app.core.model.PlanStatus
import app.core.model.PublicUid
import app.core.model.SocialCard
import app.core.model.SocialConfig
import app.core.model.SocialPlan
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppDialog
import app.core.ui.components.AppSnackbar
import app.core.ui.components.AppTextField
import app.core.ui.components.Avatar
import app.core.ui.components.EmptyState
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.LocalSheetSnackbar
import app.core.ui.components.PrimaryButton
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SectionLabel
import app.core.ui.components.SheetTitle
import app.core.ui.components.SoftScroll
import app.core.ui.components.SpotArt
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.evenLines
import app.core.ui.components.pressScale
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics

/**
 * Someone else's plan: its ticket, what its host says about it, and the one
 * thing there is to do: «منم میام» with a word for the host, or taking that
 * back while no answer has come. Before the reader's [firstTime] it says
 * where a first meeting belongs, with a way to the safety page ([onSafety]).
 */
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
    own: SocialCard? = null,
    firstTime: Boolean = true,
    onSafety: () -> Unit = {},
    /** Opens the host as anybody nearby opens. */
    onHost: (() -> Unit)? = null,
    message: MutableState<String> = rememberSaveable(plan.id) { mutableStateOf("") },
    /** It is not there to join any more: the sheet leaves. */
    gone: Boolean = false,
) {
    val clock = rememberChatClock()
    val today = rememberToday(rememberMinuteNow())
    val host = isolate(plan.host.name)
    FeltWhenAsked(plan)
    PlansSheet(onDismiss, PLAN_SHEET_TAG) {
        val close = LocalSheetClose.current
        LaunchedEffect(gone) { if (gone) close {} }
        PlanPage(
            brandString(R.string.social_plan_of, host),
            pinned = when {
                plan.canAsk -> ({ PrimaryButton(brandString(R.string.social_plan_ask), { onAsk(message.value) }, Modifier.testTag(PLAN_ASK_TAG), loading = busy) })
                plan.takesPlace && plan.canWithdraw -> ({ SecondaryButton(brandString(R.string.social_plan_withdraw), onWithdraw, Modifier.testTag(PLAN_WITHDRAW_TAG), enabled = !busy) })
                else -> null
            },
        ) {
            PlanTicket(plan, labels[plan.purpose], clock, today, own = own?.photos?.firstOrNull())
            Person(plan.host, plan.host.line.takeIf { plan.note.isNullOrBlank() }, plan.note, onHost, Modifier.padding(top = SheetLayout.part))
            if (plan.canAsk) {
                AppTextField(
                    value = message.value,
                    onValueChange = {
                        message.value = it.take(PlanLimits.MESSAGE_MAX)
                        onEdit()
                    },
                    label = brandString(R.string.social_plan_message_label, host),
                    placeholder = brandString(R.string.social_plan_message_hint),
                    error = brandString(R.string.onboarding_error_text_contact).takeIf { refused },
                    maxLength = PlanLimits.MESSAGE_MAX,
                    singleLine = false,
                    modifier = Modifier.padding(top = SheetLayout.part).testTag(PLAN_MESSAGE_TAG),
                )
            } else {
                WhereItStands(plan, host, Modifier.padding(top = SheetLayout.part))
            }
            if (plan.takesPlace && (plan.canAsk || plan.canWithdraw || plan.myRequest == PlanRequestStatus.Accepted)) {
                if (firstTime) FirstMeeting({ close(onSafety) }, Modifier.padding(top = SheetLayout.part))
                PlaceNote(Modifier.padding(top = Space.md))
            }
            ReportOrBlock(host, { close(onReport) }, { close(onBlock) }, Modifier.padding(top = Space.sm))
        }
    }
}

/** Saying «منم میام» is felt when it is there, not when it is touched. */
@Composable
private fun FeltWhenAsked(plan: SocialPlan) {
    val haptics = rememberHaptics()
    val before = remember(plan.id) { arrayOf(plan.canAsk) }
    LaunchedEffect(plan.id, plan.canWithdraw) {
        if (before[0] && plan.canWithdraw) haptics(Touch.Success)
        before[0] = plan.canAsk
    }
}

/**
 * A sheet of the plans. What the page says while it is open comes up in its
 * middle ([SheetMiddle]): over the button at its end, which is often the very
 * one to press again, and not on it.
 */
@Composable
internal fun PlansSheet(onDismiss: () -> Unit, tag: String, dismissible: Boolean = true, content: @Composable ColumnScope.() -> Unit) {
    val said = LocalSheetSnackbar.current
    CompositionLocalProvider(LocalSheetSnackbar provides null) {
        AppBottomSheet(onDismiss, Modifier.testTag(tag), dismissible) {
            CompositionLocalProvider(LocalSheetSnackbar provides said) { content() }
        }
    }
}

/** What stands between a [PlansSheet]'s title and its button, with the page's words [over] its end. */
@Composable
internal fun ColumnScope.SheetMiddle(over: Dp = 0.dp, content: @Composable () -> Unit) {
    Box(Modifier.fillMaxWidth().weight(1f, fill = false)) {
        content()
        LocalSheetSnackbar.current?.let { said ->
            SnackbarHost(said, Modifier.align(Alignment.BottomCenter).padding(bottom = over)) { AppSnackbar(it.visuals.message) }
        }
    }
}

/** A sheet about a plan: its title, what scrolls, and what there is to do pinned under it. */
@Composable
private fun PlanPage(title: String, pinned: (@Composable () -> Unit)?, content: @Composable ColumnScope.() -> Unit) {
    val still = LocalReducedMotion.current
    Column(Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, bottom = if (pinned != null) SheetLayout.bottom else 0.dp)) {
        SheetTitle(title)
        Spacer(Modifier.height(Space.sm))
        SheetMiddle(over = if (pinned == null) SheetLayout.actionTop else 0.dp) {
            SoftScroll(AppTheme.template.colors.surfaceSheet, Modifier.fillMaxWidth(), reach = Space.gutter) {
                content()
                if (pinned == null) Spacer(Modifier.height(SheetLayout.bottom))
            }
        }
        AnimatedContent(
            targetState = pinned,
            transitionSpec = {
                val ms = if (still) Motion.REDUCED_MS else Motion.SHORT_MS
                fadeIn(tween(ms)) togetherWith fadeOut(tween(ms)) using SizeTransform(clip = false)
            },
            // Another thing to do, not another drawing of the same.
            contentKey = { it != null },
            label = "to do",
        ) { button -> if (button != null) Box(Modifier.padding(top = SheetLayout.actionTop)) { button() } }
    }
}

/** Where the reader stands with the plan once they have asked, or why there is no way in, in words of its own colour. */
@Composable
private fun WhereItStands(plan: SocialPlan, host: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val quiet = Tint(t.colors.surface2, t.colors.text2)
    val (text, icon, tint) = when (plan.ticketState) {
        TicketState.Asked -> Triple(brandString(R.string.social_plan_pending_body, host), AppIcons.Clock, t.tints.violet)
        TicketState.Going -> Triple(brandString(R.string.social_plan_accepted_body, host), AppIcons.Chat, t.tints.violet)
        TicketState.Declined -> Triple(brandString(R.string.social_plan_declined_body), AppIcons.Sparkle, quiet)
        TicketState.Full -> Triple(brandString(R.string.social_plan_full_body), AppIcons.People, quiet)
        // The ticket itself says that it was called off, or is over.
        TicketState.Cancelled, TicketState.Ended, TicketState.Open -> return
    }
    Row(
        modifier.fillMaxWidth().background(tint.fill, RoundedCornerShape(t.radii.md)).padding(SheetLayout.notePad).semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(SheetLayout.noteGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(SheetLayout.noteIcon))
        Text(text, style = t.type.bodySm.evenLines(), color = t.colors.text, modifier = Modifier.weight(1f))
    }
}

/** «قرار اول، جای شلوغ», with the way to the page that says how. */
@Composable
private fun FirstMeeting(onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(t.radii.md))
            .background(t.tints.mint.fill)
            .clickable(role = Role.Button, onClick = onOpen)
            .testTag(PLAN_SAFETY_TAG)
            .heightIn(min = Space.minTouch)
            .padding(horizontal = SheetLayout.notePad, vertical = Space.sm),
        horizontalArrangement = Arrangement.spacedBy(SheetLayout.noteGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(AppIcons.Shield, contentDescription = null, tint = t.tints.mint.ink, modifier = Modifier.size(SheetLayout.noteIcon))
        Text(brandString(R.string.social_first_meeting), style = t.type.section, color = t.tints.mint.ink, modifier = Modifier.weight(1f))
        Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.tints.mint.ink, modifier = Modifier.size(SheetLayout.chevron))
    }
}

/** Why a plan names no place. */
@Composable
internal fun PlaceNote(modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
        Icon(AppIcons.Pin, contentDescription = null, tint = t.colors.text3, modifier = Modifier.padding(top = SheetLayout.pinTop).size(SheetLayout.pin))
        Text(brandString(R.string.social_plan_place_note), style = t.type.bodySm.evenLines(), color = t.colors.text2)
    }
}

/** Report and block as one quiet line at a sheet's end; [name] as it stands in a sentence. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReportOrBlock(name: String, onReport: () -> Unit, onBlock: () -> Unit, modifier: Modifier = Modifier) {
    val dot = AppTheme.template.colors.text3
    FlowRow(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
        TextAction(brandString(R.string.profile_report, name), onReport, kind = TextActionKind.Neutral)
        Box(Modifier.align(Alignment.CenterVertically).size(SheetLayout.dot).background(dot, CircleShape))
        TextAction(brandString(R.string.profile_block), onBlock, kind = TextActionKind.Neutral)
    }
}

/**
 * Someone in a sheet: their face, «نام، سن» and the badge, a quiet [line]
 * under it, and what they [say] in a bubble beside their face. The whole of
 * it opens them where they can be opened.
 */
@Composable
internal fun Person(card: SocialCard, line: String?, say: String?, onOpen: (() -> Unit)?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val number = rememberNumbers()
    Row(
        modifier
            .fillMaxWidth()
            .then(
                if (onOpen == null) {
                    Modifier
                } else {
                    Modifier.clip(RoundedCornerShape(t.radii.md)).clickable(role = Role.Button, onClickLabel = brandString(R.string.social_more, isolate(card.name)), onClick = onOpen)
                },
            )
            .heightIn(min = Space.minTouch),
        horizontalArrangement = Arrangement.spacedBy(Space.md),
        verticalAlignment = if (say.isNullOrBlank()) Alignment.CenterVertically else Alignment.Top,
    ) {
        Avatar(SheetLayout.face) { PhotoImage(card.photos.firstOrNull(), null, Modifier.fillMaxSize(), use = PhotoUse.Face) }
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.xs)) {
                NameAgeLine(card.name, card.age, number, style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.weight(1f, fill = false))
                if (card.verified) VerifiedBadge(SheetLayout.badge)
            }
            if (!line.isNullOrBlank()) {
                WholeWords(line, t.type.bodySm.copy(textDirection = TextDirection.Content), t.colors.text2, maxLines = 2)
            }
            if (!say.isNullOrBlank()) Said(say, Modifier.padding(top = Space.xs))
        }
    }
}

/** Somebody's words in a bubble whose corner points at their face. */
@Composable
internal fun Said(words: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Text(
        words,
        style = t.type.body.copy(textDirection = TextDirection.Content),
        color = t.colors.text,
        modifier = modifier
            .background(t.colors.surface2, RoundedCornerShape(SheetLayout.tail, SheetLayout.bubble, SheetLayout.bubble, SheetLayout.bubble))
            .padding(horizontal = SheetLayout.bubbleH, vertical = SheetLayout.bubbleV),
    )
}

/** This account's plans as tickets: those it hosts (with who wants to come) and those it wants to go to. */
@Composable
internal fun MyPlansSheet(
    mine: MyPlans?,
    status: LoadStatus,
    labels: Map<Int, String>,
    own: SocialCard?,
    onHosting: (SocialPlan) -> Unit,
    onJoined: (SocialPlan) -> Unit,
    onNew: () -> Unit,
    onRetry: () -> Unit,
    onDismiss: () -> Unit,
) {
    val clock = rememberChatClock()
    val today = rememberToday(rememberMinuteNow())
    PlansSheet(onDismiss, PLANS_MINE_SHEET_TAG) {
        val close = LocalSheetClose.current
        PlanPage(brandString(R.string.social_plans_mine), pinned = null) {
            when {
                mine == null && (status == LoadStatus.Failed || status == LoadStatus.Offline) ->
                    NotRead(if (status == LoadStatus.Offline) Standing.Offline else Standing.Failed, onRetry)
                mine == null -> Loading { repeat(SheetLayout.WAITING) { TicketSkeleton() } }
                mine.hosting.isEmpty() && mine.joined.isEmpty() -> NoneOfMine { close(onNew) }
                else -> {
                    @Composable
                    fun tickets(title: String, plans: List<SocialPlan>, first: Boolean, onOpen: (SocialPlan) -> Unit) {
                        if (plans.isEmpty()) return
                        SectionLabel(title, Modifier.padding(top = if (first) 0.dp else SheetLayout.part, bottom = Space.sm))
                        Column(verticalArrangement = Arrangement.spacedBy(SocialListLayout.gap)) {
                            plans.forEach { plan ->
                                PlanTicket(plan, labels[plan.purpose], clock, today, Modifier.testTag(PLAN_MINE_ROW_TAG + plan.id), own = own?.photos?.firstOrNull(), onOpen = { close { onOpen(plan) } })
                            }
                        }
                    }
                    tickets(brandString(R.string.social_plans_hosting), mine.hosting, first = true, onHosting)
                    tickets(brandString(R.string.social_plans_joined), mine.joined, first = mine.hosting.isEmpty(), onJoined)
                }
            }
        }
    }
}

/** Nothing of theirs is on: a plan of their own is the next step from here, somebody else's is behind the sheet. */
@Composable
private fun NoneOfMine(onNew: () -> Unit) {
    val tints = AppTheme.template.tints
    EmptyState(
        brandString(R.string.social_plans_mine_empty),
        body = brandString(R.string.social_plans_mine_empty_body),
        action = brandString(R.string.social_plan_new),
        onAction = onNew,
        art = { SpotArt(SocialIcons.Ticket, tints.violet, near = SocialIcons.Coffee, nearTint = tints.sand, far = SocialIcons.Walk, farTint = tints.mint) },
    )
}

/** What is on its way, in its own shape; TalkBack hears once that it is. */
@Composable
private fun Loading(content: @Composable () -> Unit) {
    val loading = brandString(R.string.ui_loading)
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = loading }, verticalArrangement = Arrangement.spacedBy(SocialListLayout.gap)) { content() }
}

/**
 * One of the reader's own plans: its ticket with the faces of those coming,
 * who wants to come and the answer to each, and calling it off. «بیا» opens
 * the chat with them. Once it does not take place any more it only says who
 * wanted to come.
 */
@Composable
internal fun HostPlanSheet(
    plan: SocialPlan,
    label: String?,
    requests: PlanRequestsState,
    deciding: Set<String>,
    busy: Boolean,
    own: SocialCard?,
    onDecide: (PublicUid, Boolean) -> Unit,
    onPerson: (SocialCard) -> Unit,
    onCancel: () -> Unit,
    onRetry: () -> Unit,
    onDismiss: () -> Unit,
    /** It was called off here, or is not this account's any more: the sheet leaves. */
    gone: Boolean = false,
) {
    val clock = rememberChatClock()
    val today = rememberToday(rememberMinuteNow())
    var confirming by rememberSaveable { mutableStateOf(false) }
    PlansSheet(onDismiss, PLAN_HOST_SHEET_TAG) {
        val close = LocalSheetClose.current
        LaunchedEffect(gone) { if (gone) close {} }
        PlanPage(brandString(if (plan.takesPlace) R.string.social_plan_requests else R.string.social_plan_own), pinned = null) {
            val guests = requests.requests.filter { it.status == PlanRequestStatus.Accepted }.map { it.user.photos.firstOrNull() }
            // With their faces here, how many wait is said by the asks themselves.
            PlanTicket(plan.copy(pending = null), label, clock, today, own = own?.photos?.firstOrNull(), guests = guests)
            Column(Modifier.padding(top = SheetLayout.part), verticalArrangement = Arrangement.spacedBy(SocialListLayout.gap)) {
                when {
                    requests.requests.isNotEmpty() -> requests.requests.forEach { request ->
                        Ask(request, plan, "${plan.id}:${request.user.id}" in deciding, onDecide, onPerson)
                    }
                    // Nobody is waited for.
                    !plan.takesPlace -> Unit
                    requests.status == LoadStatus.Failed || requests.status == LoadStatus.Offline ->
                        NotRead(if (requests.status == LoadStatus.Offline) Standing.Offline else Standing.Failed, onRetry)
                    requests.status == LoadStatus.Ready -> NobodyAsked()
                    else -> Loading { repeat(SheetLayout.WAITING) { AskSkeleton() } }
                }
            }
            if (plan.takesPlace) {
                TextAction(
                    brandString(R.string.social_plan_cancel),
                    { confirming = true },
                    Modifier.align(Alignment.CenterHorizontally).padding(top = Space.md).testTag(PLAN_CANCEL_TAG),
                    kind = TextActionKind.Destructive,
                    enabled = !busy,
                )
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

/** Nobody has said yet that they come. */
@Composable
private fun NobodyAsked() {
    val t = AppTheme.template
    Row(
        Modifier.fillMaxWidth().background(t.colors.surface2, RoundedCornerShape(t.radii.md)).padding(SheetLayout.notePad),
        horizontalArrangement = Arrangement.spacedBy(SheetLayout.noteGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(AppIcons.Bell, contentDescription = null, tint = t.colors.text2, modifier = Modifier.size(SheetLayout.noteIcon))
        Text(brandString(R.string.social_plan_requests_empty), style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.weight(1f))
    }
}

/** Somebody who wants to come: who they are, what they say, and what was answered, or the answer to give while there is something to come to. */
@Composable
private fun Ask(request: PlanRequest, plan: SocialPlan, deciding: Boolean, onDecide: (PublicUid, Boolean) -> Unit, onPerson: (SocialCard) -> Unit) {
    val t = AppTheme.template
    val user = request.user
    val quiet = Tint(t.colors.surface2, t.colors.text2)
    val under = Modifier.padding(start = SheetLayout.face + Space.md, top = Space.sm)
    Column(Modifier.fillMaxWidth().testTag(PLAN_REQUEST_TAG + user.id)) {
        Person(user, user.line.takeIf { request.message.isNullOrBlank() }, request.message, { onPerson(user) })
        when (request.status) {
            PlanRequestStatus.Pending -> if (plan.takesPlace) Answers(user, room = plan.status == PlanStatus.Open, deciding, { onDecide(user.id, it) }, under)
            PlanRequestStatus.Accepted ->
                if (plan.takesPlace) IconPill(brandString(R.string.social_plan_accepted_host), AppIcons.CheckBold, t.tints.mint, under)
                else IconPill(brandString(R.string.social_plan_was_coming), AppIcons.CheckBold, quiet, under)
            PlanRequestStatus.Declined -> IconPill(brandString(R.string.social_plan_declined_host), AppIcons.Minus, quiet, under)
            PlanRequestStatus.Withdrawn, PlanRequestStatus.Unknown -> Unit
        }
    }
}

/** «بیا» and «این بار نه»; with no [room] left only the second can be said. */
@Composable
private fun Answers(user: SocialCard, room: Boolean, deciding: Boolean, onAnswer: (Boolean) -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val name = isolate(user.name)
    // Which of the two was said, while it is on its way.
    var come by remember { mutableStateOf(false) }
    fun answer(yes: Boolean) {
        come = yes
        onAnswer(yes)
    }
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
        Answer(
            brandString(R.string.social_plan_accept),
            brandString(R.string.social_plan_accept_who, name),
            // As «میاد» will look once it is said.
            t.tints.mint,
            { answer(true) },
            Modifier.weight(1f).testTag(PLAN_ACCEPT_TAG + user.id),
            icon = AppIcons.CheckBold,
            enabled = room && !deciding,
            waits = deciding && come,
        )
        Answer(
            brandString(R.string.social_plan_decline),
            brandString(R.string.social_plan_decline_who, name),
            Tint(t.colors.surface2, t.colors.text2),
            { answer(false) },
            Modifier.weight(1f).testTag(PLAN_DECLINE_TAG + user.id),
            enabled = !deciding,
            waits = deciding && !come,
        )
    }
}

/** One of the two answers, as large as the other; [says] is what TalkBack reads: who it is said to. While it [waits] a ring turns in it. */
@Composable
private fun Answer(
    text: String,
    says: String,
    tint: Tint,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    waits: Boolean = false,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Box(
        modifier
            .heightIn(min = Space.minTouch)
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
                alpha = if (enabled || waits) 1f else 0.5f
            }
            .clip(CircleShape)
            .background(tint.fill)
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = says }
            .padding(horizontal = Space.md, vertical = Space.xs),
        contentAlignment = Alignment.Center,
    ) {
        if (waits) {
            CircularProgressIndicator(color = tint.ink, strokeWidth = SocialListLayout.spinnerLine, modifier = Modifier.size(SheetLayout.noteIcon))
        } else {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(SheetLayout.answerGap)) {
                if (icon != null) Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(SheetLayout.answerIcon))
                Text(text, style = AppTheme.template.type.labelSm, color = tint.ink, textAlign = TextAlign.Center, modifier = Modifier.weight(1f, fill = false))
            }
        }
    }
}

@Composable
private fun AskSkeleton() {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Space.md)) {
        Box(Modifier.size(SheetLayout.face).skeleton(CircleShape))
        Column(verticalArrangement = Arrangement.spacedBy(Space.sm)) {
            Box(Modifier.size(SheetLayout.waitName, SheetLayout.waitLine).skeleton(CircleShape))
            Box(Modifier.size(SheetLayout.waitWords, SheetLayout.waitBubble).skeleton(RoundedCornerShape(SheetLayout.bubble)))
        }
    }
}

/** Which of the plans' sheets is open, over the page and over each other. */
internal class PlanDoors(val plan: Id?, val new: Boolean, val mine: Boolean)

/** What the plans' sheets ask of the page: another sheet, a person, their report or their block, the safety page. */
internal class PlanWays(
    val onPlan: (Id?) -> Unit,
    val onNew: (Boolean) -> Unit,
    val onMine: (Boolean) -> Unit,
    val onPerson: (SocialCard) -> Unit,
    val onReport: (SocialCard) -> Unit,
    val onBlock: (SocialCard) -> Unit,
    val onSafety: (Id) -> Unit,
)

/** The plans' sheets over the page: a plan, a new plan, this account's plans, and who wants to come to one of them. */
@Composable
internal fun PlanSheets(
    plans: PlansUiState,
    model: SocialPlansModel,
    social: SocialConfig,
    labels: Map<Int, String>,
    own: SocialCard?,
    doors: PlanDoors,
    ways: PlanWays,
) {
    // What was written for a plan's host stays while the safety page is read, and goes with its plan.
    val message = rememberSaveable { mutableStateOf("") }
    val messageFor = rememberSaveable { mutableStateOf<Id?>(null) }
    doors.plan?.let { id ->
        // One that leaves the lists while it is open is still drawn on its way out.
        val known = remember(id) { arrayOfNulls<SocialPlan>(1) }
        val now = plans.find(id)?.also { known[0] = it }
        val plan = now ?: known[0] ?: return@let
        LaunchedEffect(plan.id) {
            if (messageFor.value != plan.id) message.value = ""
            messageFor.value = plan.id
        }
        PlanSheet(
            plan = plan,
            labels = labels,
            busy = plan.id in plans.busy,
            onAsk = { model.ask(plan, it) },
            onWithdraw = { model.withdraw(plan) },
            onReport = { ways.onReport(plan.host) },
            onBlock = { ways.onBlock(plan.host) },
            onDismiss = {
                model.clearRefusal()
                ways.onPlan(null)
            },
            refused = plans.refused?.let { it.field == PlanField.Message && it.planId == plan.id } == true,
            onEdit = model::clearRefusal,
            own = own,
            firstTime = plans.mine?.joined.orEmpty().none { it.id != plan.id },
            onSafety = { ways.onSafety(plan.id) },
            onHost = { ways.onPerson(plan.host) },
            message = message,
            gone = now == null,
        )
    }
    val draft = rememberPlanDraft(social)
    if (doors.new) {
        // Of what the page is narrowed to, until its writer says otherwise.
        LaunchedEffect(Unit) { if (draft.purpose == null) draft.purpose = plans.purpose }
        // Words the rules do not take, and nobody says which: back to where they are all written.
        LaunchedEffect(plans.notice) { if (plans.notice == SocialNotice.LineRejected) draft.rewrite() }
        NewPlanSheet(
            social = social,
            posting = plans.posting,
            inTime = model::startsInTime,
            onPost = { purpose, title, note, startsAt, capacity -> model.post(purpose, title, note, startsAt, capacity) },
            onDismiss = {
                model.clearRefusal()
                if (plans.posted) {
                    draft.startOver()
                    model.postSeen()
                }
                ways.onNew(false)
            },
            refused = plans.refused?.field?.takeIf { it != PlanField.Message },
            onEdit = model::clearRefusal,
            draft = draft,
            own = own,
            posted = plans.posted,
        )
    }
    if (doors.mine) {
        MyPlansSheet(
            mine = plans.mine,
            status = plans.mineStatus,
            labels = labels,
            own = own,
            onHosting = model::openRequests,
            onJoined = { ways.onPlan(it.id) },
            onNew = { ways.onNew(true) },
            onRetry = model::loadMine,
            onDismiss = { ways.onMine(false) },
        )
    }
    // Calling a plan off takes its asks away at once: what was open is still drawn on its way out.
    var asks by remember { mutableStateOf<PlanRequestsState?>(null) }
    LaunchedEffect(plans.requests) { if (plans.requests != null) asks = plans.requests }
    (plans.requests ?: asks)?.let { requests ->
        val known = remember(requests.planId) { arrayOfNulls<SocialPlan>(1) }
        val now = plans.find(requests.planId)?.also { known[0] = it }
        val plan = now ?: known[0] ?: return@let
        HostPlanSheet(
            plan = plan,
            label = labels[plan.purpose],
            requests = requests,
            deciding = plans.deciding,
            busy = plan.id in plans.busy,
            own = own,
            onDecide = { user, accept -> model.decide(plan, user, accept) },
            onPerson = ways.onPerson,
            onCancel = { model.cancel(plan) },
            onRetry = { model.openRequests(plan) },
            onDismiss = {
                asks = null
                model.closeRequests()
            },
            gone = plans.requests == null || now == null,
        )
    }
}

const val PLAN_SHEET_TAG = "social.plan.sheet"
const val PLAN_MESSAGE_TAG = "social.plan.message"
const val PLAN_ASK_TAG = "social.plan.ask"
const val PLAN_WITHDRAW_TAG = "social.plan.withdraw"
const val PLAN_SAFETY_TAG = "social.plan.safety"
const val PLANS_MINE_SHEET_TAG = "social.plans.mine.sheet"
const val PLAN_MINE_ROW_TAG = "social.plans.mine."
const val PLAN_HOST_SHEET_TAG = "social.plan.host"
const val PLAN_REQUEST_TAG = "social.plan.request."
const val PLAN_ACCEPT_TAG = "social.plan.accept."
const val PLAN_DECLINE_TAG = "social.plan.decline."
const val PLAN_CANCEL_TAG = "social.plan.cancel"

/** The plans' sheets (dp). */
internal object SheetLayout {
    val bottom = 30.dp
    val actionTop = 16.dp

    /** Between two parts of a sheet. */
    val part = 18.dp
    val face: Dp = 44.dp
    val badge = 16.dp
    val bubble = 18.dp

    /** The bubble's corner beside the face. */
    val tail = 5.dp
    val bubbleH = 14.dp
    val bubbleV = 9.dp
    val notePad = 14.dp
    val noteGap = 10.dp
    val noteIcon = 20.dp
    val answerIcon = 15.dp
    val answerGap = 6.dp
    val chevron = 18.dp
    val pin = 16.dp
    val pinTop = 3.dp
    val dot = 3.dp
    const val WAITING = 2
    val waitName = 96.dp
    val waitLine = 14.dp
    val waitWords = 180.dp
    val waitBubble = 40.dp
}
