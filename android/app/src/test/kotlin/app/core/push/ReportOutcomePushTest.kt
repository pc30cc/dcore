package app.core.push

import app.core.model.PushData
import app.core.model.PushTypes
import app.core.model.ReportState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * A decided report's push: its id is required, its outcome is acted on or
 * reviewed (anything else reads unknown, the push still opens the list), and
 * it goes to the account channel under one tag per report.
 */
class ReportOutcomePushTest {

    private fun parse(vararg pairs: Pair<String, String>) = PushData.parse(mapOf("type" to PushTypes.REPORT_OUTCOME, *pairs))

    @Test
    fun theOutcomeIsReadAndTheListOpens() {
        val push = parse("reportId" to "124581429953703937", "outcome" to "actioned") as PushData.ReportOutcome
        assertEquals(ReportState.Actioned, push.outcome)
        assertEquals(OpenTarget.MyReports, OpenTargets.of(push))
        assertEquals(PushChannels.ACCOUNT, NotificationTags.channel(push))
        assertEquals("report:124581429953703937", NotificationTags.of(push))
    }

    @Test
    fun withoutAValidIdThereIsNoPush() {
        assertNull(parse("outcome" to "reviewed"))
        assertNull(parse("reportId" to "0", "outcome" to "reviewed"))
        assertNull(parse("reportId" to "12a", "outcome" to "reviewed"))
    }

    @Test
    fun anOutcomeThisAppDoesNotKnowStillOpensTheList() {
        for (outcome in listOf("open", "", "upheld")) {
            val push = parse("reportId" to "7", "outcome" to outcome) as PushData.ReportOutcome
            assertEquals(outcome, ReportState.Unknown, push.outcome)
            assertEquals(OpenTarget.MyReports, OpenTargets.of(push))
            // A tap's extras carry no outcome the server did not send.
            assertEquals(mapOf("type" to PushTypes.REPORT_OUTCOME, "reportId" to "7"), OpenTargets.extras(push))
        }
        assertEquals(ReportState.Unknown, (parse("reportId" to "7") as PushData.ReportOutcome).outcome)
    }
}
