@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.safety

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDirection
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
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.support.ListPage
import app.core.feature.support.Look
import app.core.feature.support.PageMiddle
import app.core.feature.support.StandTints
import app.core.feature.support.SupportLayout
import app.core.i18n.brandString
import app.core.model.AppealStatus
import app.core.model.Id
import app.core.model.ModerationAction
import app.core.model.ModerationKind
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppTextArea
import app.core.ui.components.EmptyState
import app.core.ui.components.HelperLine
import app.core.ui.components.IconTile
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SheetBody
import app.core.ui.components.SkeletonLine
import app.core.ui.components.SkeletonTile
import app.core.ui.components.evenLines
import app.core.ui.components.skeleton
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import java.time.Instant
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The account's warnings, suspensions and bans, as the page shows them. */
data class StandingState(
    /** Every action, the newest first (those in force and the history together). */
    val items: List<ModerationAction> = emptyList(),
    val loaded: Boolean = false,
    val failed: Boolean = false,
    val offline: Boolean = false,
    /** An appeal on its way. */
    val sending: Boolean = false,
    /** The last appeal failed: offline, or the server's refusal. */
    val appealFailed: AppealFailure? = null,
    /** The appeal just sent (its sheet closes). */
    val sent: Id? = null,
)

enum class AppealFailure { Offline, Failed }

/** One appeal per action, while it stands: not lifted, not ended, none filed yet. */
internal fun ModerationAction.appealable(now: Instant): Boolean =
    revokedAt == null && (endsAt == null || endsAt.isAfter(now)) && appeal == null

/**
 * `GET /v1/me/moderation`, read each time the page comes to the front, and
 * `POST /v1/appeals`: a filed appeal shows on its action at once; one that
 * can no longer be filed (lifted, decided or already open) reads the list
 * again.
 */
class StandingModel(private val api: ServerApi) : ViewModel() {

    private val _state = MutableStateFlow(StandingState())
    val state: StateFlow<StandingState> = _state.asStateFlow()

    private var reading: Job? = null

    fun refresh() {
        if (reading?.isActive == true) return
        // A retry shows its reading again, not the last failure.
        _state.update { it.copy(failed = false, offline = false) }
        reading = viewModelScope.launch {
            runCatchingUnlessCancelled { api.moderation() }
                .onSuccess { read ->
                    val all = (read.active + read.history).distinctBy { it.id }.sortedByDescending { it.startsAt }
                    _state.update { it.copy(items = all, loaded = true, failed = false, offline = false) }
                }
                .onFailure { e -> _state.update { it.copy(failed = true, offline = e is ApiError.Network) } }
        }
    }

    fun appeal(actionId: Id, body: String) {
        if (_state.value.sending || body.isBlank()) return
        _state.update { it.copy(sending = true, appealFailed = null, sent = null) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.appeal(actionId, body.trim()) }
                .onSuccess { appeal ->
                    _state.update { s ->
                        s.copy(sending = false, sent = actionId, items = s.items.map { if (it.id == actionId) it.copy(appeal = appeal) else it })
                    }
                }
                .onFailure { e ->
                    val code = (e as? ApiError.Http)?.code
                    if (code == ProblemCodes.NOT_APPEALABLE || code == ProblemCodes.APPEAL_OPEN) {
                        // Decided, lifted or filed meanwhile: the list says where it stands.
                        _state.update { it.copy(sending = false, sent = actionId) }
                        refresh()
                    } else {
                        _state.update { it.copy(sending = false, appealFailed = if (e is ApiError.Network) AppealFailure.Offline else AppealFailure.Failed) }
                    }
                }
        }
    }

    fun sentShown() = _state.update { it.copy(sent = null) }
}

/** Settings → Privacy and safety → «وضعیت حساب». */
@Composable
fun StandingRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val model: StandingModel = viewModel { StandingModel(graph.api) }
    val state by model.state.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.refresh() }
    StandingScreen(state, onBack = onBack, onRetry = model::refresh, onAppeal = model::appeal, onSentShown = model::sentShown)
}

