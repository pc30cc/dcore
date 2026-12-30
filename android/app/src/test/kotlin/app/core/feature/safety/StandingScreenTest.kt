package app.core.feature.safety

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.main.WarningDialog
import app.core.model.Appeal
import app.core.model.AppealStatus
import app.core.model.ModerationAction
import app.core.model.ModerationKind
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.time.Duration
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * «وضعیت حساب»: each action with its kind, dates, reason and where its
 * appeal stands; «اعتراض» only while it can take one, sent from its sheet;
 * nothing at all reads as good standing; a failed read offers a retry. The
 * warning that arrives in the app says why and leads here.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class StandingScreenTest {

    @get:Rule val compose = createComposeRule()

    private val now = Instant.parse("2026-12-12T12:00:00Z")
    private val calls = mutableListOf<String>()

    private fun daysAgo(days: Long) = now.minus(Duration.ofDays(days))

    private fun show(state: StandingState) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                StandingScreen(
                    state = state,
                    onBack = {},
                    onRetry = { calls += "retry" },
                    onAppeal = { id, body -> calls += "appeal:$id:$body" },
                    now = now,
                )
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun eachActionSaysWhatItIsWhyAndWhereItsAppealStands() {
        val suspension = ModerationAction(
            "a1", ModerationKind.Suspension, "Repeated reports of harassment.",
            startsAt = daysAgo(1), endsAt = now.plus(Duration.ofDays(6)),
        )
        val warning = ModerationAction(
            "a2", ModerationKind.Warning, "Please keep messages respectful.", startsAt = daysAgo(10),
            appeal = Appeal("p1", AppealStatus.Upheld, decisionText = "The messages broke our rules."),
        )
        val lifted = ModerationAction("a3", ModerationKind.Ban, "Spam.", startsAt = daysAgo(40), revokedAt = daysAgo(30))
        val ended = ModerationAction("a4", ModerationKind.Suspension, "", startsAt = daysAgo(60), endsAt = daysAgo(53))
        show(StandingState(items = listOf(suspension, warning, lifted, ended), loaded = true))

        compose.onAllNodes(hasText("Suspension")).assertCountEquals(2)
        compose.onAllNodes(hasText("Warning")).assertCountEquals(1)
        compose.onAllNodes(hasText("Ban")).assertCountEquals(1)
        compose.onAllNodes(hasText("Repeated reports of harassment.")).assertCountEquals(1)
        compose.onAllNodes(hasText("until", substring = true)).assertCountEquals(1)
        compose.onAllNodes(hasText("ended", substring = true)).assertCountEquals(1)
        compose.onAllNodes(hasText("Your appeal was reviewed. The decision stands.")).assertCountEquals(1)
        compose.onAllNodes(hasText("The messages broke our rules.")).assertCountEquals(1)
        compose.onAllNodes(hasText("Lifted by our team.")).assertCountEquals(1)
        // Only the suspension in force takes an appeal: the warning had its one, the others are over.
        compose.onAllNodes(hasText("Appeal")).assertCountEquals(1)
    }

    @Test
    fun anAppealIsWrittenInItsSheetAndSent() {
        val warning = ModerationAction("a2", ModerationKind.Warning, "Please keep messages respectful.", startsAt = daysAgo(2))
        show(StandingState(items = listOf(warning), loaded = true))
        compose.onNode(hasText("Appeal")).performClick()
        compose.onAllNodes(hasText("Appeal this decision")).assertCountEquals(1)
        compose.onNode(hasSetTextAction()).performTextInput("It was a joke between friends.")
        compose.onNode(hasText("Send appeal")).performClick()
        assertEquals(listOf("appeal:a2:It was a joke between friends."), calls)
    }

    @Test
    fun aSentAppealClosesItsSheet() {
        val warning = ModerationAction("a2", ModerationKind.Warning, "Please keep messages respectful.", startsAt = daysAgo(2))
        var state by mutableStateOf(StandingState(items = listOf(warning), loaded = true))
        compose.setContent {
            AppTheme(template = Templates.White) {
                StandingScreen(state, onBack = {}, onRetry = {}, onAppeal = { _, _ -> }, onSentShown = { calls += "shown" }, now = now)
            }
        }
        compose.waitForIdle()
        compose.onNode(hasText("Appeal")).performClick()
        compose.onAllNodes(hasText("Appeal this decision")).assertCountEquals(1)
        state = state.copy(sent = "a2", items = listOf(warning.copy(appeal = Appeal("p2", AppealStatus.Open))))
        compose.waitForIdle()
        compose.onAllNodes(hasText("Appeal this decision")).assertCountEquals(0)
        assertEquals(listOf("shown"), calls)
    }

    @Test
    fun noActionReadsAsGoodStanding() {
        show(StandingState(loaded = true))
        compose.onAllNodes(hasText("Your account is in good standing")).assertCountEquals(1)
        compose.onAllNodes(hasText("A warning or restriction from our team would show here, with the reason.")).assertCountEquals(1)
    }

    @Test
    fun aFailedReadOffersARetry() {
        show(StandingState(failed = true))
        compose.onAllNodes(hasText("Something got stuck")).assertCountEquals(1)
        compose.onNode(hasText("Try again")).performClick()
        assertEquals(listOf("retry"), calls)
    }

    @Test
    fun anActionTakesOneAppealWhileItStands() {
        val open = ModerationAction("a", ModerationKind.Suspension, startsAt = daysAgo(1), endsAt = now.plusSeconds(60))
        assertTrue(open.appealable(now))
        assertFalse(open.copy(endsAt = now).appealable(now))
        assertFalse(open.copy(revokedAt = now).appealable(now))
        assertFalse(open.copy(appeal = Appeal("p", AppealStatus.Open)).appealable(now))
        assertTrue(open.copy(kind = ModerationKind.Ban, endsAt = null).appealable(now))
    }

    @Test
    fun theWarningSaysWhyAndLeadsToTheStatusPage() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                WarningDialog(
                    reason = "Please keep messages respectful.",
                    onDetails = { calls += "details" },
                    onDismiss = { calls += "ok" },
                )
            }
        }
        compose.onAllNodes(hasText("A warning from our team")).assertCountEquals(1)
        compose.onAllNodes(hasText("Please keep messages respectful.")).assertCountEquals(1)
        compose.onNode(hasText("See details")).performClick()
        assertEquals(listOf("details"), calls)
    }
}
