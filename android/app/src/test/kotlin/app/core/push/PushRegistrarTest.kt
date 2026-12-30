package app.core.push

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.NewsMode
import app.core.net.ApiError
import app.core.storage.MemorySecretStore
import app.core.testing.ChatApi
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.IOException

/** The device registration: sent only when it changes (or weekly), never without someone signed in. */
@OptIn(ExperimentalCoroutinesApi::class)
class PushRegistrarTest {

    private class Transport(var availability: PushAvailability = PushAvailability.AVAILABLE, var token: String? = "tok-1") : PushTransport {
        var deleted = 0
        var fail = false

        /** Google's services have no way to its servers, and take half a minute to say so. */
        var outOfReach = false
        override fun availability(): PushAvailability = availability
        override suspend fun token(): String? {
            answer()
            return if (availability == PushAvailability.AVAILABLE) token else null
        }
        override suspend fun deleteToken() {
            answer()
            deleted++
        }

        private suspend fun answer() {
            if (outOfReach) delay(30_000)
            if (fail || outOfReach) throw IOException("no service")
        }
    }

    private val api = ChatApi()
    private val transport = Transport()
    private val clock = FakeClock()
    private var enabled = true
    private var locale = "fa"
    private var retries = 0
    private var news = NewsMode.None
    private val state = StoredPushState(MemorySecretStore())
    private val registrar = PushRegistrar(
        api = api,
        transport = transport,
        state = state,
        notificationsEnabled = { enabled },
        appVersion = "1.0.0",
        locale = { locale },
        clock = clock,
        diag = Diag.Silent,
        news = { news },
        scheduleRetry = { retries++ },
    )

    @Test
    fun nobodySignedInRegistersNothing() = runTest {
        assertEquals(PushResult.SIGNED_OUT, registrar.sync("start"))
        assertEquals(0, api.devices.size)
    }

    @Test
    fun theSameRegistrationIsSentOnceAWeek() = runTest {
        assertEquals(PushResult.REGISTERED, registrar.bind("aaaaaaaaaaaaa", "signed in"))
        assertEquals("tok-1", api.devices.single().pushToken)
        assertEquals("fa", api.devices.single().locale)
        repeat(5) { assertEquals(PushResult.UNCHANGED, registrar.sync("foreground")) }
        assertEquals(1, api.devices.size)
        clock.advance(PushRegistrar.REFRESH_MS + 1)
        assertEquals(PushResult.REGISTERED, registrar.sync("foreground"))
        assertEquals(2, api.devices.size)
    }

    @Test
    fun aNewTokenAPermissionChangeOrALanguageIsSentAtOnce() = runTest {
        registrar.bind("aaaaaaaaaaaaa", "signed in")
        transport.token = "tok-2"
        assertEquals(PushResult.REGISTERED, registrar.onNewToken())
        enabled = false
        assertEquals(PushResult.REGISTERED, registrar.sync("foreground"))
        assertEquals(false, api.devices.last().notificationsEnabled)
        locale = "en"
        assertEquals(PushResult.REGISTERED, registrar.sync("language"))
        assertEquals(4, api.devices.size)
    }

    @Test
    fun aPhoneWithoutPlayServicesTellsTheServerItHasNoToken() = runTest {
        transport.availability = PushAvailability.NO_PLAY_SERVICES
        assertEquals(PushResult.REGISTERED, registrar.bind("aaaaaaaaaaaaa", "signed in"))
        assertNull(api.devices.single().pushToken)
        assertEquals(PushResult.UNCHANGED, registrar.sync("foreground"))
    }

    @Test
    fun aFailureIsRetriedByTheWorker() = runTest {
        transport.fail = true
        assertEquals(PushResult.RETRY_LATER, registrar.bind("aaaaaaaaaaaaa", "signed in"))
        assertEquals(1, retries)
        transport.fail = false
        val failing = object : app.core.net.ServerApi by api {
            override suspend fun updateDevice(update: app.core.model.DeviceUpdate) = throw ApiError.Network(IOException("offline"))
        }
        val second = PushRegistrar(failing, transport, StoredPushState(MemorySecretStore()), { true }, "1.0.0", { "fa" }, clock, Diag.Silent) { retries++ }
        second.bind("aaaaaaaaaaaaa", "signed in")
        assertEquals(2, retries)
    }

    @Test
    fun signOutClearsTheTokenOnTheServerThenHere() = runTest {
        registrar.bind("aaaaaaaaaaaaa", "signed in")
        registrar.beforeSignOut()
        assertNull("the server forgets the token while the session exists", api.devices.last().pushToken)
        registrar.afterSignOut()
        assertEquals(1, transport.deleted)
        assertEquals(PushResult.SIGNED_OUT, registrar.sync("foreground"))
    }

    @Test
    fun anotherAccountRegistersAgainEvenWithTheSameToken() = runTest {
        registrar.bind("aaaaaaaaaaaaa", "signed in")
        assertEquals(PushResult.REGISTERED, registrar.bind("bbbbbbbbbbbbb", "signed in"))
        assertEquals(2, api.devices.size)
    }