/**
 * The page: each action as a card (what it is, from when and until when,
 * the reason written for the person as a quote, where its appeal stands),
 * the newest first, with «اعتراض» while it can take one; nothing at all
 * reads as an account in good standing.
 */
@Composable
fun StandingScreen(
    state: StandingState,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onAppeal: (Id, String) -> Unit,
    onSentShown: () -> Unit = {},
    now: Instant = rememberMinuteNow(),
) {
    var appealing by rememberSaveable { mutableStateOf<String?>(null) }
    val scroll = rememberScrollState()
    ListPage(
        title = brandString(R.string.standing_title),
        loaded = state.loaded,
        failed = state.failed,
        offline = state.offline,
        onBack = onBack,
        onRetry = onRetry,
        waiting = { WaitingAction() },
        under = { scroll.value > 0 },
    ) {
        if (state.items.isEmpty()) {
            PageMiddle {
                EmptyState(title = brandString(R.string.standing_good_title), body = brandString(R.string.standing_good_body), photo = R.drawable.empty_views)
            }
        } else {
            // A few at the most: no need for a lazy list.
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(scroll)
                    .navigationBarsPadding()
                    .padding(start = Space.gutter, end = Space.gutter, top = SupportLayout.listTop, bottom = SupportLayout.listBottom),
                verticalArrangement = Arrangement.spacedBy(SupportLayout.cardGap),
            ) {
                for (action in state.items) key(action.id) { ActionCard(action, now, onAppeal = { appealing = action.id }) }
            }
        }
    }

    val action = appealing?.let { id -> state.items.firstOrNull { it.id == id } }
    if (action != null) {
        // A failure is said only in the sheet whose send it was, not when a sheet is opened again.
        var tried by remember(appealing) { mutableStateOf(false) }
        AppealSheet(
            sending = state.sending,
            sent = state.sent == action.id,
            failure = state.appealFailed?.takeIf { tried },
            onDismiss = { if (!state.sending) appealing = null },
            onSend = { body ->
                tried = true
                onAppeal(action.id, body)
            },
            onSent = onSentShown,
        )
    }
}

@Composable
private fun ActionCard(action: ModerationAction, now: Instant, onAppeal: () -> Unit) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    val today = rememberToday(now)
    fun day(at: Instant) = clock.day(clock.date(at), today)
    val kind = brandString(
        when (action.kind) {
            ModerationKind.Warning -> R.string.standing_warning
            ModerationKind.Suspension -> R.string.standing_suspension
            ModerationKind.Ban -> R.string.standing_ban
            ModerationKind.Unknown -> R.string.standing_other
        },
    )
    val ended = action.endsAt?.let { !it.isAfter(now) } == true
    val over = ended || action.revokedAt != null
    val dates = buildList {
        add(brandString(R.string.standing_since, day(action.startsAt)))
        // One that was taken back runs until no day.
        action.endsAt?.takeIf { action.revokedAt == null }?.let { add(brandString(if (ended) R.string.standing_ended else R.string.standing_until, day(it))) }
    }.joinToString(" · ")
    val tint = when {
        over -> StandTints.over
        action.kind == ModerationKind.Warning -> t.tints.sand
        else -> t.tints.rose
    }
    Column(
        Modifier
            .fillMaxWidth()
            .templateCard(RoundedCornerShape(t.radii.card))
            .padding(StandingLayout.cardPad),
        verticalArrangement = Arrangement.spacedBy(StandingLayout.gap),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
            IconTile(if (action.kind == ModerationKind.Warning) AppIcons.ShieldAlert else AppIcons.Lock, tint, size = SupportLayout.tile)
            Column(Modifier.weight(1f)) {
                Text(kind, style = t.type.h3, color = t.colors.text, modifier = Modifier.semantics { heading() })
                Text(dates, style = t.type.bodySm, color = t.colors.text3)
            }
        }
        if (action.reasonText.isNotBlank()) {
            Text(
                action.reasonText,
                style = t.type.body.copy(textDirection = TextDirection.Content).evenLines(),
                color = t.colors.text,
                modifier = Modifier.fillMaxWidth().background(t.colors.surface2, RoundedCornerShape(t.radii.tile)).padding(StandingLayout.quotePad),
            )
        }
        appealNews(action)?.let { (words, look) ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(StandingLayout.newsGap)) {
                Icon(look.icon, contentDescription = null, tint = look.tint.ink, modifier = Modifier.size(StandingLayout.newsIcon))
                Text(words, style = t.type.bodySm.evenLines(), color = t.colors.text2)
            }
        }
        action.appeal?.decisionText?.takeIf { it.isNotBlank() }?.let {
            Text(it, style = t.type.bodySm.copy(textDirection = TextDirection.Content).evenLines(), color = t.colors.text2)
        }
        if (action.appealable(now)) SecondaryButton(brandString(R.string.standing_appeal), onAppeal, medium = true)
    }
}

