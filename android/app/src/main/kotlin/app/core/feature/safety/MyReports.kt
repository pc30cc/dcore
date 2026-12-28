package app.core.feature.safety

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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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
import app.core.feature.chat.listTime
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.i18n.brandString
import app.core.model.CatalogEntry
import app.core.model.MyReport
import app.core.model.ReportContext
import app.core.model.ReportReason
import app.core.model.ReportState
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.components.AppBarTitle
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
 * The page: one card per report, newest first (what it was about, the
 * reason, where it stands and when it last moved); under them, that the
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
    val t = AppTheme.template
    Box(Modifier.fillMaxSize().background(t.colors.bg)) {
        Column(Modifier.fillMaxSize()) {
            PushedAppBar(onBack = onBack, clear = true) { AppBarTitle(brandString(R.string.my_reports_title)) }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    !state.loaded && !state.failed -> SkeletonReports()
                    !state.loaded -> Pane(
                        title = brandString(if (state.offline) R.string.error_offline else R.string.support_load_failed),
                        action = brandString(R.string.action_try_again),
                        onAction = onRetry,
                    )
                    state.items.isEmpty() -> Pane(
                        title = brandString(R.string.my_reports_empty_title),
                        body = brandString(R.string.my_reports_empty_body),
                        photo = R.drawable.empty_calm,
                    )
                    else -> LazyColumn(
                        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = MyReportsLayout.listTop),
                        verticalArrangement = Arrangement.spacedBy(MyReportsLayout.cardGap),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        items(state.items, key = { it.id }) { report -> ReportCard(report, reasons, today, now) }
                        item(key = "notes") { Notes(reviewed = state.items.any { it.state == ReportState.Reviewed }) }
                    }
                }
            }
        }
    }
}

/** A report: what it was about (small) over the reason; where it stands and when it last moved under them. */
@Composable
private fun ReportCard(report: MyReport, reasons: List<CatalogEntry>, today: LocalDate, now: Instant) {
    val clock = rememberChatClock()
    val time = listTime(clock, report.decidedAt ?: report.filedAt, today, now, hoursToday = true)
    SettingsGroup {
        SettingsRow(
            title = reportReasonLabel(report.reason, reasons),
            overline = reportContextLabel(report.context),
            subtitle = brandString(R.string.support_row_meta, reportStateText(report.state), time),
            end = RowEnd.None,
            minHeight = MyReportsLayout.row,
        )
    }
}

@Composable
private fun Notes(reviewed: Boolean) {
    val t = AppTheme.template
    Column(
        Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(start = Space.xs, end = Space.xs, top = MyReportsLayout.notesTop, bottom = MyReportsLayout.listBottom),
        verticalArrangement = Arrangement.spacedBy(MyReportsLayout.noteGap),
    ) {
        Text(brandString(R.string.my_reports_private), style = t.type.bodySm, color = t.colors.text2)
        if (reviewed) Text(brandString(R.string.my_reports_reviewed_note), style = t.type.bodySm, color = t.colors.text2)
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

/** An unknown state (a newer server) reads as still open: the team has not told this app more. */
@Composable
internal fun reportStateText(state: ReportState): String = brandString(
    when (state) {
        ReportState.Actioned -> R.string.my_reports_state_actioned
        ReportState.Reviewed -> R.string.my_reports_state_reviewed
        else -> R.string.my_reports_state_open
    },
)

/** A title, at most one line under it and the one thing that helps, centred. */
@Composable
private fun Pane(title: String, body: String? = null, action: String? = null, onAction: (() -> Unit)? = null, @DrawableRes photo: Int? = null) {
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
        EmptyState(title = title, body = body, action = action, onAction = onAction, photo = photo)
    }
}

@Composable
private fun SkeletonReports() {
    val t = AppTheme.template
    val loading = brandString(R.string.my_reports_title)
    Column(
        Modifier
            .fillMaxSize()
            .padding(start = Space.gutter, end = Space.gutter, top = MyReportsLayout.listTop)
            .clearAndSetSemantics { contentDescription = loading },
        verticalArrangement = Arrangement.spacedBy(MyReportsLayout.cardGap),
    ) {
        repeat(SKELETON_CARDS) {
            Box(Modifier.fillMaxWidth().height(MyReportsLayout.skeletonCard).skeleton(RoundedCornerShape(t.radii.card)))
        }
    }
}

private const val SKELETON_CARDS = 3

/** The page's layout on the design's phone (dp). */
internal object MyReportsLayout {
    val listTop = 8.dp
    val listBottom = 16.dp
    val cardGap = 12.dp
    val row = 64.dp
    val skeletonCard = 84.dp
    val notesTop = 4.dp
    val noteGap = 8.dp
}
