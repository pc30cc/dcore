package app.core.feature.referral

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import app.core.common.Diag
import app.core.model.Problem
import app.core.model.ReferralInfo
import app.core.model.ReferralReward
import app.core.model.ReferralRewards
import app.core.model.WalletItem
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.storage.MemorySecretStore
import app.core.store.InstallReferrer
import app.core.testing.unsupportedApi
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The field for a friend's code: nothing is sent before they say so, unless
 * a link brought it; each refusal is said for what it is; what does not get
 * through at the end of sign-up is kept and sent later; and where no code
 * can be given nobody is asked for one.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CodeModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private class ClaimApi : ServerApi by unsupportedApi() {
        val claims = mutableListOf<String>()
        var claim: suspend (String) -> Unit = {}
        var info: suspend () -> ReferralInfo = { ReferralInfo(enabled = true, claimUntil = Instant.parse("2027-01-08T00:00:00Z")) }

        override suspend fun claimReferral(code: String) {
            claims += code
            claim(code)
        }

        override suspend fun referral(): ReferralInfo = info()
    }

    private val api = ClaimApi()
    private val referrals = Referrals(api, MemorySecretStore(), InstallReferrer.None, Diag.Silent)
    private val saved = SavedStateHandle()

    private fun test(block: suspend TestScope.(CodeModel) -> Unit) = runTest(dispatcher) {
        val model = CodeModel(referrals, saved, beyond = this)
        runCurrent()
        block(model)
        model.viewModelScope.cancel()
    }

    private fun refused(status: Int, code: String): suspend (String) -> Unit = { throw ApiError.Http(status, Problem.of(status, code)) }

    private val down: suspend (String) -> Unit = { throw ApiError.Network(IOException("down")) }

    @Test
    fun whatIsTypedIsSentOnlyWhenTheySaySo() = test { model ->
        for (text in listOf("h", "H4", "H4w", "H4Wj", "H4WJ8", "H4WJ8n", "H4WJ8NR")) model.write(text)
        assertEquals("H4WJ8NR", model.state.value.code)
        assertFalse(model.state.value.whole)
        model.send()
        runCurrent()
        assertTrue(api.claims.isEmpty())

        model.write("H4WJ8NRb")
        runCurrent()
        assertTrue(model.state.value.whole)
        assertTrue(api.claims.isEmpty())

        val answer = CompletableDeferred<Unit>()
        api.claim = { answer.await() }
        model.send()
        model.send()
        runCurrent()
        assertTrue(model.state.value.sending)
        // While it is on its way the letters stay as they are.
        model.write("K7M2")
        model.paste("K7M2Q9TX")
        assertEquals("H4WJ8NRB", model.state.value.code)
        answer.complete(Unit)
        runCurrent()
        assertEquals(listOf("H4WJ8NRB"), api.claims)
        val state = model.state.value
        assertTrue(state.saved && !state.sending)
        assertNull(state.problem)
        // Given once, there is none to give again.
        assertEquals("", saved.get<String>("invite.code"))
    }

    @Test
    fun aMessageIsPastedWhole() = test { model ->
        model.paste("یه اپ خوب پیدا کردم. تو هم بیا.\nhttps://link.example.com/i/H4WJ8NRB\nکد دعوتم: H4WJ8NRB")
        assertEquals("H4WJ8NRB", model.state.value.code)
        model.paste("سلام، خوبی؟")
        val state = model.state.value
        assertEquals(CodeProblem.NoCode, state.problem)
        assertEquals("H4WJ8NRB", state.code)
        assertEquals(1, state.refusals)
        // The next letter takes the word away again.
        model.write("H4WJ8NR")
        assertNull(model.state.value.problem)
    }

    @Test
    fun aKeyNoCodeHasIsRefusedEachTime() = test { model ->
        model.write("H4")
        model.write("H40")
        model.write("H4O")
        assertEquals(CodeProblem.WrongKey to 2, model.state.value.let { it.problem to it.refusals })
        assertEquals("H4", model.state.value.code)
    }

    @Test
    fun eachAnswerIsSaidForWhatItIs() = test { model ->
        model.write("H4WJ8NRB")
        var shaken = 0
        for ((answer, problem, over) in listOf(
            Triple(refused(404, Referrals.CODE_UNKNOWN), CodeProblem.Unknown, false),
            Triple(refused(422, Referrals.SELF), CodeProblem.Own, false),
            Triple(refused(410, Referrals.TOO_LATE), CodeProblem.Late, true),
            Triple(refused(409, Referrals.CLAIMED), CodeProblem.Taken, true),
        )) {
            api.claim = answer
            model.send()
            runCurrent()
            shaken++
            assertEquals(Triple(problem, over, shaken), model.state.value.let { Triple(it.problem, it.over, it.refusals) })
        }
        // Nothing they did: no shake, the letters stay, and the way to try again.
        for ((answer, problem) in listOf(down to CodeProblem.Offline, refused(429, "rate_limited") to CodeProblem.TooFast, refused(503, "unavailable") to CodeProblem.Trouble)) {
            api.claim = answer
            model.send()
            runCurrent()
            val state = model.state.value
            assertEquals(Triple(problem, false, shaken), Triple(state.problem, state.over, state.refusals))
            assertFalse(state.kept)
        }
        assertEquals("H4WJ8NRB", model.state.value.code)
        assertNull(referrals.pending())
    }

    @Test
    fun openedAnewAnOldAnswerIsGone() = test { model ->
        model.write("H4WJ8NRB")
        api.claim = refused(410, Referrals.TOO_LATE)
        model.send()
        runCurrent()
        model.open()
        assertEquals(CodeState(code = "H4WJ8NRB", info = model.state.value.info), model.state.value)
        api.claim = {}
        model.send()
        runCurrent()
        model.open()
        assertEquals("", model.state.value.code)
        assertFalse(model.state.value.saved)
    }

    @Test
    fun theLettersOutliveTheProcess() = test { model ->
        model.write("H4WJ")
        val next = CodeModel(referrals, saved, beyond = this)
        assertEquals("H4WJ", next.state.value.code)
        next.viewModelScope.cancel()
    }

    @Test
    fun atTheEndOfSignUpACodeThatCameWithALinkIsSavedByItself() = test { model ->
        referrals.keep("H4WJ8NRB")
        var left = 0
        model.arrive { left++ }
        runCurrent()
        assertEquals(listOf("H4WJ8NRB"), api.claims)
        assertTrue(model.state.value.saved)
        assertEquals("H4WJ8NRB", model.state.value.code)
        assertNull(referrals.pending())
        assertEquals(0, left)
    }

    @Test
    fun theAnswerSaysWhatALinksCodeBringsAndWaitsForThatOnlyAMoment() = test { model ->
        val gift = ReferralRewards(null, ReferralReward(WalletItem.Boost, 1))
        val asked = CompletableDeferred<ReferralInfo>()
        api.info = { asked.await() }
        referrals.keep("H4WJ8NRB")
        model.arrive {}
        advanceTimeBy(1_000)
        assertEquals("taken, and not said yet", listOf("H4WJ8NRB") to false, api.claims to model.state.value.saved)
        asked.complete(ReferralInfo(enabled = true, rewards = gift))
        runCurrent()
        assertEquals(true to gift, model.state.value.let { it.saved to it.info?.rewards })
    }

    @Test
    fun anAnswerIsNotHeldUpForWhatTheServerDoesNotSay() = test { model ->
        api.info = { awaitCancellation() }
        api.claim = down
        referrals.keep("H4WJ8NRB")
        model.arrive {}
        runCurrent()
        assertTrue("nothing is there to wait for", model.state.value.kept)
        api.claim = {}
        model.send(keeps = true)
        advanceTimeBy(2_000)
        assertEquals(true to null, model.state.value.let { it.saved to it.info })
    }

    @Test
    fun whatDoesNotGetThroughAtTheEndOfSignUpIsKeptForLater() = test { model ->
        model.write("H4WJ8NRB")
        api.claim = down
        model.send(keeps = true)
        runCurrent()
        assertTrue(model.state.value.kept)
        assertEquals("H4WJ8NRB", referrals.pending())
        // Another letter, and it is a new try.
        model.write("H4WJ8NR")
        assertFalse(model.state.value.kept)
        // The app sends it once it can.
        api.claim = {}
        assertEquals(ClaimOutcome.Claimed, referrals.claimPending())
        assertNull(referrals.pending())
    }

    @Test
    fun theAnswerStaysOnThePageWhenThePhoneIsTurned() = test { model ->
        referrals.keep("H4WJ8NRB")
        var left = 0
        model.arrive { left++ }
        runCurrent()
        assertTrue(model.state.value.saved)
        // The page is made again, over the same model.
        model.arrive { left++ }
        runCurrent()
        assertTrue(model.state.value.saved)
        assertEquals(listOf("H4WJ8NRB"), api.claims)
        assertEquals(0, left)
    }

    @Test
    fun aCodeThatWaitedWhenTheProcessWentIsSentAgain() = test { model ->
        api.claim = down
        model.write("H4WJ8NRB")
        model.send(keeps = true)
        runCurrent()
        api.claim = {}
        val next = CodeModel(referrals, saved, beyond = this)
        next.arrive {}
        runCurrent()
        assertTrue(next.state.value.saved)
        assertNull(referrals.pending())
        next.viewModelScope.cancel()
    }

    @Test
    fun aNoThatComesWhileTheirCodeIsOnItsWayTakesNothingAway() = test { model ->
        val asked = CompletableDeferred<ReferralInfo>()
        api.info = { asked.await() }
        var left = 0
        model.arrive { left++ }
        runCurrent()
        model.write("H4WJ8NRB")
        model.send(keeps = true)
        runCurrent()
        asked.complete(ReferralInfo(enabled = true))
        runCurrent()
        assertTrue(model.state.value.saved)
        assertEquals(0, left)
    }

    @Test
    fun aCodeTheyDoNotWantIsForgotten() = test { model ->
        referrals.keep("H4WJ8NRB")
        api.claim = refused(503, "unavailable")
        model.arrive {}
        runCurrent()
        assertEquals("H4WJ8NRB", referrals.pending())
        model.drop()
        runCurrent()
        assertNull(referrals.pending())
    }

    @Test
    fun whereNoCodeCanBeGivenNobodyIsAsked() = test { model ->
        api.info = { ReferralInfo(enabled = true) }
        var left = 0
        model.arrive { left++ }
        runCurrent()
        assertEquals(1, left)
        assertTrue(api.claims.isEmpty())
    }

    @Test
    fun whileTheServerSaysNothingTheQuestionStands() = test { model ->
        api.info = { throw ApiError.Network(IOException("down")) }
        var left = 0
        model.arrive { left++ }
        runCurrent()
        assertEquals(0, left)
        // Nor is it taken away from somebody who has begun to answer it.
        api.info = { ReferralInfo(enabled = true) }
        model.write("H4WJ8NRB")
        model.send(keeps = true)
        model.arrive { left++ }
        runCurrent()
        assertEquals(0, left)
        assertTrue(model.state.value.saved)
    }

    @Test
    fun whileInvitesAreClosedACodeIsNotCalledWrong() = test { model ->
        api.info = { ReferralInfo(enabled = false) }
        api.claim = refused(404, Referrals.CODE_UNKNOWN)
        model.paste("H4WJ8NRB")
        model.send(keeps = true)
        runCurrent()
        assertFalse(model.state.value.problem == CodeProblem.Unknown)
        assertTrue(model.state.value.kept)
        assertEquals("H4WJ8NRB", referrals.pending())
    }

    @Test
    fun aCodeOnItsWayOutlivesWhoeverDoesNotWaitForIt() = test { model ->
        api.claim = { awaitCancellation() }
        model.paste("H4WJ8NRB")
        model.send(keeps = true)
        runCurrent()
        assertTrue(model.state.value.sending)
        assertEquals("H4WJ8NRB", referrals.pending())
    }
}
