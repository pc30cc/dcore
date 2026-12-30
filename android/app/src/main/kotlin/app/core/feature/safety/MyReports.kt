package app.core.feature.safety

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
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
import app.core.feature.chat.listTime
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.settings.PageIcons
import app.core.feature.support.ListPage
import app.core.feature.support.Look
import app.core.feature.support.PageMiddle
import app.core.feature.support.PageNote
import app.core.feature.support.SentCard
import app.core.feature.support.StandTints
import app.core.feature.support.SupportLayout
import app.core.i18n.brandString
import app.core.model.CatalogEntry
import app.core.model.MyReport
import app.core.model.ReportContext
import app.core.model.ReportReason
import app.core.model.ReportState
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.components.EmptyState
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import java.time.Instant
import java.time.LocalDate
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The reports this account filed, as the page shows them. */
data class MyReportsState(
    val items: List<MyReport> = emptyList(),
    /** A list arrived at least once. */
    val loaded: Boolean = false,
    val failed: Boolean = false,
    val offline: Boolean = false,
)

/**
 * `GET /v1/me/reports`, read each time the page comes to the front and
 * when a report is decided while it is open (its push, or its notification
 * tapped): one read at a time, a list kept on screen when a later read fails.
 */
class MyReportsModel(private val api: ServerApi) : ViewModel() {

    private val _state = MutableStateFlow(MyReportsState())
    val state: StateFlow<MyReportsState> = _state.asStateFlow()

    private var reading: Job? = null
    private var again = false

    /** Reads the list; with [again], news heard during a read in flight reads once more after it. */
    fun refresh(again: Boolean = false) {
        if (reading?.isActive == true) {
            if (again) this.again = true
            return
        }
        // A retry shows its reading again, not the last failure.
        _state.update { it.copy(failed = false, offline = false) }
        reading = viewModelScope.launch {
            do {
                this@MyReportsModel.again = false
                runCatchingUnlessCancelled { api.myReports(LIMIT) }
                    .onSuccess { list -> _state.update { it.copy(items = list.items, loaded = true, failed = false, offline = false) } }
                    .onFailure { e -> _state.update { it.copy(failed = true, offline = e is ApiError.Network) } }
            } while (this@MyReportsModel.again)
        }
    }

    companion object {
        /** The server's most; older reports stay off the page. */
        const val LIMIT = 50
    }
}

/** Settings → Help → «گزارش‌هایم», or a decided report's notification. */
@Composable
fun MyReportsRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val model: MyReportsModel = viewModel { MyReportsModel(graph.api) }
    val state by model.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.refresh() }
    LaunchedEffect(model) { graph.reportNews.collect { model.refresh(again = true) } }
    MyReportsScreen(state, config?.catalog?.reportReasons.orEmpty(), onBack = onBack, onRetry = model::refresh)
}

/**
 * The page: one card per report, newest first (the reason, what it was
 * about, when it last moved and where it stands); under them, that the
 * person reported is never told who reported them, and what «بررسی شد»
 * means when one reads so. It names nobody.
 */
@Composable
fun MyReportsScreen(
    state: MyReportsState,
    reasons: List<CatalogEntry>,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    now: Instant = rememberMinuteNow(),
    today: LocalDate = rememberToday(now),
) {
    val list = rememberLazyListState()
    ListPage(
        title = brandString(R.string.my_reports_title),
        loaded = state.loaded,
        failed = state.failed,
        offline = state.offline,
        onBack = onBack,
        onRetry = onRetry,
        waiting = List(SKELETON_CARDS) { SupportLayout.card },
        under = { list.canScrollBackward },
    ) {
        if (state.items.isEmpty()) {
            PageMiddle {
                EmptyState(title = brandString(R.string.my_reports_empty_title), body = brandString(R.string.my_reports_empty_body), photo = R.drawable.empty_calm)
            }
        } else {
            LazyColumn(
                state = list,
                contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = SupportLayout.listTop),
                verticalArrangement = Arrangement.spacedBy(SupportLayout.cardGap),
                modifier = Modifier.fillMaxSize(),
            ) {
                items(state.items, key = { it.id }) { report -> ReportCard(report, reasons, today, now) }
                item(key = "notes") { Notes(reviewed = state.items.any { it.state == ReportState.Reviewed }) }
            }
        }
    }
}

