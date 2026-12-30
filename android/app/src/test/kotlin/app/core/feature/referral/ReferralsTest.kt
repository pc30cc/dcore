package app.core.feature.referral

import app.core.common.Diag
import app.core.model.InstallCampaign
import app.core.model.Problem
import app.core.model.ReferralCodes
import app.core.model.ReferralInfo
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.storage.MemorySecretStore
import app.core.store.InstallReferrer
import app.core.testing.unsupportedApi
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Invite codes on the phone: read as the server makes them, kept from a link
 * or the store's referrer, claimed once the account exists, forgotten when
 * the server refuses them for good and tried again when it was not reached;
 * and whether one can still be given, asked no more often than it must be.
 */
class ReferralsTest {

    private class ClaimApi : ServerApi by unsupportedApi() {
        val claims = mutableListOf<String>()
        var answer: (String) -> Unit = {}
        var reads = 0
        var info: suspend () -> ReferralInfo = { ReferralInfo(enabled = true) }

        override suspend fun claimReferral(code: String) {
            claims += code
            answer(code)
        }

        override suspend fun referral(): ReferralInfo {
            reads++
            return info()
        }
    }

    private class Referrer(private val value: () -> String?) : InstallReferrer {
        var reads = 0

        override suspend fun read(): String? {
            reads++
            return value()
        }
    }

    private fun refused(status: Int, code: String) = ApiError.Http(status, Problem.of(status, code))

    @Test
    fun codesAreReadAsTheServerMakesThem() {
        assertEquals("K7M2Q9TX", ReferralCodes.normalize(" k7m2-q9tx "))
        assertEquals("H4WJ8NRB", ReferralCodes.normalize("H4WJ 8NRB"))
        // Too short or too long, or with a letter the server never uses (0, 1, I, L, O, U).
        assertNull(ReferralCodes.normalize("K7M2Q9T"))
        assertNull(ReferralCodes.normalize("K7M2Q9TXY"))
        for (bad in listOf("K7M2Q9T0", "K7M2Q9T1", "K7M2Q9TI", "K7M2Q9TL", "K7M2Q9TO", "K7M2Q9TU")) {
            assertNull(bad, ReferralCodes.normalize(bad))
        }

        assertEquals("K7M2Q9TX", ReferralCodes.fromLinkPath("/i/K7M2Q9TX"))
        assertEquals("K7M2Q9TX", ReferralCodes.fromLinkPath("/i/k7m2q9tx/"))
        assertNull(ReferralCodes.fromLinkPath("/x/K7M2Q9TX"))
        assertNull(ReferralCodes.fromLinkPath("/i/K7M2Q9TX/more"))
        assertNull(ReferralCodes.fromLinkPath("/i/"))
        assertNull(ReferralCodes.fromLinkPath(null))

        assertEquals("K7M2Q9TX", ReferralCodes.fromInstallReferrer("ref_K7M2Q9TX"))
        assertEquals("K7M2Q9TX", ReferralCodes.fromInstallReferrer("referrer=ref_k7m2q9tx"))
        assertEquals("H4WJ8NRB", ReferralCodes.fromInstallReferrer("utm_source=site&ref_H4WJ8NRB"))
        assertNull(ReferralCodes.fromInstallReferrer("utm_source=google-play&utm_medium=organic"))
        assertNull(ReferralCodes.fromInstallReferrer("ref_nope"))
        assertNull(ReferralCodes.fromInstallReferrer(null))
    }

