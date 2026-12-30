package app.core.feature.support

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.ChatClockText
import app.core.feature.chat.dayHeader
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.i18n.LocalAppName
import app.core.i18n.brandString
import app.core.model.CatalogEntry
import app.core.model.Id
import app.core.model.SupportMessage
import app.core.model.TicketAuthor
import app.core.model.TicketStatus
import app.core.ui.components.AppDialog
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppMenu
import app.core.ui.components.AppMenuItem
import app.core.ui.components.AppSnackbar
import app.core.ui.components.BubbleSide
import app.core.ui.components.BubbleTicks
import app.core.ui.components.BubbleTime
import app.core.ui.components.BubbleWords
import app.core.ui.components.ChatBubbleFrame
import app.core.ui.components.ChatBubbleMeta
import app.core.ui.components.ChatSystemLine
import app.core.ui.components.EmptyState
import app.core.ui.components.FailedState
import app.core.ui.components.IconTile
import app.core.ui.components.PushedAppBar
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SkeletonDisc
import app.core.ui.components.SkeletonSwap
import app.core.ui.components.SpotArt
import app.core.ui.components.TextAction
import app.core.ui.components.evenLines
import app.core.ui.components.fieldFrame
import app.core.ui.components.skeleton
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import java.time.LocalDate

/** What a request's thread can be asked to do. */
interface SupportThreadActions {
    fun back()
    fun send(text: String): Boolean
    fun retry(clientId: String)
    fun loadOlder()
    fun reload()
    fun close()

    /** A new request, its message already holding [body] (words this closed request did not take, or the draft left in its composer). */
    fun newRequest(body: String)
    fun noticeShown(id: Long)
}

/**
 * One request's thread, by its id (from the list, a new request, or the
 * support push): read when it comes to the front, which also marks the
 * team's answers seen; while it is on screen, an answer to it raises no dot
 * and draws no notification.
 */
@Composable
fun SupportThreadRoute(ticketId: Id, onBack: () -> Unit, onOpenThread: (Id) -> Unit) {
    val graph = LocalAppGraph.current
    val model: SupportThreadModel = viewModel(key = "support:$ticketId") { SupportThreadModel(ticketId, graph.api, graph.support, graph.clock, createSavedStateHandle()) }
    val newRequest: NewRequestModel = viewModel(key = NEW_REQUEST_KEY) { NewRequestModel(graph.api, createSavedStateHandle()) }
    val state by model.state.collectAsStateWithLifecycle()
    val request by newRequest.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        graph.support.visibleTicket.value = ticketId
        graph.push.notifications.clearSupport(ticketId)
        model.open()
    }
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) {
        graph.support.visibleTicket.compareAndSet(ticketId, null)
    }
    var composing by rememberSaveable { mutableStateOf(false) }
    val open by rememberUpdatedState(onOpenThread)
    val back by rememberUpdatedState(onBack)
    val actions = remember(model) {
        object : SupportThreadActions {
            override fun back() = back()
            override fun send(text: String) = model.send(text)
            override fun retry(clientId: String) = model.retry(clientId)
            override fun loadOlder() = model.loadOlder()
            override fun reload() = model.open()
            override fun close() = model.close()
            override fun newRequest(body: String) {
                newRequest.start(body)
                model.unsentTaken()
                composing = true
            }
            override fun noticeShown(id: Long) = model.noticeShown(id)
        }
    }
    val catalog = config?.catalog?.supportCategories.orEmpty()
    SupportThreadScreen(state, catalog, actions)
    if (composing) {
        NewRequestSheet(
            state = request,
            catalog = catalog,
            onCategory = newRequest::choose,
            onSubject = newRequest::subject,
            onBody = newRequest::body,
            onSend = newRequest::send,
            onDismiss = { composing = false },
            onOpened = { id ->
                newRequest.openedShown()
                open(id)
            },
        )
    }
}

/** A line of the thread, oldest first. */
private sealed interface ThreadLine {
    val key: String

