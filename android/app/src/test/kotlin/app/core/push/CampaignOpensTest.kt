package app.core.push

import app.core.common.Diag
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/** One report per tap, in the background: tried once more only after a failure that may not have reached the server. */
@OptIn(ExperimentalCoroutinesApi::class)
class CampaignOpensTest {

    private class OpensApi : ServerApi by unsupportedApi() {
        val sent = mutableListOf<String>()
        val failures = ArrayDeque<Throwable>()
        var hold: CompletableDeferred<Unit>? = null

        override suspend fun campaignOpened(campaignId: String) {
            sent += campaignId
            hold?.await()
            failures.removeFirstOrNull()?.let { throw it }
        }
    }

    private val diag = Diag.Recording()

    @Test
    fun aTapIsReportedOnce() = runTest {
        val api = OpensApi()
        CampaignOpens(api, this, diag).opened("42")
        advanceUntilIdle()
        assertEquals(listOf("42"), api.sent)
        assertTrue(diag.lines.isEmpty())
    }

    @Test
    fun theReportNeverHoldsUpTheCaller() = runTest {
        val api = OpensApi().apply { hold = CompletableDeferred() }
        val job = CampaignOpens(api, this, diag).opened("42")!!
        runCurrent()
        // The tap has returned and the destination opened; the report is still on its way.
        assertEquals(listOf("42"), api.sent)
        assertFalse(job.isCompleted)
        api.hold!!.complete(Unit)
        advanceUntilIdle()
        assertTrue(job.isCompleted)
    }

    @Test
    fun noAnswerIsTriedOnceMoreAndNoMore() = runTest {
        val api = OpensApi()
        repeat(3) { api.failures += ApiError.Network(IOException("reset")) }
        CampaignOpens(api, this, diag, retryDelayMs = 5_000).opened("42")
        runCurrent()
        assertEquals(1, api.sent.size)
        advanceTimeBy(4_999)
        runCurrent()
        assertEquals("no second try before the wait", 1, api.sent.size)
        advanceUntilIdle()
        assertEquals(listOf("42", "42"), api.sent)
        // Logged without the id.
        assertEquals(1, diag.lines.size)
        assertFalse(diag.lines.single().contains("42"))
    }

    @Test
    fun aGatewayFailureIsTriedOnceMoreAndTheSecondTryCounts() = runTest {
        val api = OpensApi()
        api.failures += ApiError.Http(502, Problem(502, null))
        CampaignOpens(api, this, diag, retryDelayMs = 10).opened("7")
        advanceUntilIdle()
        assertEquals(listOf("7", "7"), api.sent)
        assertTrue(diag.lines.isEmpty())
    }

    @Test
    fun anAnswerOfTheServerIsFinal() = runTest {
        for (failure in listOf(
            ApiError.Http(429, Problem(429, ProblemCodes.RATE_LIMITED)),
            ApiError.Http(403, Problem(403, ProblemCodes.ACCOUNT_SUSPENDED)),
            ApiError.Http(503, Problem(503, ProblemCodes.MAINTENANCE)),
            ApiError.Http(500, Problem(500, null)),
            ApiError.Unauthorized(null),
        )) {
            val api = OpensApi()
            api.failures += failure
            CampaignOpens(api, this, diag, retryDelayMs = 10).opened("42")
            advanceUntilIdle()
            assertEquals("$failure", listOf("42"), api.sent)
        }
    }

    @Test
    fun anIdTheRouteWouldRefuseIsNotSent() = runTest {
        val api = OpensApi()
        val opens = CampaignOpens(api, this, diag)
        for (bad in listOf("", "0", "042", "12345678901", "4a", "../x")) assertNull(bad, opens.opened(bad))
        assertTrue(opens.opened("1234567890") != null)
        advanceUntilIdle()
        assertEquals(listOf("1234567890"), api.sent)
    }
}