    @Test
    fun aKeptCodeIsClaimedOnceAndForgottenOnlyWhenRefusedForGood() = runTest {
        val api = ClaimApi()
        val diag = Diag.Recording()
        val referrals = Referrals(api, MemorySecretStore(), InstallReferrer.None, diag)
        assertNull(referrals.claimPending())

        referrals.keep("not a code")
        assertNull(referrals.pending())
        assertEquals(0, referrals.kept.value)

        referrals.keep("k7m2-q9tx")
        assertEquals("K7M2Q9TX", referrals.pending())
        assertEquals(1, referrals.kept.value)

        // Not reached: kept for the next chance.
        api.answer = { throw ApiError.Network(java.io.IOException("offline")) }
        assertEquals(ClaimOutcome.Offline, referrals.claimPending())
        assertEquals("K7M2Q9TX", referrals.pending())
        assertEquals("I/Referral: invite code not claimed (Network)", diag.lines.single())

        api.answer = {}
        assertEquals(ClaimOutcome.Claimed, referrals.claimPending())
        assertNull(referrals.pending())
        assertNull(referrals.claimPending())
        assertEquals(listOf("K7M2Q9TX", "K7M2Q9TX"), api.claims)

        // Each answer the server will never change forgets the code.
        for ((status, code) in listOf(404 to Referrals.CODE_UNKNOWN, 409 to Referrals.CLAIMED, 410 to Referrals.TOO_LATE, 422 to Referrals.SELF)) {
            referrals.keep("H4WJ8NRB")
            api.answer = { throw refused(status, code) }
            assertEquals(ClaimOutcome.Refused(code), referrals.claimPending())
            assertNull(code, referrals.pending())
        }

        // A busy server, or too many tries in a short time, are worth another one.
        referrals.keep("H4WJ8NRB")
        for ((status, outcome) in listOf(503 to ClaimOutcome.Trouble, 429 to ClaimOutcome.TooFast)) {
            api.answer = { throw refused(status, "later") }
            assertEquals(outcome, referrals.claimPending())
            assertEquals("H4WJ8NRB", referrals.pending())
        }
        referrals.drop()
        assertNull(referrals.pending())
        referrals.keep("H4WJ8NRB")

        referrals.clear()
        assertNull(referrals.pending())
    }

    @Test
    fun aTypedCodeThatCannotBeOneIsNeverSent() = runTest {
        val api = ClaimApi()
        val referrals = Referrals(api, MemorySecretStore(), InstallReferrer.None, Diag.Silent)
        assertEquals(ClaimOutcome.Refused(Referrals.CODE_UNKNOWN), referrals.claim("12345678"))
        assertTrue(api.claims.isEmpty())
        assertEquals(ClaimOutcome.Claimed, referrals.claim(" h4wj-8nrb "))
        assertEquals(listOf("H4WJ8NRB"), api.claims)
    }

    private val until = Instant.parse("2027-01-08T00:00:00Z")

    @Test
    fun whetherACodeCanBeGivenIsAskedOnceAndNeverAgainAfterANo() = runTest {
        val api = ClaimApi()
        val store = MemorySecretStore()
        val referrals = Referrals(api, store, InstallReferrer.None, Diag.Silent)
        api.info = { throw ApiError.Network(java.io.IOException("offline")) }
        assertFalse(referrals.mayClaim())
        assertTrue(referrals.mayClaim(ifUnknown = true))
        api.info = { ReferralInfo(enabled = true, claimUntil = until) }
        assertTrue(referrals.mayClaim())
        assertTrue(referrals.mayClaim())
        assertEquals(3, api.reads)

        // They give one: that is a no from now on, on this phone and for later launches too.
        referrals.claim("H4WJ8NRB")
        assertFalse(referrals.mayClaim(ifUnknown = true))
        assertNull(referrals.known.value?.claimUntil)
        assertFalse(Referrals(api, store, InstallReferrer.None, Diag.Silent).mayClaim(ifUnknown = true))
        assertEquals(3, api.reads)

        // Another account on this phone is asked for itself.
        referrals.clear()
        assertTrue(referrals.mayClaim())
        assertEquals(4, api.reads)
    }

    @Test
    fun closedInvitesAreNotANoForLater() = runTest {
        val api = ClaimApi()
        val store = MemorySecretStore()
        api.info = { ReferralInfo(enabled = false) }
        assertFalse(Referrals(api, store, InstallReferrer.None, Diag.Silent).mayClaim(ifUnknown = true))
        api.info = { ReferralInfo(enabled = true, claimUntil = until) }
        assertTrue(Referrals(api, store, InstallReferrer.None, Diag.Silent).mayClaim())
    }

    @Test
    fun anAnswerThatIsLateDoesNotUndoWhatHappenedMeanwhile() = runTest {
        val api = ClaimApi()
        val referrals = Referrals(api, MemorySecretStore(), InstallReferrer.None, Diag.Silent)
        // Read before the code was given, answered after: no code can be given any more all the same.
        val before = CompletableDeferred<ReferralInfo>()
        api.info = { before.await() }
        val read = async(start = CoroutineStart.UNDISPATCHED) { referrals.info() }
        assertEquals(ClaimOutcome.Claimed, referrals.claim("H4WJ8NRB"))
        before.complete(ReferralInfo(enabled = true, code = "K7M2Q9TX", claimUntil = until))
        read.await()
        assertEquals("K7M2Q9TX", referrals.known.value?.code)
        assertNull(referrals.known.value?.claimUntil)

        // Read by one account, answered to the next: not theirs.
        val theirs = CompletableDeferred<ReferralInfo>()
        api.info = { theirs.await() }
        val late = async(start = CoroutineStart.UNDISPATCHED) { referrals.info() }
        referrals.clear()
        theirs.complete(ReferralInfo(enabled = true, code = "K7M2Q9TX"))
        late.await()
        assertNull(referrals.known.value)
    }

