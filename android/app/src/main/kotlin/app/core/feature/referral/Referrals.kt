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

    /** Not taken this time: worth another try. */
    sealed interface Later : ClaimOutcome

    /** Not sent, or not answered. */
    data object Offline : Later

    /** Too many tries in a short time. */
    data object TooFast : Later

    /** Invites are closed for now: the server knows no code at all then, a right one no more than a wrong one. */
    data object Closed : Later

    /** The server is in trouble. */
    data object Trouble : Later
}

/**
 * Invite codes on their way to the server: one from an invite link or the
 * store's install referrer is kept on the phone (a plain value, never sent
 * anywhere else) until there is an account to claim it for, which the last
 * question of sign-up does, or the app once sign-up is finished; a code the
 * server refuses for good is forgotten, one that did not reach it is tried
 * again at the next chance.
 */
class Referrals(
    private val api: ServerApi,
    private val store: SecretStore,
    private val installReferrer: InstallReferrer,
    private val diag: Diag,
) {
    private val lock = Mutex()

    /** Another one after every sign-out ([clear]): an answer meant for the account before it is not kept for the next. */
    @Volatile
    private var account = Any()

    /** Another one once no code can be given any more: an answer asked for before that does not know it yet. */
    @Volatile
    private var claims = Any()

    private val _known = MutableStateFlow<ReferralInfo?>(null)

    /** The last answer of [info]: null before the first, and after signing out. */
    val known: StateFlow<ReferralInfo?> = _known.asStateFlow()

    /** The account's invite link and counts. */
    suspend fun info(): ReferralInfo {
        val asked = account to claims
        return api.referral().also { info ->
            lock.withLock {
                if (account !== asked.first) return@withLock
                _known.value = if (claims === asked.second) info else info.copy(claimUntil = null)
                // While invites are closed the server names no end: it may open again.
                if (info.enabled && info.claimUntil == null) store.write(CLAIM_OVER, "1")
            }
        }
    }

    /**
     * Whether this account may still use somebody's code, asked once in a
     * process, and never again on this phone once the answer was no: for
     * whoever offers the field without having the ticket's page open.
     * [ifUnknown] where the server cannot be asked.
     */
    suspend fun mayClaim(ifUnknown: Boolean = false): Boolean {
        // Read while invites were closed it says nothing for the day they are open again.
        known.value?.takeIf { it.enabled }?.let { return it.claimUntil != null }
        if (lock.withLock { store.read(CLAIM_OVER) } != null) return false
        val info = runCatchingUnlessCancelled { info() }.getOrNull() ?: return ifUnknown
        return info.claimUntil != null
    }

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

    /** Forgets the waiting code: its owner was asked and has none. */
    suspend fun drop() = lock.withLock { store.remove(PENDING) }

    /** Claims the waiting code, once sign-up is finished; null when there was none. */
    suspend fun claimPending(): ClaimOutcome? = pending()?.let { claim(it) }

    /** Sends [code] (as typed or kept). An answer that is final for it, or for any code, forgets the one that waited. */
    suspend fun claim(code: String): ClaimOutcome {
        val normalized = ReferralCodes.normalize(code) ?: return ClaimOutcome.Refused(CODE_UNKNOWN)
        val asked = account
        val answer = outcomeOf(runCatchingUnlessCancelled { api.claimReferral(normalized) }.exceptionOrNull())
        val outcome = if (answer == ClaimOutcome.Refused(CODE_UNKNOWN) && closed()) ClaimOutcome.Closed else answer
        val over = outcome.endsClaims()
        lock.withLock {
            if (account !== asked) return@withLock
            if (over || outcome !is ClaimOutcome.Later && store.read(PENDING) == normalized) store.remove(PENDING)
            if (over) {
                claims = Any()
                store.write(CLAIM_OVER, "1")
                _known.update { it?.copy(claimUntil = null) }
            }
        }
        return outcome
    }

    /** Whether a code is unknown only because invites were closed, which this phone may not have heard of yet. */
    private suspend fun closed(): Boolean = runCatchingUnlessCancelled { info() }.getOrNull()?.enabled == false

    private fun outcomeOf(failure: Throwable?): ClaimOutcome = when {
        failure == null -> ClaimOutcome.Claimed
        failure is ApiError.Http && failure.status in FINAL -> ClaimOutcome.Refused(failure.problem.code ?: CODE_UNKNOWN)
        else -> {
            diag.info(AREA, "invite code not claimed (${failure.javaClass.simpleName})")
            when {
                failure is ApiError.Network -> ClaimOutcome.Offline
                failure is ApiError.Http && failure.status == TOO_MANY -> ClaimOutcome.TooFast
                else -> ClaimOutcome.Trouble
            }
        }
    }

    /** Signed out: what was kept for this account goes with it. */
    suspend fun clear() = lock.withLock {
        account = Any()
        _known.value = null
        store.remove(PENDING)
        store.remove(CLAIM_OVER)
    }

    companion object {
        const val CODE_UNKNOWN = ProblemCodes.REFERRAL_CODE_UNKNOWN
        const val CLAIMED = ProblemCodes.REFERRAL_CLAIMED
        const val TOO_LATE = ProblemCodes.REFERRAL_TOO_LATE
        const val SELF = ProblemCodes.REFERRAL_SELF
        private val FINAL = setOf(404, 409, 410, 422)
        private const val TOO_MANY = 429
        private const val PENDING = "referral.pending"
        private const val CLAIM_OVER = "referral.claimOver"
        private const val REFERRER_READ = "referral.referrerRead"
        private const val CAMPAIGN = "install.campaign"
        private const val AREA = "Referral"
    }
}

/** After this one no code can be given any more: one was taken, now or before, or the days for it are over. */
internal fun ClaimOutcome.endsClaims(): Boolean =
    this == ClaimOutcome.Claimed || this is ClaimOutcome.Refused && (code == Referrals.CLAIMED || code == Referrals.TOO_LATE)