    data class Day(val date: LocalDate) : ThreadLine {
        override val key: String get() = "day:$date"
    }

    /** [first] and [last] of the messages one side sent in a row. */
    data class Sent(val message: SupportMessage, val first: Boolean, val last: Boolean) : ThreadLine {
        override val key: String get() = "m:${message.id}"
    }

    data class Waiting(val pending: PendingSupportMessage, val first: Boolean, val last: Boolean) : ThreadLine {
        override val key: String get() = "p:${pending.clientId}"
    }

    /** The team has the person's last message and has not answered yet. */
    data object Received : ThreadLine {
        override val key: String get() = "received"
    }
}

/**
 * The thread, as any talk in the app: the bar with the team's mark, the
 * topic and where the request stands (and «مشکلم حل شد» in its menu while it
 * is open); the messages, newest at the bottom, the team's under «تیم
 * {appName}», never a name; a line that says the last one arrived until the
 * team answers; the composer, or once the request is closed, that line and
 * «یه درخواست جدید بفرست».
 */
@Composable
fun SupportThreadScreen(state: SupportThreadState, catalog: List<CatalogEntry>, actions: SupportThreadActions) {
    val t = AppTheme.template
    val snackbar = remember { SnackbarHostState() }
    var draft by rememberSaveable { mutableStateOf("") }
    var confirmClose by rememberSaveable { mutableStateOf(false) }

    val noticeText = when (val n = state.notice) {
        null -> null
        is SupportThreadNotice.CloseFailed -> brandString(if (n.offline) R.string.error_offline else R.string.support_close_failed)
        is SupportThreadNotice.RateLimited -> brandString(R.string.support_rate_limited)
    }
    LaunchedEffect(state.notice?.id) {
        val notice = state.notice ?: return@LaunchedEffect
        noticeText?.let { snackbar.showSnackbar(it) }
        actions.noticeShown(notice.id)
    }

    Box(Modifier.fillMaxSize().background(t.colors.bg)) {
        Column(Modifier.fillMaxSize()) {
            ThreadBar(state, catalog, actions, onClose = { confirmClose = true })
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    state.missing -> EmptyState(
                        title = brandString(R.string.support_missing),
                        action = brandString(R.string.action_back),
                        onAction = actions::back,
                        modifier = Modifier.align(Alignment.Center),
                        art = { SpotArt(AppIcons.Search, t.tints.sand, near = AppIcons.MessageSolid) },
                    )
                    state.failed && state.messages.isEmpty() -> FailedState(state.offline, actions::reload, Modifier.align(Alignment.Center))
                    else -> SkeletonSwap(loading = state.loading && state.messages.isEmpty(), modifier = Modifier.fillMaxSize(), skeleton = { ThreadSkeleton() }) {
                        Transcript(state, actions)
                    }
                }
                SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(horizontal = Space.gutter, vertical = ThreadLayout.snackbarGap)) { data ->
                    AppSnackbar(data.visuals.message)
                }
            }
            Box(Modifier.windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))) {
                when {
                    state.missing -> Unit
                    state.ticket == null -> if (state.loading) WaitingComposer()
                    // Words the request did not take (refused when it closed, or left in the composer) go into the new one.
                    state.closed -> {
                        val carried = state.unsent ?: draft.trim().takeIf { it.isNotEmpty() }
                        ClosedBar(kept = carried != null) {
                            actions.newRequest(carried.orEmpty())
                            draft = ""
                        }
                    }
                    else -> Composer(
                        text = draft,
                        onText = { draft = it },
                        onSend = { if (actions.send(draft)) draft = "" },
                    )
                }
            }
        }
    }

    if (confirmClose) {
        AppDialog(
            title = brandString(R.string.support_mark_solved_title),
            body = brandString(R.string.support_mark_solved_body),
            confirm = brandString(R.string.support_close),
            onConfirm = {
                confirmClose = false
                actions.close()
            },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = { confirmClose = false },
            // Closing loses nothing: the person can write again in a new request.
            destructive = false,
        )
    }
}

