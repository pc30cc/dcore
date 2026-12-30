package app.core.feature.safety

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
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
import app.core.feature.support.ListPage
import app.core.feature.support.PageMiddle
import app.core.feature.support.PageNote
import app.core.feature.support.SupportLayout
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.model.BlockedUser
import app.core.model.PublicUid
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.components.AppDialog
import app.core.ui.components.Avatar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.EmptyState
import app.core.ui.components.FoldingRows
import app.core.ui.components.LocalRowReach
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SkeletonDisc
import app.core.ui.components.SkeletonLine
import app.core.ui.components.reaching
import app.core.ui.components.rowLine
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import java.time.Instant
import java.time.LocalDate
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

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
        // A retry shows its reading again, not the last failure.
        _state.update { it.copy(failed = false, offline = false) }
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
 * The page: one row per person, the last blocked first (their picture and
 * name, and when); a tap asks before unblocking («{name} رو آنبلاک می‌کنی؟»),
 * saying what it means: people who never matched may see each other again,
 * an ended conversation stays ended. Under the list, that a blocked person
 * is never told.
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
    var asking by rememberSaveable { mutableStateOf<String?>(null) }
    val scroll = rememberScrollState()
    ListPage(
        title = brandString(R.string.blocked_title),
        loaded = state.loaded,
        failed = state.failed,
        offline = state.offline,
        onBack = onBack,
        onRetry = onRetry,
        waiting = { WaitingPeople() },
        under = { scroll.value > 0 },
    ) {
        val ms = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.MEDIUM_MS
        Crossfade(state.items.isEmpty(), animationSpec = tween(ms), label = "blocked") { nobody ->
            if (nobody) {
                PageMiddle {
                    EmptyState(title = brandString(R.string.blocked_empty_title), body = brandString(R.string.blocked_empty_body), photo = R.drawable.empty_calm)
                }
            } else {
                People(state, scroll, now, today) { asking = it }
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
            destructive = false,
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

/** Everyone blocked, on one card, and under it that they are not told. */
@Composable
private fun People(state: BlockedState, scroll: ScrollState, now: Instant, today: LocalDate, onAsk: (PublicUid) -> Unit) {
    val clock = rememberChatClock()
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(scroll)
            .navigationBarsPadding()
            .padding(start = Space.gutter, end = Space.gutter, top = SupportLayout.listTop, bottom = SupportLayout.listBottom),
        verticalArrangement = Arrangement.spacedBy(SupportLayout.cardGap),
    ) {
        SettingsGroup {
            FoldingRows(state.items, id = { it.user.id }) { blocked, first, going ->
                PersonRow(
                    blocked,
                    since = brandString(R.string.blocked_row_meta, listTime(clock, blocked.blockedAt, today, now, hoursToday = true)),
                    enabled = !going && blocked.user.id !in state.unblocking,
                    divider = !first,
                ) { onAsk(blocked.user.id) }
            }
        }
        PageNote(brandString(R.string.blocked_note), AppIcons.Lock)
    }
}

/** Someone blocked: who, since when, and «آنبلاک», which the whole row stands for. */
@Composable
private fun PersonRow(blocked: BlockedUser, since: String, enabled: Boolean, divider: Boolean, onClick: () -> Unit) {
    val t = AppTheme.template
    val reach = LocalRowReach.current
    Row(
        Modifier
            .fillMaxWidth()
            .then(if (divider) Modifier.rowLine(t.colors.line, BlockedLayout.face + Space.md) else Modifier)
            .reaching(reach)
            .heightIn(min = BlockedLayout.row)
            .alpha(if (enabled) 1f else BUSY_ALPHA)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = reach, vertical = Space.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Avatar(BlockedLayout.face, photo = blocked.user.photo?.let { photo -> { PhotoImage(photo, null, Modifier.fillMaxSize(), alignment = AvatarFocus) } })
        Column(Modifier.weight(1f)) {
            Text(
                blocked.user.name,
                style = t.type.bodyStrong.copy(textDirection = TextDirection.Content),
                color = t.colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(since, style = t.type.bodySm, color = t.colors.text3)
        }
        Text(
            brandString(R.string.blocked_unblock),
            style = t.type.labelSm,
            color = t.colors.text,
            maxLines = 1,
            modifier = Modifier.background(t.colors.surface2, CircleShape).padding(horizontal = BlockedLayout.actPadH, vertical = BlockedLayout.actPadV),
        )
    }
}

/** The card before it is read: three people, as shapes. */
@Composable
private fun WaitingPeople() {
    SettingsGroup {
        repeat(3) {
            Row(
                Modifier.fillMaxWidth().height(BlockedLayout.row),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.md),
            ) {
                SkeletonDisc(BlockedLayout.face)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.sm)) {
                    SkeletonLine(BlockedLayout.waitName)
                    SkeletonLine(BlockedLayout.waitSince, height = BlockedLayout.waitSmall)
                }
                SkeletonLine(BlockedLayout.waitAct, height = BlockedLayout.waitActHeight)
            }
        }
    }
}

/** An unblock on its way: the row waits. */
private const val BUSY_ALPHA = 0.45f

/** The page's layout on the design's phone (dp). */
private object BlockedLayout {
    val row = 72.dp
    val face = 48.dp
    val actPadH = 16.dp
    val actPadV = 8.dp

    /** The shapes of a row that is not here yet. */
    val waitName = 84.dp
    val waitSince = 116.dp
    val waitSmall = 12.dp
    val waitAct = 66.dp
    val waitActHeight = 36.dp
}
