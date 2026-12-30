package app.core.feature.safety

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.settings.HelpSheet
import app.core.model.CatalogEntry
import app.core.model.MyReport
import app.core.model.ReportContext
import app.core.model.ReportReason
import app.core.model.ReportState
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.ZoneId

/**
 * «گزارش‌هایم»: one card per report with what it was about, the reason (the
 * panel's words first) and where it stands; that the person reported is
 * never told who reported them; what «بررسی شد» means only when one reads
 * so; an empty page and a failed read with its retry. Help opens it.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class MyReportsScreenTest {

    @get:Rule val compose = createComposeRule()

    private val now = Instant.parse("2026-12-12T12:00:00Z")
    private val retries = mutableListOf<Unit>()

    private fun report(id: String, context: ReportContext, reason: ReportReason, state: ReportState, daysAgo: Long) = MyReport(
        id = id,
        filedAt = now.minusSeconds(daysAgo * 86_400 + 3_600),
        context = context,
        reason = reason,
        state = state,
        decidedAt = if (state == ReportState.Open) null else now.minusSeconds(daysAgo * 86_400),
    )

    private val all = listOf(
        report("3", ReportContext.Chat, ReportReason.Harassment, ReportState.Open, 0),
        report("2", ReportContext.Profile, ReportReason.Fake, ReportState.Actioned, 3),
        report("1", ReportContext.Photo, ReportReason.Inappropriate, ReportState.Reviewed, 5),
    )

    private fun show(state: MyReportsState, reasons: List<CatalogEntry> = emptyList()) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                MyReportsScreen(
                    state = state,
                    reasons = reasons,
                    onBack = {},
                    onRetry = { retries += Unit },
                    now = now,
                    today = now.atZone(ZoneId.systemDefault()).toLocalDate(),
                )
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun eachReportShowsWhatItWasAboutAndWhereItStands() {
        show(MyReportsState(items = all, loaded = true))
        for (text in listOf("Chat", "Profile", "Photo", "Harassment or bullying", "Fake profile", "Inappropriate messages or photos")) {
            compose.onAllNodes(hasText(text)).assertCountEquals(1)
        }
        compose.onAllNodes(hasText("Being reviewed", substring = true)).assertCountEquals(1)
        compose.onAllNodes(hasText("Action taken", substring = true)).assertCountEquals(1)
        compose.onAllNodes(hasText("Reviewed")).assertCountEquals(1)
        compose.onAllNodes(hasText("The person you reported is never told who reported them.")).assertCountEquals(1)
        compose.onAllNodes(hasText("“Reviewed” means", substring = true)).assertCountEquals(1)
    }

    @Test
    fun thePanelsWordsForAReasonComeFirst() {
        show(MyReportsState(items = all.take(1), loaded = true), reasons = listOf(CatalogEntry("harassment", "Bothering me")))
        compose.onAllNodes(hasText("Bothering me")).assertCountEquals(1)
        compose.onAllNodes(hasText("Harassment or bullying")).assertCountEquals(0)
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun withNothingReviewedTheNoteAboutItIsNotThere() {
        show(MyReportsState(items = all.take(2), loaded = true))
        compose.onAllNodes(hasText("در حال بررسی", substring = true)).assertCountEquals(1)
        compose.onAllNodes(hasText("اقدام شد", substring = true)).assertCountEquals(1)
        compose.onAllNodes(hasText("گفتگو")).assertCountEquals(1)
        compose.onAllNodes(hasText("«بررسی شد» یعنی", substring = true)).assertCountEquals(0)
        compose.onAllNodes(hasText("به کسی که گزارشش کردی هیچ‌وقت گفته نمی‌شه کی گزارشش داده.")).assertCountEquals(1)
    }

    @Test
    fun anEmptyPageSaysHowToReport() {
        show(MyReportsState(loaded = true))
        compose.onAllNodes(hasText("You haven’t reported anyone")).assertCountEquals(1)
        compose.onAllNodes(hasText("If someone bothers you, report them from their profile or your chat.")).assertCountEquals(1)
    }

    @Test
    fun aFailedFirstReadOffersARetry() {
        show(MyReportsState(failed = true, offline = true))
        compose.onAllNodes(hasText("You’re offline")).assertCountEquals(1)
        compose.onNode(hasText("Try again")).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(1, retries.size)
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun helpOpensTheReports() {
        val opened = mutableListOf<String>()
        compose.setContent {
            AppTheme(template = Templates.White) {
                HelpSheet(
                    supportEmail = "",
                    onDismiss = {},
                    onEmail = {},
                    onRate = {},
                    onUpdates = {},
                    onSafety = { opened += "safety" },
                    onReports = { opened += "reports" },
                )
            }
        }
        compose.waitForIdle()
        compose.onNode(hasText("گزارش‌هایم")).performSemanticsAction(SemanticsActions.OnClick)
        // The sheet slides away first, then the page opens.
        compose.waitForIdle()
        assertEquals(listOf("reports"), opened)
    }
}
