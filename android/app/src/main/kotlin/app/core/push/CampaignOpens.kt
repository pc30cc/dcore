package app.core.push

import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.model.PushData
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Reports a tap on a campaign push (`POST /v1/campaigns/:id/opened` with the
 * push's open proof, always 204): one report per tap, sent on [scope] so the
 * screen the push opens never waits for it. A failure that may not have
 * reached the server (no answer, a gateway failure) is sent once more after
 * [retryDelayMs]; any other answer is final. Nothing is shown, and neither
 * the id nor the proof is ever logged.
 *
 * A push without a proof (a test push, or one from a server that makes
 * none) is not reported: the server counts an open only with the proof made
 * for the signed-in person, so the report would count nothing.
 */
class CampaignOpens(
    private val api: ServerApi,
    private val scope: CoroutineScope,
    private val diag: Diag,
    private val retryDelayMs: Long = RETRY_DELAY_MS,
) {
    /**
     * Reports [campaignId] with [openSig] in the background, or nothing (null)
     * when the id is one the server would refuse or the proof is missing or
     * malformed.
     */
    fun opened(campaignId: String, openSig: String?): Job? {
        if (!CAMPAIGN_ID.matches(campaignId) || openSig == null || !PushData.CAMPAIGN_OPEN_SIG.matches(openSig)) return null
        return scope.launch {
            for (attempt in 1..ATTEMPTS) {
                val failure = runCatchingUnlessCancelled { api.campaignOpened(campaignId, openSig) }.exceptionOrNull() ?: return@launch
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