/** The bar: back; the team's mark; the topic (`--type-h3`) over where the request stands; «مشکلم حل شد» in the menu while it is open. */
@Composable
private fun ThreadBar(state: SupportThreadState, catalog: List<CatalogEntry>, actions: SupportThreadActions, onClose: () -> Unit) {
    val t = AppTheme.template
    val ticket = state.ticket
    PushedAppBar(
        onBack = actions::back,
        actions = {
            if (ticket != null && !state.closed) {
                var menu by remember { mutableStateOf(false) }
                Box {
                    AppIconButton(AppIcons.More, brandString(R.string.action_more), { menu = true }, enabled = !state.closing)
                    AppMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        AppMenuItem(brandString(R.string.support_mark_solved), icon = AppIcons.Check) {
                            menu = false
                            onClose()
                        }
                    }
                }
            }
        },
    ) {
        TeamAvatar(ThreadLayout.avatar, Modifier.padding(start = ThreadLayout.titleStart))
        Column(Modifier.weight(1f).padding(start = ThreadLayout.avatarGap)) {
            if (ticket != null) {
                Text(
                    supportCategoryLabel(ticket.category, catalog),
                    style = t.type.h3,
                    color = t.colors.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.semantics { heading() },
                )
                Text(supportStatusText(ticket.status), style = t.type.caption, color = t.colors.text3, maxLines = 1)
            } else {
                Text(
                    brandString(R.string.support_title),
                    style = t.type.h3,
                    color = t.colors.text,
                    maxLines = 1,
                    modifier = Modifier.semantics { heading() },
                )
            }
        }
    }
}

@Composable
private fun Transcript(state: SupportThreadState, actions: SupportThreadActions) {
    val clock = rememberChatClock()
    val now = rememberMinuteNow()
    val today = rememberToday(now)
    val lines = remember(state.messages, state.pending, clock) { threadLines(state, clock) }
    val listState = rememberLazyListState()
    // A new line at the bottom while the bottom is on screen: it stays in view.
    val newest = lines.lastOrNull()?.key
    LaunchedEffect(newest) {
        if (listState.firstVisibleItemIndex <= 1) listState.animateScrollToItem(0)
    }
    // The app's name as the person knows it now (the server's, else the build's).
    val team = brandString(R.string.support_author_team, LocalAppName.current)
    LazyColumn(
        state = listState,
        reverseLayout = true,
        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = ThreadLayout.listTop, bottom = ThreadLayout.listBottom),
        // A short thread sits at the bottom, by the composer, as a chat does.
        verticalArrangement = Arrangement.Bottom,
        modifier = Modifier.fillMaxSize(),
    ) {
        items(lines.asReversed(), key = { it.key }) { line ->
            when (line) {
                is ThreadLine.Day -> ChatSystemLine(dayHeader(clock, line.date, today))
                is ThreadLine.Sent -> MessageBubble(line, clock, team)
                is ThreadLine.Waiting -> PendingBubble(line, onRetry = { actions.retry(line.pending.clientId) })
                ThreadLine.Received -> ReceivedLine()
            }
        }
        if (state.olderCursor != null) {
            item(key = "older") { Older(state, actions) }
        }
    }
}

/**
 * The messages with a day line wherever the day changes, then the ones on
 * their way; and, while the last word is the person's and it arrived, the
 * line that says so.
 */
private fun threadLines(state: SupportThreadState, clock: ChatClockText): List<ThreadLine> {
    data class Said(val mine: Boolean, val day: LocalDate, val line: (first: Boolean, last: Boolean) -> ThreadLine)

    val said = state.messages.map { m -> Said(m.author == TicketAuthor.User, clock.date(m.at)) { first, last -> ThreadLine.Sent(m, first, last) } } +
        state.pending.map { p -> Said(true, clock.date(p.at)) { first, last -> ThreadLine.Waiting(p, first, last) } }
    val out = mutableListOf<ThreadLine>()
    said.forEachIndexed { i, one ->
        val before = said.getOrNull(i - 1)
        val after = said.getOrNull(i + 1)
        if (before?.day != one.day) out += ThreadLine.Day(one.day)
        out += one.line(before?.mine != one.mine || before.day != one.day, after?.mine != one.mine || after.day != one.day)
    }
    val waiting = state.pending.isEmpty() && state.messages.lastOrNull()?.author == TicketAuthor.User
    if (waiting && state.ticket?.status == TicketStatus.Open) out += ThreadLine.Received
    return out
}