/** One of them before it is read, as shapes. */
@Composable
private fun WaitingAction() {
    val t = AppTheme.template
    Column(
        Modifier.fillMaxWidth().templateCard(RoundedCornerShape(t.radii.card)).padding(StandingLayout.cardPad),
        verticalArrangement = Arrangement.spacedBy(StandingLayout.gap),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
            SkeletonTile(SupportLayout.tile)
            Column(verticalArrangement = Arrangement.spacedBy(Space.sm)) {
                SkeletonLine(StandingLayout.waitKind)
                SkeletonLine(StandingLayout.waitDates, height = SupportLayout.waitSmall)
            }
        }
        Box(Modifier.fillMaxWidth().height(StandingLayout.waitReason).skeleton(RoundedCornerShape(t.radii.tile)))
        SkeletonLine(StandingLayout.waitNews, height = SupportLayout.waitSmall)
    }
}

/** Where the action's appeal stands, or that the team took the action back; null while there is nothing to say. */
@Composable
private fun appealNews(action: ModerationAction): Pair<String, Look>? {
    val tints = AppTheme.template.tints
    return when {
        action.revokedAt != null -> brandString(R.string.standing_lifted) to Look(AppIcons.CheckBold, tints.mint)
        action.appeal?.status == AppealStatus.Open -> brandString(R.string.standing_appeal_open) to Look(AppIcons.Clock, tints.sand)
        action.appeal?.status == AppealStatus.Upheld -> brandString(R.string.standing_appeal_upheld) to Look(AppIcons.Lock, tints.rose)
        action.appeal?.status == AppealStatus.Overturned -> brandString(R.string.standing_appeal_overturned) to Look(AppIcons.CheckBold, tints.mint)
        else -> null
    }
}

/** «اعتراض»: a text up to the server's 2000 characters, sent once; the sheet stays while it is on its way and leaves once it is [sent] (or there is nothing left to appeal). */
@Composable
private fun AppealSheet(sending: Boolean, sent: Boolean, failure: AppealFailure?, onDismiss: () -> Unit, onSend: (String) -> Unit, onSent: () -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    AppBottomSheet(onDismissRequest = onDismiss, dismissible = !sending) {
        val close = LocalSheetClose.current
        LaunchedEffect(sent) { if (sent) close(onSent) }
        SheetBody(
            title = brandString(R.string.standing_appeal_title),
            action = brandString(R.string.restricted_appeal_send),
            onAction = { onSend(text) },
            actionEnabled = text.isNotBlank(),
            actionLoading = sending,
        ) {
            AppTextArea(text, { text = it }, maxLength = APPEAL_MAX, placeholder = brandString(R.string.restricted_appeal_hint))
            failure?.let {
                HelperLine(
                    brandString(if (it == AppealFailure.Offline) R.string.error_offline else R.string.error_generic),
                    Modifier.padding(top = StandingLayout.errorTop),
                    error = true,
                )
            }
        }
    }
}

private const val APPEAL_MAX = 2000

/** The page's layout on the design's phone (dp). */
private object StandingLayout {
    val cardPad = 16.dp
    val gap = 12.dp
    val quotePad = 12.dp
    val newsGap = 8.dp
    val newsIcon = 16.dp
    val errorTop = 8.dp

    /** The shapes on a card that is not here yet. */
    val waitKind = 76.dp
    val waitDates = 108.dp
    val waitReason = 50.dp
    val waitNews = 148.dp
}
