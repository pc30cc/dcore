package app.core.feature.support

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.chat.listTime
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.i18n.brandString
import app.core.model.CatalogEntry
import app.core.model.Id
import app.core.model.SupportTicket
import app.core.model.TicketStatus
import app.core.ui.components.EmptyState
import app.core.ui.components.PrimaryButton
import app.core.ui.components.TextAction
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import java.time.Instant
import java.time.LocalDate

/** What the requests list can be asked to do. */
interface SupportListActions {
    fun back()
    fun open(ticketId: Id)
    fun newRequest()
    fun retry()

    /** The end of the list is on screen and the server has more. */
    fun loadMore()
}

/**
 * The person's support requests, from Settings → Help → «پیام به پشتیبانی»
 * or the restricted screen: read each time it comes to the front, a new
 * request from the button at the bottom, a request's thread from its row.
 */
@Composable
fun SupportRoute(onBack: () -> Unit, onOpenThread: (Id) -> Unit) {
    val graph = LocalAppGraph.current
    val model: SupportListModel = viewModel { SupportListModel(graph.api, graph.support) }
    val newRequest: NewRequestModel = viewModel(key = NEW_REQUEST_KEY) { NewRequestModel(graph.api, createSavedStateHandle()) }
    val state by model.state.collectAsStateWithLifecycle()
    val request by newRequest.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.refresh() }
    var composing by rememberSaveable { mutableStateOf(false) }
    val open by rememberUpdatedState(onOpenThread)
    val back by rememberUpdatedState(onBack)
    val actions = remember(model) {
        object : SupportListActions {
            override fun back() = back()
            override fun open(ticketId: Id) = open(ticketId)
            override fun newRequest() {
                newRequest.start()
                composing = true
            }
            override fun retry() = model.refresh()
            override fun loadMore() = model.loadMore()
        }
    }
    val catalog = config?.catalog?.supportCategories.orEmpty()
    SupportScreen(state, catalog, actions)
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

/** The key of the new request sheet's model in a screen's model store. */
internal const val NEW_REQUEST_KEY = "support:new"

/**
 * The requests list, read as a list of talks: what each is about (its icon
 * and colour, the subject when there is one), when it last moved and where
 * it stands, a dot while an answer is unseen, newest filed first; «درخواست
 * جدید» pinned at the bottom, in reach of the thumb. An empty list says what
 * comes here and carries that button in its middle.
 */
@Composable
fun SupportScreen(
    state: SupportListState,
    catalog: List<CatalogEntry>,
    actions: SupportListActions,
    now: Instant = rememberMinuteNow(),
    today: LocalDate = rememberToday(now),
) {
    val list = rememberLazyListState()
    ListPage(
        title = brandString(R.string.support_title),
        loaded = state.loaded || state.items.isNotEmpty(),
        failed = state.failed,
        offline = state.offline,
        onBack = actions::back,
        onRetry = actions::retry,
        waiting = { WaitingCards() },
        under = { list.canScrollBackward },
    ) {
        if (state.items.isEmpty()) {
            PageMiddle {
                EmptyState(
                    title = brandString(R.string.support_empty_title),
                    body = brandString(R.string.support_empty_body),
                    photo = R.drawable.empty_support,
                    action = brandString(R.string.support_new),
                    onAction = actions::newRequest,
                )
            }
        } else {
            Tickets(state, list, catalog, actions, now, today)
        }
    }
}

@Composable
private fun Tickets(state: SupportListState, list: LazyListState, catalog: List<CatalogEntry>, actions: SupportListActions, now: Instant, today: LocalDate) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            LazyColumn(
                state = list,
                contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = SupportLayout.listTop, bottom = SupportLayout.listBottom),
                verticalArrangement = Arrangement.spacedBy(SupportLayout.cardGap),
                modifier = Modifier.fillMaxSize(),
            ) {
                items(state.items, key = { it.id }) { ticket ->
                    TicketCard(ticket, catalog, listTime(clock, ticket.updatedAt ?: ticket.createdAt, today, now, hoursToday = true)) { actions.open(ticket.id) }
                }
                if (state.nextCursor != null) {
                    item(key = "more") { MoreTickets(state, actions) }
                }
            }
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .height(SupportLayout.listBottom)
                    .background(Brush.verticalGradient(listOf(t.colors.bg.copy(alpha = 0f), t.colors.bg))),
            )
        }
        Box(Modifier.fillMaxWidth().navigationBarsPadding().padding(start = Space.gutter, end = Space.gutter, bottom = SupportLayout.buttonBottom)) {
            PrimaryButton(brandString(R.string.support_new), actions::newRequest)
        }
    }
}

/** A request: the subject over the topic, or the topic alone, and who has the next word. */
@Composable
private fun TicketCard(ticket: SupportTicket, catalog: List<CatalogEntry>, time: String, onClick: () -> Unit) {
    val topic = supportCategoryLabel(ticket.category, catalog)
    val subject = ticket.subject?.takeIf { it.isNotBlank() }
    SentCard(
        look = supportCategoryLook(ticket.category),
        title = subject ?: topic,
        line = if (subject != null) topic else null,
        ownWords = subject != null,
        time = time,
        status = supportStatusText(ticket.status),
        statusTint = when (ticket.status) {
            TicketStatus.Answered -> StandTints.done
            TicketStatus.Closed -> StandTints.over
            TicketStatus.Open, TicketStatus.Unknown -> StandTints.waiting
        },
        news = if (ticket.unread > 0) brandString(R.string.support_unread) else null,
        onClick = onClick,
    )
}

/** The end of the list with more on the server: read on its own when it comes into view; a retry when that failed. */
@Composable
private fun MoreTickets(state: SupportListState, actions: SupportListActions) {
    val t = AppTheme.template
    Box(Modifier.fillMaxWidth().padding(vertical = Space.md), contentAlignment = Alignment.Center) {
        when {
            state.moreFailed -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(brandString(R.string.support_load_failed), style = t.type.bodySm, color = t.colors.text2)
                TextAction(brandString(R.string.action_try_again), actions::loadMore)
            }
            else -> {
                CircularProgressIndicator(color = t.colors.text3, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                LaunchedEffect(state.nextCursor, state.loading) { if (!state.loading) actions.loadMore() }
            }
        }
    }
}

/** The support screens' layout on the design's phone (dp). */
internal object SupportLayout {
    val listTop = 8.dp
    val listBottom = 24.dp
    val cardGap = 12.dp
    val card = 104.dp
    val rowPad = 14.dp
    val tile = 44.dp
    val statusTop = 8.dp
    val pillPadH = 10.dp
    val pillPadV = 3.dp
    val dot = 10.dp
    val noteIcon = 20.dp
    val buttonBottom = 16.dp

    /** The shapes on a card that is not here yet. */
    val waitTop = 5.dp
    val waitGap = 10.dp
    val waitTitle = 148.dp
    val waitLine = 88.dp
    val waitStatus = 72.dp
    val waitSmall = 12.dp
    val waitPill = 22.dp
}