/**
 * A message: the person's against the right edge; the team's against the left
 * edge, the first of a run under «تیم {appName}», in every layout direction
 * ([BubbleSide]). Its time stands in the end corner; its words keep their
 * own direction.
 */
@Composable
private fun MessageBubble(line: ThreadLine.Sent, clock: ChatClockText, team: String) {
    val t = AppTheme.template
    val message = line.message
    val mine = message.author == TicketAuthor.User
    Box(Modifier.fillMaxWidth().padding(top = if (line.first) ThreadLayout.runGap else ThreadLayout.lineGap), contentAlignment = BubbleSide.box(mine)) {
        ChatBubbleFrame(mine, Modifier.semantics(mergeDescendants = true) { }, tail = line.last) {
            if (!mine && line.first) Text(team, style = t.type.captionStrong, color = t.colors.primary)
            BubbleWords(
                AnnotatedString(message.body),
                style = t.type.body.copy(textDirection = TextDirection.Content),
                color = if (mine) t.colors.onBubbleOut else t.colors.onBubbleIn,
            ) { BubbleTime(clock.time(message.at), mine, if (mine) BubbleTicks.Sent else null) }
        }
    }
}

/** A message on its way: «در حال فرستادن», or once it failed, «فرستاده نشد» and a tap sends it again. */
@Composable
private fun PendingBubble(line: ThreadLine.Waiting, onRetry: () -> Unit) {
    val t = AppTheme.template
    val pending = line.pending
    val meta = brandString(if (pending.failed) R.string.support_not_sent else R.string.support_sending)
    Box(Modifier.fillMaxWidth().padding(top = if (line.first) ThreadLayout.runGap else ThreadLayout.lineGap), contentAlignment = BubbleSide.box(mine = true)) {
        ChatBubbleFrame(
            mine = true,
            modifier = Modifier.semantics(mergeDescendants = true) { },
            tail = line.last,
            interaction = if (pending.failed) Modifier.clickable(role = Role.Button, onClick = onRetry) else Modifier,
        ) {
            Text(pending.body, style = t.type.body.copy(textDirection = TextDirection.Content), color = t.colors.onBubbleOut)
            if (pending.failed) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(ThreadLayout.failedGap)) {
                    Icon(AppIcons.Rotate, contentDescription = null, tint = t.colors.onBubbleOut, modifier = Modifier.size(ThreadLayout.failedIcon))
                    Text(meta, style = t.type.caption, color = t.colors.onBubbleOut)
                }
            } else {
                ChatBubbleMeta(meta, mine = true)
            }
        }
    }
}

/** Under the person's last message until the team answers: it arrived, and where the answer comes. */
@Composable
private fun ReceivedLine() {
    val t = AppTheme.template
    Row(
        Modifier
            .fillMaxWidth()
            .padding(top = ThreadLayout.receivedTop)
            .background(t.tints.mint.fill, RoundedCornerShape(t.radii.tile))
            .padding(horizontal = ThreadLayout.receivedPadH, vertical = ThreadLayout.receivedPadV)
            .semantics(mergeDescendants = true) { },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(ThreadLayout.receivedGap),
    ) {
        Icon(AppIcons.CheckBold, contentDescription = null, tint = t.tints.mint.ink, modifier = Modifier.size(ThreadLayout.receivedIcon))
        Text(brandString(R.string.support_received), style = t.type.bodySm.evenLines(), color = t.colors.text, modifier = Modifier.weight(1f))
    }
}

