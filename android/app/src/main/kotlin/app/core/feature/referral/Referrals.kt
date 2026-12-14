package app.core.feature.referral

import android.content.Intent
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.model.InstallCampaign
import app.core.model.InstallSource
import app.core.model.ProblemCodes
import app.core.model.ReferralCodes
import app.core.model.ReferralInfo
import app.core.model.Wire
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.storage.SecretStore
import app.core.store.InstallReferrer
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** How entering an invite code went. */
sealed interface ClaimOutcome {
    data object Claimed : ClaimOutcome

    /** The server will never take it (unknown, this account's own, too late, already invited). */
    data class Refused(val code: String) : ClaimOutcome

    /** Not sent or not answered: worth another try. */
    data object Offline : ClaimOutcome
}

/**
 * Invite codes on their way to the server: one from an invite link or the
 * store's install referrer is kept on the phone (a plain value, never sent
 * anywhere else) until the account exists and has finished sign-up, then
 * claimed once; a code the server refuses for good is forgotten, one that
 * did not reach it is tried again at the next chance.
 */
class Referrals(
    private val api: ServerApi,
    private val store: SecretStore,
    private val installReferrer: InstallReferrer,
    private val diag: Diag,
) {
    private val lock = Mutex()

    /** The account's invite link and counts. */
    suspend fun info(): ReferralInfo = api.referral()

    /** Keeps the code of an invite link the app was opened with; true when [intent] was one. */
    suspend fun keepFrom(intent: Intent?): Boolean {
        if (intent?.action != Intent.ACTION_VIEW) return false
        val data = intent.data ?: return false
        if (data.scheme != "https") return false
        val code = ReferralCodes.fromLinkPath(data.path) ?: return false
        keep(code)
        return true
    }

    private val _campaign = MutableStateFlow<InstallCampaign?>(null)

    /** The install's campaign tags, for sign-up to send; null until read or when the store gave none. */
    val campaign: StateFlow<InstallCampaign?> = _campaign.asStateFlow()

    /**
     * The install referrer's code and campaign tags, read once per install (the
     * store keeps answering the same for 90 days); later launches load the kept tags.
     */
    suspend fun readInstallReferrer() {
        val first = lock.withLock {
            if (store.read(REFERRER_READ) == "1") return@withLock false
            store.write(REFERRER_READ, "1")
            true
        }
        if (!first) {
            _campaign.value = store.read(CAMPAIGN)?.let { kept ->
                runCatching { Wire.json.decodeFromString(InstallCampaign.serializer(), kept) }.getOrNull()
            }
            return
        }
        val referrer = runCatchingUnlessCancelled { installReferrer.read() }.getOrNull()
        InstallSource.campaign(referrer)?.let { tags ->
            store.write(CAMPAIGN, Wire.json.encodeToString(InstallCampaign.serializer(), tags))
            _campaign.value = tags
        }
        val code = ReferralCodes.fromInstallReferrer(referrer)
        // An invite link opened later wins over the install's own referrer.
        if (code != null) lock.withLock { if (store.read(PENDING) == null) store.write(PENDING, code) }
    }

    private val _kept = MutableStateFlow(0)

    /** Counts the codes kept in this process: a signed-in app claims again when it moves. */
    val kept: StateFlow<Int> = _kept.asStateFlow()

    suspend fun keep(code: String) {
        val normalized = ReferralCodes.normalize(code) ?: return
        lock.withLock { store.write(PENDING, normalized) }
        _kept.update { it + 1 }
    }

    /** The code waiting to be claimed, if any. */
    suspend fun pending(): String? = lock.withLock { store.read(PENDING) }

    /** Claims the waiting code, once sign-up is finished; null when there was none. */
    suspend fun claimPending(): ClaimOutcome? {
        val code = pending() ?: return null
        return claim(code).also { outcome -> if (outcome !is ClaimOutcome.Offline) lock.withLock { store.remove(PENDING) } }
    }

    /** Sends [code] (as typed or kept). */
    suspend fun claim(code: String): ClaimOutcome {
        val normalized = ReferralCodes.normalize(code) ?: return ClaimOutcome.Refused(CODE_UNKNOWN)
        val failure = runCatchingUnlessCancelled { api.claimReferral(normalized) }.exceptionOrNull() ?: return ClaimOutcome.Claimed
        return when {
            failure is ApiError.Http && failure.status in FINAL -> ClaimOutcome.Refused(failure.problem.code ?: CODE_UNKNOWN)
            else -> {
                diag.info(AREA, "invite code not claimed (${failure.javaClass.simpleName})")
                ClaimOutcome.Offline
            }
        }
    }

    /** Signed out: a code kept for this account goes with it. */
    suspend fun clear() = lock.withLock { store.remove(PENDING) }

    companion object {
        const val CODE_UNKNOWN = ProblemCodes.REFERRAL_CODE_UNKNOWN
        const val CLAIMED = ProblemCodes.REFERRAL_CLAIMED
        const val TOO_LATE = ProblemCodes.REFERRAL_TOO_LATE
        const val SELF = ProblemCodes.REFERRAL_SELF
        private val FINAL = setOf(404, 409, 410, 422)
        private const val PENDING = "referral.pending"
        private const val REFERRER_READ = "referral.referrerRead"
        private const val CAMPAIGN = "install.campaign"
        private const val AREA = "Referral"
    }
}
