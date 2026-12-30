package app.core.feature.settings

import androidx.lifecycle.viewModelScope
import app.core.common.FakeClock
import app.core.feature.auth.CodeError
import app.core.feature.auth.PhoneNumbers
import app.core.feature.auth.SendError
import app.core.model.OtpChallenge
import app.core.model.OtpChannel
import app.core.model.PhoneStartRequest
import app.core.net.SampleApi
import app.core.net.ServerApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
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
 * The number change from Settings: the request the sign-in's number page
 * makes, but to `/v1/me/phone/start` and `/verify`; a right code keeps the number and closes;
 * a number another account holds uses the code up and sends the person back
 * to the number; back from the number closes.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneChangeModelTest {

    private val clock = FakeClock()
    private val dispatcher = StandardTestDispatcher()
    private val iran = PhoneNumbers.country("IR")!!

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    /** The sample backend, with what the number page sent. */
    private class Recording(val sample: SampleApi) : ServerApi by sample {
        val starts = mutableListOf<PhoneStartRequest>()

        override suspend fun startPhoneChange(request: PhoneStartRequest): OtpChallenge {
            starts += request
            return sample.startPhoneChange(request)
        }
    }

    private fun TestScope.model(api: ServerApi, current: String? = "+989121234567", kept: MutableList<String> = mutableListOf()) =
        PhoneChangeModel(
            api = api,
            clock = clock,
            locale = { "fa" },
            appHash = { "Abc123XyZ_0" },
            defaultCountry = PhoneNumbers.country("TR")!!,
            current = { current },
            remember = { kept += it },
        ).also { runCurrent() }

    @Test
    fun aRightCodeKeepsTheNumberAndCloses() = runTest(dispatcher) {
        val api = Recording(SampleApi(clock = clock))
        val kept = mutableListOf<String>()
        val model = model(api, kept = kept)
        // The field starts on the known number's country, and the page says it replaces that number.
        assertEquals(iran, model.state.value.otp.country)
        assertEquals("+989121234567", model.state.value.current)
        assertFalse("nothing to go back to on the number", model.back())

        model.phoneChanged("0912 765 4321")
        model.sendCode()
        runCurrent()
        assertEquals(listOf(PhoneStartRequest("+989127654321", "fa", null, "Abc123XyZ_0")), api.starts)
        assertTrue(model.state.value.otp.onCodeStep)
        assertEquals(listOf("me.phone.start"), api.sample.requestLog.filter { it.startsWith("me.phone") || it.startsWith("auth.") })

        model.codeChanged("123456")
        runCurrent()
        assertEquals(listOf("+989127654321"), kept)
        assertTrue(model.state.value.success)
        assertFalse("the tick is seen first", model.state.value.done)
        assertFalse("no going back once it is kept", model.back())
        advanceTimeBy(500)
        runCurrent()
        assertTrue(model.state.value.done)
        assertEquals("+989127654321", model.state.value.current)
        model.viewModelScope.cancel()
    }

    /** [sample] on a slow line: it does what it is asked at once, and its answer waits for [arrive]. */
    private class Slow(private val sample: SampleApi) : ServerApi by sample {
        private val line = mutableListOf<CompletableDeferred<Unit>>()

        /** Whether answers wait at all. */
        var slow = false

        fun arrive() = line.onEach { it.complete(Unit) }.clear()

        private suspend fun <T> late(answer: suspend () -> T): T {
            val result = runCatching { answer() }
            if (slow) CompletableDeferred<Unit>().also { line += it }.await()
            return result.getOrThrow()
        }

        override suspend fun startPhoneChange(request: PhoneStartRequest): OtpChallenge = late { sample.startPhoneChange(request) }

        override suspend fun verifyPhoneChange(challengeId: String, code: String) = late { sample.verifyPhoneChange(challengeId, code) }
    }

    @Test
    fun aCodeSentAgainWhileTheNumberIsBeingCorrectedDoesNotBringTheOldOneBack() = runTest(dispatcher) {
        val api = Slow(SampleApi(clock = clock))
        val model = model(api)
        model.phoneChanged("09127654321")
        model.sendCode()
        runCurrent()
        clock.advance(61_000)
        api.slow = true
        model.resend()
        runCurrent()
        assertTrue(model.state.value.otp.sending)
        assertTrue(model.back())
        model.phoneChanged("09351112233")
        api.arrive()
        runCurrent()
        assertFalse(model.state.value.otp.onCodeStep)
        assertEquals("09351112233", model.state.value.otp.phoneInput)
        assertTrue(model.state.value.otp.canSend)
        api.slow = false
        model.sendCode()
        runCurrent()
        assertEquals("+989351112233", model.state.value.otp.challenge?.e164)
        model.viewModelScope.cancel()
    }

    @Test
    fun aLateRefusalSaysNothingAboutTheNextNumbersCode() = runTest(dispatcher) {
        val api = Slow(SampleApi(clock = clock))
        val model = model(api)
        model.phoneChanged("09127654321")
        model.sendCode()
        runCurrent()
        api.slow = true
        model.codeChanged("000000")
        runCurrent()
        assertTrue(model.back())
        api.slow = false
        model.phoneChanged("09351112233")
        model.sendCode()
        runCurrent()
        model.codeChanged("12")
        api.arrive()
        runCurrent()
        assertTrue(model.state.value.otp.onCodeStep)
        assertNull(model.state.value.otp.codeError)
        assertEquals("12", model.state.value.otp.code)
        model.viewModelScope.cancel()
    }

    @Test
    fun aNumberAnotherAccountHoldsSendsThePersonBackToTheNumber() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val kept = mutableListOf<String>()
        val model = model(api, kept = kept)
        model.phoneChanged("09120000001")
        model.sendCode()
        runCurrent()
        model.codeChanged("123456")
        runCurrent()
        val otp = model.state.value.otp
        assertEquals(CodeError.Taken, otp.codeError)
        assertEquals("", otp.code)
        assertFalse(model.state.value.success)
        assertTrue(kept.isEmpty())
        // The code is used up: typing again sends nothing.
        model.codeChanged("123456")
        runCurrent()
        assertEquals(1, api.requestLog.count { it == "me.phone.verify" })

        assertTrue(model.back())
        assertFalse(model.state.value.otp.onCodeStep)
        assertNull(model.state.value.otp.codeError)
        assertEquals("the number stays, to be corrected", "09120000001", model.state.value.otp.phoneInput)
        model.viewModelScope.cancel()
    }

    @Test
    fun aWrongCodeIsTheSignInsAndARefusedNumberStaysOnTheNumberPage() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val model = model(api, current = null)
        assertNull("no number known: it is added", model.state.value.current)
        assertEquals("TR", model.state.value.otp.country.iso)

        // A country the service does not send to: said on the number page.
        model.phoneChanged("+1 202 555 0143")
        model.sendCode()
        runCurrent()
        assertEquals(SendError.NotAllowed, model.state.value.otp.sendError)
        assertFalse(model.state.value.otp.onCodeStep)

        model.phoneChanged("+90 532 123 4567")
        model.sendCode()
        runCurrent()
        assertEquals(OtpChannel.Sms, model.state.value.otp.challenge?.channel)
        model.codeChanged("000000")
        runCurrent()
        assertTrue(model.state.value.otp.codeError is CodeError.Wrong)
        model.codeChanged("123456")
        runCurrent()
        assertTrue(model.state.value.success)
        model.viewModelScope.cancel()
    }
}