/** The top of the thread with older messages on the server: read when it comes into view; a retry when that failed. */
@Composable
private fun Older(state: SupportThreadState, actions: SupportThreadActions) {
    val t = AppTheme.template
    Box(Modifier.fillMaxWidth().padding(vertical = Space.sm), contentAlignment = Alignment.Center) {
        when {
            state.loadingOlder -> CircularProgressIndicator(color = t.colors.text3, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
            state.olderFailed -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(brandString(R.string.support_load_failed), style = t.type.bodySm, color = t.colors.text2)
                TextAction(brandString(R.string.support_load_older), actions::loadOlder)
            }
            else -> {
                TextAction(brandString(R.string.support_load_older), actions::loadOlder)
                LaunchedEffect(state.olderCursor) { actions.loadOlder() }
            }
        }
    }
}

/** The closed request's end, on a card: the line (and, when words of the person's were not taken, that they are kept), and the way to a new one. */
@Composable
private fun ClosedBar(kept: Boolean, onNew: () -> Unit) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    Column(
        Modifier
            .fillMaxWidth()
            .padding(start = Space.gutter, end = Space.gutter, top = ThreadLayout.composerTop, bottom = ThreadLayout.closedBottom)
            .templateCard(shape)
            .padding(ThreadLayout.closedPad),
        verticalArrangement = Arrangement.spacedBy(ThreadLayout.closedGap),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
            IconTile(AppIcons.CheckBold, t.tints.mint)
            Column(Modifier.weight(1f)) {
                Text(brandString(R.string.support_closed_notice), style = t.type.bodyStrong.evenLines(), color = t.colors.text)
                if (kept) Text(brandString(R.string.support_closed_kept), style = t.type.bodySm.evenLines(), color = t.colors.text2)
            }
        }
        SecondaryButton(brandString(R.string.support_closed_new), onNew, medium = true)
    }
}

/**
 * The composer: a calm field (52 dp, «یه پیام بنویس») that grows to five
 * lines and takes the fields' edge while it is written in, and the send
 * button at the end, which fills once there is something to send. The count
 * shows near the limit.
 */
@Composable
private fun Composer(text: String, onText: (String) -> Unit, onSend: () -> Unit) {
    val t = AppTheme.template
    val number = rememberNumbers()
    val canSend = text.isNotBlank()
    val filled = animateFloatAsState(if (canSend) 1f else 0f, tween(if (LocalReducedMotion.current) 0 else Motion.SHORT_MS, easing = Motion.Standard), label = "send")
    val writing = remember { MutableInteractionSource() }
    val focused by writing.collectIsFocusedAsState()
    val max = NewRequestModel.BODY_MAX
    Column(Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, top = ThreadLayout.composerTop, bottom = underComposer())) {
        if (text.length >= max - COUNTER_AT) {
            Text(
                number(text.length) + " / " + number(max),
                style = t.type.caption,
                color = if (text.length >= max) t.colors.error else t.colors.text3,
                modifier = Modifier.align(Alignment.End).padding(bottom = ThreadLayout.counterGap),
            )
        }
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(ThreadLayout.composerGap)) {
            val hint = brandString(R.string.support_reply_hint)
            BasicTextField(
                value = text,
                onValueChange = { onText(it.take(max)) },
                textStyle = t.type.field.copy(color = t.colors.text, textDirection = TextDirection.Content),
                cursorBrush = SolidColor(t.colors.caret),
                maxLines = COMPOSER_LINES,
                interactionSource = writing,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = ThreadLayout.composer)
                    .fieldFrame(min(t.radii.button, ThreadLayout.composer / 2), focused, error = false)
                    .semantics { contentDescription = hint },
                decorationBox = { field ->
                    Box(Modifier.padding(horizontal = ThreadLayout.fieldPadH, vertical = ThreadLayout.fieldPadV), contentAlignment = Alignment.CenterStart) {
                        if (text.isEmpty()) Text(hint, style = t.type.fieldPlaceholder, color = t.colors.text3, maxLines = 1)
                        field()
                    }
                },
            )
            val send = brandString(R.string.support_send)
            Box(
                Modifier
                    .size(ThreadLayout.composer)
                    .clip(CircleShape)
                    .background(t.colors.surface2, CircleShape)
                    .clickable(enabled = canSend, role = Role.Button, onClick = onSend)
                    .semantics { contentDescription = send },
                contentAlignment = Alignment.Center,
            ) {
                Spacer(
                    Modifier
                        .matchParentSize()
                        .graphicsLayer {
                            alpha = filled.value
                            scaleX = SEND_FROM + (1f - SEND_FROM) * filled.value
                            scaleY = SEND_FROM + (1f - SEND_FROM) * filled.value
                        }
                        .background(t.paints.primaryFill, CircleShape),
                )
                Icon(AppIcons.Forward, contentDescription = null, tint = if (canSend) t.colors.onPrimary else t.colors.text3, modifier = Modifier.size(ThreadLayout.sendIcon))
            }
        }
    }
}