    @Test
    fun theStoresReferrerIsReadOncePerInstallAndALinkWins() = runTest {
        val api = ClaimApi()

        // A link opened before the referrer was read keeps its own code.
        val store = MemorySecretStore()
        val referrer = Referrer { "ref_H4WJ8NRB" }
        val first = Referrals(api, store, referrer, Diag.Silent)
        first.keep("K7M2Q9TX")
        first.readInstallReferrer()
        assertEquals("K7M2Q9TX", first.pending())
        assertEquals(1, referrer.reads)

        // Never read again on this install, even by the next launch.
        first.clear()
        Referrals(api, store, referrer, Diag.Silent).readInstallReferrer()
        assertEquals(1, referrer.reads)
        assertNull(first.pending())

        val fresh = Referrals(api, MemorySecretStore(), referrer, Diag.Silent)
        fresh.readInstallReferrer()
        assertEquals("H4WJ8NRB", fresh.pending())

        // A store that fails to answer is not asked again either.
        val failing = Referrer { throw IllegalStateException("no service") }
        val failingStore = MemorySecretStore()
        Referrals(api, failingStore, failing, Diag.Silent).readInstallReferrer()
        Referrals(api, failingStore, failing, Diag.Silent).readInstallReferrer()
        assertEquals(1, failing.reads)
        assertNull(Referrals(api, failingStore, failing, Diag.Silent).pending())
        assertTrue(api.claims.isEmpty())
    }

    @Test
    fun theInstallsCampaignTagsAreKeptOnceAndLoadedOnLaterLaunches() = runTest {
        val api = ClaimApi()
        val store = MemorySecretStore()
        val referrer = Referrer { "utm_source=google-play&utm_medium=organic&ref_H4WJ8NRB" }
        val first = Referrals(api, store, referrer, Diag.Silent)
        assertNull(first.campaign.value)
        first.readInstallReferrer()
        val tags = InstallCampaign(source = "google-play", medium = "organic")
        assertEquals(tags, first.campaign.value)
        assertEquals("H4WJ8NRB", first.pending())

        // The next launch does not ask the store again, and still has the tags.
        val later = Referrals(api, store, referrer, Diag.Silent)
        later.readInstallReferrer()
        assertEquals(1, referrer.reads)
        assertEquals(tags, later.campaign.value)

        // A build with no referrer (Bazaar) has no campaign to send.
        val bazaar = Referrals(api, MemorySecretStore(), InstallReferrer.None, Diag.Silent)
        bazaar.readInstallReferrer()
        assertNull(bazaar.campaign.value)

        // A referrer with only an invite code has no campaign either.
        val inviteOnly = Referrals(api, MemorySecretStore(), Referrer { "ref_H4WJ8NRB" }, Diag.Silent)
        inviteOnly.readInstallReferrer()
        assertNull(inviteOnly.campaign.value)
    }

    @Test
    fun aCodeGivenWhileInvitesAreClosedIsNotAWrongOne() = runTest {
        val api = ClaimApi()
        val referrals = Referrals(api, MemorySecretStore(), InstallReferrer.None, Diag.Silent)
        // Closed on the server a moment ago, which this phone has not heard: every code is unknown then.
        api.info = { ReferralInfo(enabled = false) }
        api.answer = { throw refused(404, Referrals.CODE_UNKNOWN) }
        referrals.keep("H4WJ8NRB")
        assertTrue(referrals.claimPending() is ClaimOutcome.Later)
        assertEquals("H4WJ8NRB", referrals.pending())

        // Open again, it is given, and until then the field for one comes back by itself.
        api.info = { ReferralInfo(enabled = true, claimUntil = until) }
        assertTrue(referrals.mayClaim())
        api.answer = {}
        assertEquals(ClaimOutcome.Claimed, referrals.claimPending())
    }
}