    /** How the phone asks for its news is part of the registration: the server puts pushes by only for a phone that said so. */
    @Test
    fun howThePhoneAsksForItsNewsIsSentWhenItChanges() = runTest {
        registrar.bind("aaaaaaaaaaaaa", "signed in")
        assertEquals(NewsMode.None, api.devices.last().news)
        news = NewsMode.Checks
        assertEquals(PushResult.REGISTERED, registrar.sync("news"))
        assertEquals(NewsMode.Checks, api.devices.last().news)
        assertEquals("tok-1", api.devices.last().pushToken)
        news = NewsMode.Live
        assertEquals(PushResult.REGISTERED, registrar.sync("news"))
        assertEquals(PushResult.UNCHANGED, registrar.sync("news"))
        registrar.beforeSignOut()
        assertEquals(NewsMode.None, api.devices.last().news)
        assertEquals(4, api.devices.size)
    }

    /** Google's services are there and give no token (its servers are out of reach): the phone's own asking must not wait for them. */
    @Test
    fun aPhoneGoogleGivesNoTokenRegistersWithoutOneWhenItAsksForItsNews() = runTest {
        transport.fail = true
        news = NewsMode.Checks
        assertEquals("the token is still wanted", PushResult.RETRY_LATER, registrar.bind("aaaaaaaaaaaaa", "signed in"))
        assertNull(api.devices.single().pushToken)
        assertEquals(NewsMode.Checks, api.devices.single().news)
        assertEquals(clock.millis, state.tokenlessSince())

        clock.advance(60_000)
        assertEquals(PushResult.RETRY_LATER, registrar.sync("retry"))
        assertEquals("said once", 1, api.devices.size)
        assertEquals("since the first time", clock.millis - 60_000, state.tokenlessSince())
        assertEquals("each try leaves the next to the scheduler", 2, retries)

        transport.fail = false
        assertEquals(PushResult.REGISTERED, registrar.sync("retry"))
        assertEquals("tok-1", api.devices.last().pushToken)
        assertNull(state.tokenlessSince())
    }

    /** Google's services take half a minute to say that they reach nobody: the server knows this phone long before that. */
    @Test
    fun aPhoneRegistersWithoutWaitingForGoogleToGiveUp() = runTest {
        transport.outOfReach = true
        news = NewsMode.Checks
        assertEquals(PushResult.RETRY_LATER, registrar.bind("aaaaaaaaaaaaa", "signed in"))
        assertEquals(PushRegistrar.GOOGLE_WAIT_MS, testScheduler.currentTime)
        assertNull(api.devices.single().pushToken)
        assertEquals(NewsMode.Checks, api.devices.single().news)
        assertEquals("a token that comes after all is still wanted", 1, retries)
    }

    /** Somebody opens the app and signs out at once, while it still asks Google for a token. */
    @Test
    fun aSignOutDoesNotStandAndWaitForGoogle() = runTest {
        news = NewsMode.Checks
        registrar.bind("aaaaaaaaaaaaa", "signed in")
        transport.outOfReach = true
        launch { registrar.sync("foreground") }
        delay(1_000)
        registrar.beforeSignOut()
        assertEquals(PushRegistrar.GOOGLE_WAIT_MS, testScheduler.currentTime)
        assertEquals("the server puts nothing more by for them", NewsMode.None, api.devices.last().news)

        registrar.afterSignOut()
        assertEquals("a token from a better day is let go without watching it leave", 2 * PushRegistrar.GOOGLE_WAIT_MS, testScheduler.currentTime)
        assertEquals(PushResult.SIGNED_OUT, registrar.sync("foreground"))
    }

    /** A token the server knows is not taken from it because Google does not answer today. */
    @Test
    fun aTokenTheServerHasStaysWhileGoogleDoesNotAnswer() = runTest {
        news = NewsMode.Checks
        registrar.bind("aaaaaaaaaaaaa", "signed in")
        transport.fail = true
        locale = "en"
        assertEquals(PushResult.RETRY_LATER, registrar.sync("language"))
        assertEquals(1, api.devices.size)
        // Another way to ask is worth more: the server has to know it, or the connection stays silent.
        news = NewsMode.Live
        assertEquals(PushResult.RETRY_LATER, registrar.sync("news"))
        assertEquals(NewsMode.Live, api.devices.last().news)
        assertNull(api.devices.last().pushToken)
        // A week without one: the registration is kept fresh with what there is.
        clock.advance(PushRegistrar.REFRESH_MS + 1)
        registrar.sync("foreground")
        assertEquals(3, api.devices.size)
    }

    /** What an earlier version kept is still read. */
    @Test
    fun aRegistrationKeptByAnEarlierVersionStands() = runTest {
        val store = MemorySecretStore()
        store.write("push.lastRegistration", "abc@17")
        assertEquals(LastRegistration("abc", 17), StoredPushState(store).lastRegistration())
        StoredPushState(store).setLastRegistration(LastRegistration("def", 18, NewsMode.Live))
        assertEquals(LastRegistration("def", 18, NewsMode.Live), StoredPushState(store).lastRegistration())
    }
}
