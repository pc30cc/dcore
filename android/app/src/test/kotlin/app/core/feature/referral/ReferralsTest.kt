package app.core.feature.referral

import app.core.common.Diag
import app.core.model.InstallCampaign
import app.core.model.Problem
import app.core.model.ReferralCodes
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.storage.MemorySecretStore
import app.core.store.InstallReferrer
import app.core.testing.unsupportedApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Invite codes on the phone: read as the server makes them, kept from a link
 * or the store's referrer, claimed once the account exists, forgotten when
 * the server refuses them for good and tried again when it was not reached.
 */
class ReferralsTest {

    private class ClaimApi : ServerApi by unsupportedApi() {
        val claims = mutableListOf<String>()
        var answer: (String) -> Unit = {}

        override suspend fun claimReferral(code: String) {
            claims += code
            answer(code)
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

        // A busy server is worth another try.
        referrals.keep("H4WJ8NRB")
        api.answer = { throw refused(503, "unavailable") }
        assertEquals(ClaimOutcome.Offline, referrals.claimPending())
        assertEquals("H4WJ8NRB", referrals.pending())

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
}
