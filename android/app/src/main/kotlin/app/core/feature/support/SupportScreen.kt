package app.core.feature.support

import androidx.annotation.DrawableRes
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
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
import app.core.ui.components.AppBarTitle
import app.core.ui.components.EmptyState
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.PrimaryButton
import app.core.ui.components.PushedAppBar
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.components.TextAction
import app.core.ui.components.skeleton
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
    LaunchedEffect(request.opened) {
        request.opened?.let { id ->
            composing = false
            newRequest.openedShown()
            open(id)
        }
    }
    val back by rememberUpdatedState(onBack)
    val actions = androidx.compose.runtime.remember(model) {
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
        )
    }
}

/** The key of the new request sheet's model in a screen's model store. */
internal const val NEW_REQUEST_KEY = "support:new"

/**
 * The requests list: the bar with «پشتیبانی», one card per request (its
 * topic, the subject when there is one, where it stands and when it last
 * moved, a dot while an answer is unseen), newest filed first, and «درخواست
 * جدید» pinned at the bottom, in reach of the thumb.
 */
@Composable
fun SupportScreen(
    state: SupportListState,
    catalog: List<CatalogEntry>,
    actions: SupportListActions,
    now: Instant = rememberMinuteNow(),
    today: LocalDate = rememberToday(now),
) {
    val t = AppTheme.template
    PagePhotoBox(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            PushedAppBar(onBack = actions::back, clear = true) { AppBarTitle(brandString(R.string.support_title)) }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    !state.loaded && !state.failed -> SkeletonTickets()
                    state.items.isEmpty() && state.failed -> Pane(
                        title = brandString(if (state.offline) R.string.error_offline else R.string.support_load_failed),
                        action = brandString(R.string.action_try_again),
                        onAction = actions::retry,
                    )
                    state.items.isEmpty() -> Pane(
                        title = brandString(R.string.support_empty_title),
                        body = brandString(R.string.support_empty_body),
                        photo = R.drawable.empty_support,
                    )
                    else -> LazyColumn(
                        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = SupportLayout.listTop, bottom = SupportLayout.listBottom),
                        verticalArrangement = Arrangement.spacedBy(SupportLayout.cardGap),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        items(state.items, key = { it.id }) { ticket ->
                            TicketCard(ticket, catalog, today, now) { actions.open(ticket.id) }
                        }
                        if (state.nextCursor != null) {
                            item(key = "more") { MoreTickets(state, actions) }
                        }
                    }
                }
            }
            Box(
                Modifier
                    .fillMaxWidth()
                    .background(t.colors.bg)
                    .navigationBarsPadding()
                    .padding(start = Space.gutter, end = Space.gutter, top = SupportLayout.buttonTop, bottom = SupportLayout.buttonBottom),
            ) {
                PrimaryButton(brandString(R.string.support_new), actions::newRequest)
            }
        }
    }
}

/**
 * A request: its topic (small) over the subject, or the topic alone; where
 * it stands and when it last moved under them; the `--like` dot while an
 * answer is unseen; a chevron to its thread.
 */
@Composable
private fun TicketCard(ticket: SupportTicket, catalog: List<CatalogEntry>, today: LocalDate, now: Instant, onClick: () -> Unit) {
    val clock = rememberChatClock()
    val topic = supportCategoryLabel(ticket.category, catalog)
    val subject = ticket.subject?.takeIf { it.isNotBlank() }
    val status = supportStatusText(ticket.status)
    val time = listTime(clock, ticket.updatedAt ?: ticket.createdAt, today, now, hoursToday = true)
    SettingsGroup {
        SettingsRow(
            title = subject ?: topic,
            overline = if (subject != null) topic else null,
            subtitle = brandString(R.string.support_row_meta, status, time),
            titleLines = 2,
            ownWords = subject != null,
            dot = if (ticket.unread > 0) brandString(R.string.support_unread) else null,
            minHeight = SupportLayout.row,
            onClick = onClick,
        )
    }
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

/** A title, at most one line under it and the one thing that helps, centred. */
@Composable
private fun Pane(title: String, body: String? = null, action: String? = null, onAction: (() -> Unit)? = null, @DrawableRes photo: Int? = null) {
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
        EmptyState(title = title, body = body, action = action, onAction = onAction, photo = photo)
    }
}

@Composable
private fun SkeletonTickets() {
    val t = AppTheme.template
    val loading = brandString(R.string.support_title)
    Column(
        Modifier
            .fillMaxSize()
            .padding(start = Space.gutter, end = Space.gutter, top = SupportLayout.listTop)
            .clearAndSetSemantics { contentDescription = loading },
        verticalArrangement = Arrangement.spacedBy(SupportLayout.cardGap),
    ) {
        repeat(SKELETON_CARDS) {
            Box(Modifier.fillMaxWidth().height(SupportLayout.skeletonCard).skeleton(RoundedCornerShape(t.radii.card)))
        }
    }
}

private const val SKELETON_CARDS = 3

/** The support screens' layout on the design's phone (dp). */
internal object SupportLayout {
    val listTop = 8.dp
    val listBottom = 16.dp
    val cardGap = 12.dp
    val row = 64.dp
    val skeletonCard = 84.dp
    val buttonTop = 8.dp
    val buttonBottom = 16.dp
}