@Composable
private fun ReportCard(report: MyReport, reasons: List<CatalogEntry>, today: LocalDate, now: Instant) {
    val clock = rememberChatClock()
    SentCard(
        look = reportContextLook(report.context),
        title = reportReasonLabel(report.reason, reasons),
        line = reportContextLabel(report.context),
        time = listTime(clock, report.decidedAt ?: report.filedAt, today, now, hoursToday = true),
        status = reportStateText(report.state),
        statusTint = when (report.state) {
            ReportState.Actioned -> StandTints.done
            ReportState.Reviewed -> StandTints.over
            else -> StandTints.waiting
        },
    )
}

@Composable
private fun Notes(reviewed: Boolean) {
    val t = AppTheme.template
    Column(
        Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(top = MyReportsLayout.top, bottom = MyReportsLayout.bottom),
        verticalArrangement = Arrangement.spacedBy(MyReportsLayout.gap),
    ) {
        PageNote(brandString(R.string.my_reports_private), AppIcons.Lock)
        if (reviewed) Text(brandString(R.string.my_reports_reviewed_note), style = t.type.bodySm.evenLines(), color = t.colors.text3, modifier = Modifier.padding(horizontal = Space.xs))
    }
}

/** The reason in the panel's words when it has them, the app's otherwise. */
@Composable
internal fun reportReasonLabel(reason: ReportReason, panel: List<CatalogEntry>): String =
    panel.firstOrNull { it.key == reason.wire }?.label?.takeIf { it.isNotBlank() } ?: brandString(
        when (reason) {
            ReportReason.Fake -> R.string.report_reason_fake
            ReportReason.Harassment -> R.string.report_reason_harassment
            ReportReason.Inappropriate -> R.string.report_reason_inappropriate
            ReportReason.Scam -> R.string.report_reason_scam
            ReportReason.Under18 -> R.string.report_reason_under_18
            ReportReason.Threat -> R.string.report_reason_threat
            ReportReason.Spam -> R.string.report_reason_spam
            ReportReason.ChildSafety -> R.string.report_reason_child_safety
            else -> R.string.report_reason_other
        },
    )

/** Where the report was sent from; none for a place this app does not know. */
@Composable
internal fun reportContextLabel(context: ReportContext): String? = when (context) {
    ReportContext.Profile -> R.string.my_reports_context_profile
    ReportContext.Chat -> R.string.my_reports_context_chat
    ReportContext.Photo -> R.string.my_reports_context_photo
    ReportContext.Call -> R.string.my_reports_context_call
    ReportContext.Social -> R.string.social_title
    ReportContext.Unknown -> null
}?.let { brandString(it) }

/** What stands for the place a report was sent from. */
@Composable
private fun reportContextLook(context: ReportContext): Look {
    val tints = AppTheme.template.tints
    return when (context) {
        ReportContext.Profile -> Look(AppIcons.Person, tints.violet)
        ReportContext.Chat -> Look(AppIcons.Message, tints.sky)
        ReportContext.Photo -> Look(AppIcons.Image, tints.rose)
        ReportContext.Call -> Look(AppIcons.Phone, tints.mint)
        ReportContext.Social -> Look(AppIcons.Wave, tints.sand)
        ReportContext.Unknown -> Look(PageIcons.Flag, tints.violet)
    }
}

/** An unknown state (a newer server) reads as still open: the team has not told this app more. */
@Composable
internal fun reportStateText(state: ReportState): String = brandString(
    when (state) {
        ReportState.Actioned -> R.string.my_reports_state_actioned
        ReportState.Reviewed -> R.string.my_reports_state_reviewed
        else -> R.string.my_reports_state_open
    },
)

private const val SKELETON_CARDS = 3

/** The notes under the cards (dp). */
private object MyReportsLayout {
    val top = 4.dp
    val bottom = 24.dp
    val gap = 8.dp
}
