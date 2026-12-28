package app.core.feature.safety

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.card.isolate
import app.core.feature.chat.listTime
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.i18n.brandString
import app.core.model.BlockedUser
import app.core.model.PublicUid
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.components.AppBarTitle
import app.core.ui.components.AppDialog
import app.core.ui.components.EmptyState
import app.core.ui.components.PushedAppBar
import app.core.ui.components.RowEnd
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.components.skeleton
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate

/** The people this account blocked, as the page shows them. */
data class BlockedState(
    val items: List<BlockedUser> = emptyList(),
    /** A list arrived at least once. */
    val loaded: Boolean = false,
    val failed: Boolean = false,
    val offline: Boolean = false,
    /** Unblocks on their way (their rows cannot be tapped again). */
    val unblocking: Set<PublicUid> = emptySet(),
    /** The last unblock failed: offline, or the server's refusal. */
    val unblockFailed: UnblockFailure? = null,
)

enum class UnblockFailure { Offline, Failed }

/**
 * `GET /v1/blocks`, read each time the page comes to the front (one read
 * at a time; a list kept on screen when a later read fails), and
 * `DELETE /v1/blocks/:target`: the row leaves once the server answered.
 */
class BlockedModel(private val api: ServerApi) : ViewModel() {

    private val _state = MutableStateFlow(BlockedState())
    val state: StateFlow<BlockedState> = _state.asStateFlow()

    private var reading: Job? = null

    fun refresh() {
        if (reading?.isActive == true) return
        reading = viewModelScope.launch {
            runCatchingUnlessCancelled { api.blocks() }
                .onSuccess { list ->
                    _state.update { s ->
                        // An unblock still out keeps its row until it is answered; one answered stays gone.
                        s.copy(items = list.items.sortedByDescending { it.blockedAt }, loaded = true, failed = false, offline = false)
                    }
                }
                .onFailure { e -> _state.update { it.copy(failed = true, offline = e is ApiError.Network) } }
        }
    }

    fun unblock(target: PublicUid) {
        if (target in _state.value.unblocking) return
        _state.update { it.copy(unblocking = it.unblocking + target, unblockFailed = null) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.unblock(target) }
                .onSuccess { _state.update { s -> s.copy(items = s.items.filterNot { it.user.id == target }, unblocking = s.unblocking - target) } }
                .onFailure { e ->
                    _state.update {
                        it.copy(
                            unblocking = it.unblocking - target,
                            unblockFailed = if (e is ApiError.Network) UnblockFailure.Offline else UnblockFailure.Failed,
                        )
                    }
                }
        }
    }

    fun failureShown() = _state.update { it.copy(unblockFailed = null) }
}

/** Settings → Privacy and safety → «بلاک‌شده‌ها». */
@Composable
fun BlockedRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val model: BlockedModel = viewModel { BlockedModel(graph.api) }
    val state by model.state.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.refresh() }
    BlockedScreen(state, onBack = onBack, onRetry = model::refresh, onUnblock = model::unblock, onFailureShown = model::failureShown)
}

/**
 * The page: one row per person, the last blocked first (the name and when);
 * a tap asks before unblocking («{name} رو آنبلاک کنی؟»), saying what it
 * means: people who never matched may see each other again, an ended
 * conversation stays ended. Under the list, that a blocked person is never
 * told.
 */
@Composable
fun BlockedScreen(
    state: BlockedState,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onUnblock: (PublicUid) -> Unit,
    onFailureShown: () -> Unit = {},
    now: Instant = rememberMinuteNow(),
    today: LocalDate = rememberToday(now),
) {
    val t = AppTheme.template
    var asking by rememberSaveable { mutableStateOf<String?>(null) }
    Box(Modifier.fillMaxSize().background(t.colors.bg)) {
        Column(Modifier.fillMaxSize()) {
            PushedAppBar(onBack = onBack, clear = true) { AppBarTitle(brandString(R.string.blocked_title)) }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    !state.loaded && !state.failed -> SkeletonBlocked()
                    !state.loaded -> BlockedPane(
                        title = brandString(if (state.offline) R.string.error_offline else R.string.support_load_failed),
                        action = brandString(R.string.action_try_again),
                        onAction = onRetry,
                    )
                    state.items.isEmpty() -> BlockedPane(
                        title = brandString(R.string.blocked_empty_title),
                        body = brandString(R.string.blocked_empty_body),
                        photo = R.drawable.empty_calm,
                    )
                    else -> LazyColumn(
                        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = BlockedLayout.listTop),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        item(key = "list") {
                            val clock = rememberChatClock()
                            SettingsGroup {
                                state.items.forEachIndexed { index, blocked ->
                                    val busy = blocked.user.id in state.unblocking
                                    SettingsRow(
                                        title = blocked.user.name,
                                        subtitle = brandString(R.string.blocked_row_meta, listTime(clock, blocked.blockedAt, today, now, hoursToday = true)),
                                        value = brandString(R.string.blocked_unblock),
                                        end = RowEnd.None,
                                        divider = index > 0,
                                        minHeight = BlockedLayout.row,
                                        enabled = !busy,
                                        ownWords = true,
                                        onClick = { asking = blocked.user.id },
                                    )
                                }
                            }
                        }
                        item(key = "note") {
                            Text(
                                brandString(R.string.blocked_note),
                                style = t.type.bodySm,
                                color = t.colors.text2,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .navigationBarsPadding()
                                    .padding(start = Space.xs, end = Space.xs, top = BlockedLayout.noteTop, bottom = BlockedLayout.listBottom),
                            )
                        }
                    }
                }
            }
        }
    }

    val person = asking?.let { id -> state.items.firstOrNull { it.user.id == id } }
    if (person != null) {
        AppDialog(
            title = brandString(R.string.blocked_confirm_title, isolate(person.user.name)),
            body = brandString(R.string.blocked_confirm_body),
            confirm = brandString(R.string.blocked_unblock),
            onConfirm = {
                asking = null
                onUnblock(person.user.id)
            },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = { asking = null },
        )
    }

    val failure = state.unblockFailed
    if (failure != null) {
        AppDialog(
            title = brandString(if (failure == UnblockFailure.Offline) R.string.error_offline else R.string.blocked_unblock_failed),
            body = null,
            confirm = brandString(R.string.action_ok),
            onConfirm = onFailureShown,
            dismiss = null,
            onDismiss = onFailureShown,
            destructive = false,
        )
    }
}

/** A title, at most one line under it and the one thing that helps, centred. */
@Composable
private fun BlockedPane(title: String, body: String? = null, action: String? = null, onAction: (() -> Unit)? = null, @DrawableRes photo: Int? = null) {
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
        EmptyState(title = title, body = body, action = action, onAction = onAction, photo = photo)
    }
}

@Composable
private fun SkeletonBlocked() {
    val t = AppTheme.template
    val loading = brandString(R.string.blocked_title)
    Box(
        Modifier
            .fillMaxSize()
            .padding(start = Space.gutter, end = Space.gutter, top = BlockedLayout.listTop)
            .clearAndSetSemantics { contentDescription = loading },
    ) {
        Box(Modifier.fillMaxWidth().height(BlockedLayout.skeleton).skeleton(RoundedCornerShape(t.radii.card)))
    }
}

/** The page's layout on the design's phone (dp). */
internal object BlockedLayout {
    val listTop = 8.dp
    val listBottom = 16.dp
    val row = 64.dp
    val skeleton = 192.dp
    val noteTop = 12.dp
}