/** The room under the composer: what the bar of the phone leaves of its own, less over the keyboard. */
@Composable
private fun underComposer(): Dp {
    val density = LocalDensity.current
    val navigation = with(density) { WindowInsets.navigationBars.getBottom(density).toDp() }
    val keyboard = WindowInsets.ime.getBottom(density) > 0
    return if (keyboard) ThreadLayout.composerMinBottom else maxOf(ThreadLayout.composerMinBottom, ThreadLayout.composerBottom - navigation)
}

/** The composer's place before the request is here: the talk over it does not move when it comes. */
@Composable
private fun WaitingComposer() {
    val t = AppTheme.template
    Row(
        Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, top = ThreadLayout.composerTop, bottom = underComposer()),
        horizontalArrangement = Arrangement.spacedBy(ThreadLayout.composerGap),
    ) {
        Box(Modifier.weight(1f).height(ThreadLayout.composer).skeleton(RoundedCornerShape(min(t.radii.button, ThreadLayout.composer / 2))))
        SkeletonDisc(ThreadLayout.composer)
    }
}

@Composable
private fun ThreadSkeleton() {
    val t = AppTheme.template
    val loading = brandString(R.string.support_title)
    Column(
        Modifier.fillMaxSize().padding(horizontal = Space.gutter, vertical = ThreadLayout.listTop).semantics { contentDescription = loading },
        verticalArrangement = Arrangement.spacedBy(ThreadLayout.runGap, Alignment.Bottom),
    ) {
        for ((mine, width) in listOf(false to 220.dp, true to 180.dp, false to 240.dp)) {
            Box(Modifier.fillMaxWidth(), contentAlignment = BubbleSide.box(mine)) {
                Box(Modifier.width(width).height(ThreadLayout.skeletonBubble).skeleton(RoundedCornerShape(t.radii.bubble)))
            }
        }
    }
}

private const val COUNTER_AT = 200
private const val COMPOSER_LINES = 5

/** How small the send button's fill starts. */
private const val SEND_FROM = 0.6f

/** The thread's layout, as the chat's (`.cbar`, the bubbles). */
private object ThreadLayout {
    val titleStart = 2.dp
    val avatar = 40.dp
    val avatarGap = 10.dp
    val listTop = 12.dp
    val listBottom = 12.dp
    val lineGap = 3.dp
    val runGap = 10.dp
    val failedGap = 4.dp
    val failedIcon = 14.dp
    val receivedTop = 16.dp
    val receivedPadH = 14.dp
    val receivedPadV = 10.dp
    val receivedGap = 10.dp
    val receivedIcon = 16.dp
    val composer = 52.dp
    val composerGap = 8.dp
    val composerTop = 8.dp
    val composerBottom = 24.dp
    val composerMinBottom = 8.dp
    val counterGap = 4.dp
    val sendIcon = 22.dp
    val fieldPadH = 18.dp
    val fieldPadV = 12.dp
    val closedPad = 16.dp
    val closedGap = 14.dp
    val closedBottom = 16.dp
    val skeletonBubble = 56.dp
    val snackbarGap = 12.dp
}
