package app.core.feature.settings

import android.app.Activity
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.GoogleNonce
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.SignInMethods
import app.core.model.SignInPhone
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.store.ExternalSignIn
import app.core.store.ExternalSignInResult
import app.core.testing.unsupportedApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import java.io.IOException

/**
 * Settings → account → Google: read the ways in, add the picked account
 * bound to the server's nonce, remove it only after a confirmation and only
 * while a number remains, and say what each refusal means.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(AndroidJUnit4::class)
class GoogleLinkModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val activity: Activity by lazy { Robolectric.buildActivity(Activity::class.java).get() }

    private class Api : ServerApi by unsupportedApi() {
        var methods = SignInMethods(phone = SignInPhone("67"), google = false)
        var methodsError: ApiError? = null
        var linkError: ApiError? = null
        var unlinkError: ApiError? = null
        val log = mutableListOf<String>()

        override suspend fun signInMethods(): SignInMethods {
            log += "read"
            methodsError?.let { throw it }
            return methods
        }

        override suspend fun googleNonce(): GoogleNonce {
            log += "nonce"
            return GoogleNonce(nonceId = "n1", nonce = "value-1")
        }

        override suspend fun linkGoogle(idToken: String, nonceId: String) {
            log += "link:$idToken:$nonceId"
            linkError?.let { throw it }
            methods = methods.copy(google = true)
        }

        override suspend fun unlinkGoogle() {
            log += "unlink"
            unlinkError?.let { throw it }
            methods = methods.copy(google = false)
        }
    }

    private class SignIn(
        override val available: Boolean = true,
        var answer: ExternalSignInResult = ExternalSignInResult.Token("token-1"),
    ) : ExternalSignIn {
        val nonces = mutableListOf<String>()
        override suspend fun signIn(activity: Activity, nonce: String, silentFirst: Boolean): ExternalSignInResult {
            nonces += nonce
            return answer
        }
        override suspend fun signOut() = Unit
    }

    private fun conflict(reason: String) = ApiError.Http(409, Problem.of(409, ProblemCodes.CONFLICT, "reason" to reason))

    private fun kotlinx.coroutines.test.TestScope.ready(api: Api, signIn: SignIn = SignIn()): GoogleLinkModel {
        val model = GoogleLinkModel(api, signIn)
        model.read()
        advanceUntilIdle()
        return model
    }

    @Test
    fun aBuildWithoutGoogleOffersNothingAndReadsNothing() = runTest(dispatcher) {
        val api = Api()
        val model = GoogleLinkModel(api, SignIn(available = false))
        model.read()
        advanceUntilIdle()
        assertFalse(model.offered)
        assertEquals(emptyList<String>(), api.log)
        assertNull(model.state.value.methods)
    }

    @Test
    fun aFailedReadLeavesTheRowWithoutAValue() = runTest(dispatcher) {
        val api = Api().apply { methodsError = ApiError.Network(IOException("down")) }
        val model = ready(api)
        assertNull(model.state.value.methods)
    }

    @Test
    fun linkingSendsTheTokenBoundToTheServersNonce() = runTest(dispatcher) {
        val api = Api()
        val signIn = SignIn()
        val model = ready(api, signIn)
        model.tapped(activity)
        advanceUntilIdle()
        assertEquals(listOf("value-1"), signIn.nonces)
        assertEquals("read again after the link", listOf("read", "nonce", "link:token-1:n1", "read"), api.log)
        val s = model.state.value
        assertTrue(s.methods!!.google)
        assertEquals(GoogleLinkMessage.Linked, s.message)
        assertFalse(s.busy)
        model.messageShown()
        assertNull(model.state.value.message)
    }

    @Test
    fun aTapBeforeTheWaysInAreKnownReadsThemAndDecidesNothing() = runTest(dispatcher) {
        val api = Api().apply { methodsError = ApiError.Network(IOException("down")) }
        val signIn = SignIn()
        val model = ready(api, signIn)
        model.tapped(activity)
        advanceUntilIdle()
        assertEquals(listOf("read", "read"), api.log)
        assertEquals("the failed read is said", GoogleLinkMessage.Offline, model.state.value.message)
        assertTrue(signIn.nonces.isEmpty())

        api.methodsError = null
        api.methods = SignInMethods(phone = SignInPhone("67"), google = true)
        model.tapped(activity)
        advanceUntilIdle()
        assertNull("a new tap clears the old line", model.state.value.message)
        assertTrue(model.state.value.methods!!.google)
        assertFalse("nothing decided on that tap", model.state.value.confirmUnlink)
        assertTrue(signIn.nonces.isEmpty())

        model.tapped(activity)
        assertTrue("known now: linked, so removing asks first", model.state.value.confirmUnlink)
    }

    @Test
    fun aClosedPickerSaysNothingAndLinksNothing() = runTest(dispatcher) {
        val api = Api()
        val model = ready(api, SignIn(answer = ExternalSignInResult.Cancelled))
        model.tapped(activity)
        advanceUntilIdle()
        assertEquals(listOf("read", "nonce"), api.log)
        assertNull(model.state.value.message)
        assertFalse(model.state.value.methods!!.google)
        assertFalse(model.state.value.busy)
    }

    @Test
    fun noAccountOnThePhoneAndAFailedPickerSaySo() = runTest(dispatcher) {
        val signIn = SignIn(answer = ExternalSignInResult.NoAccount)
        val model = ready(Api(), signIn)
        model.tapped(activity)
        advanceUntilIdle()
        assertEquals(GoogleLinkMessage.NoAccount, model.state.value.message)

        model.messageShown()
        signIn.answer = ExternalSignInResult.Failed("x")
        model.tapped(activity)
        advanceUntilIdle()
        assertEquals(GoogleLinkMessage.Failed, model.state.value.message)
    }

    @Test
    fun eachRefusalOfTheLinkHasItsOwnLine() = runTest(dispatcher) {
        val cases = listOf(
            conflict("google_in_use") to GoogleLinkMessage.InUse,
            conflict("google_already_linked") to GoogleLinkMessage.OtherLinked,
            ApiError.Http(403, Problem.of(403, ProblemCodes.PHONE_BANNED)) to GoogleLinkMessage.Banned,
            ApiError.Http(400, Problem.of(400, "google_token_invalid")) to GoogleLinkMessage.Failed,
            ApiError.Network(IOException("down")) to GoogleLinkMessage.Offline,
        )
        for ((error, expected) in cases) {
            val api = Api().apply { linkError = error }
            val model = ready(api)
            model.tapped(activity)
            advanceUntilIdle()
            assertEquals(expected.name, model.state.value.message?.name)
            assertFalse("still not linked after ${expected.name}", model.state.value.methods!!.google)
            assertFalse(model.state.value.busy)
        }
    }

    @Test
    fun removingAsksFirstAndKeepsItOnCancel() = runTest(dispatcher) {
        val api = Api().apply { methods = SignInMethods(phone = SignInPhone("67"), google = true) }
        val model = ready(api)
        model.tapped(activity)
        assertTrue(model.state.value.confirmUnlink)
        model.cancelUnlink()
        advanceUntilIdle()
        assertFalse(model.state.value.confirmUnlink)
        assertEquals(listOf("read"), api.log)
        assertTrue(model.state.value.methods!!.google)
    }

    @Test
    fun aConfirmedRemovalUnlinks() = runTest(dispatcher) {
        val api = Api().apply { methods = SignInMethods(phone = SignInPhone("67"), google = true) }
        val model = ready(api)
        model.tapped(activity)
        model.unlink()
        advanceUntilIdle()
        assertEquals(listOf("read", "unlink"), api.log)
        val s = model.state.value
        assertFalse(s.methods!!.google)
        assertFalse(s.confirmUnlink)
        assertEquals(GoogleLinkMessage.Unlinked, s.message)
    }

    @Test
    fun withoutANumberGoogleCannotBeRemoved() = runTest(dispatcher) {
        val api = Api().apply { methods = SignInMethods(phone = null, google = true) }
        val model = ready(api)
        model.tapped(activity)
        advanceUntilIdle()
        assertFalse(model.state.value.confirmUnlink)
        assertEquals(GoogleLinkMessage.NeedsPhone, model.state.value.message)
        assertEquals(listOf("read"), api.log)
    }

    @Test
    fun theServersLastMethodRefusalSaysANumberIsNeeded() = runTest(dispatcher) {
        val api = Api().apply {
            methods = SignInMethods(phone = SignInPhone("67"), google = true)
            unlinkError = conflict("last_sign_in_method")
        }
        val model = ready(api)
        model.tapped(activity)
        model.unlink()
        advanceUntilIdle()
        assertEquals(GoogleLinkMessage.NeedsPhone, model.state.value.message)
        assertTrue(model.state.value.methods!!.google)

        model.messageShown()
        api.unlinkError = ApiError.Network(IOException("down"))
        model.tapped(activity)
        model.unlink()
        advanceUntilIdle()
        assertEquals(GoogleLinkMessage.Offline, model.state.value.message)
    }

    @Test
    fun aSecondTapWhileBusyIsIgnored() = runTest(dispatcher) {
        val api = Api()
        val signIn = SignIn()
        val model = ready(api, signIn)
        model.tapped(activity)
        model.tapped(activity)
        advanceUntilIdle()
        assertEquals(1, signIn.nonces.size)
    }
}
