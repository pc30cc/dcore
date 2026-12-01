package app.core.push

import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Reports a tap on a campaign push (`POST /v1/campaigns/:id/opened`, always
 * 204): one report per tap, sent on [scope] so the screen the push opens
 * never waits for it. A failure that may not have reached the server (no
 * answer, a gateway failure) is sent once more after [retryDelayMs]; any
 * other answer is final. Nothing is shown and the id is never logged.
 */
class CampaignOpens(
    private val api: ServerApi,
    private val scope: CoroutineScope,
    private val diag: Diag,
    private val retryDelayMs: Long = RETRY_DELAY_MS,
) {
    /** Reports [campaignId] in the background; an id the server would refuse is not sent. */
    fun opened(campaignId: String): Job? {
        if (!CAMPAIGN_ID.matches(campaignId)) return null
        return scope.launch {
            for (attempt in 1..ATTEMPTS) {
                val failure = runCatchingUnlessCancelled { api.campaignOpened(campaignId) }.exceptionOrNull() ?: return@launch
                if (attempt == ATTEMPTS || !worthAnotherTry(failure)) {
                    diag.info(AREA, "campaign open not reported (${failure.javaClass.simpleName}, attempt $attempt)")
                    return@launch
                }
                delay(retryDelayMs)
            }
        }
    }

    private fun worthAnotherTry(e: Throwable): Boolean = when (e) {
        is ApiError.Network -> true
        is ApiError.Http -> e.status in GATEWAY && !e.isMaintenance
        else -> false
    }

    companion object {
        /** The first try and at most one more. */
        const val ATTEMPTS = 2
        const val RETRY_DELAY_MS = 5_000L

        /** As the route takes it: a decimal id of at most 10 digits. */
        private val CAMPAIGN_ID = Regex("^[1-9][0-9]{0,9}$")
        private val GATEWAY = setOf(502, 503, 504)
        private const val AREA = "Push"
    }
}
