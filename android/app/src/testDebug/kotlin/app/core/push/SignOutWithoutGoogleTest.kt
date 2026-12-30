package app.core.push

import android.Manifest
import android.app.NotificationManager
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.auth.AuthGate
import app.core.feature.auth.Root
import app.core.model.AccountStatus
import app.core.model.AuthUser
import app.core.model.Config
import app.core.model.NewsConfig
import app.core.model.NewsMode
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.storage.MemorySecretStore
import app.core.store.ExternalSignIn
import app.core.store.SmsCodeReceiver
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import java.util.concurrent.TimeUnit

/**
 * Signing out on a phone where Google's services stand and do not answer
 * (their servers are out of reach): what works and shows things for the
 * person is gone before Google is asked anything, and the welcome is there
 * long before Google gives up.
 */
@RunWith(AndroidJUnit4::class)
class SignOutWithoutGoogleTest {

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()

    /** A token of a better day, and nobody to give it back to. */
    private class Silent(val asked: () -> Unit) : PushTransport {
        override fun availability() = PushAvailability.AVAILABLE
        override suspend fun token(): String = "tok-1"
        override suspend fun deleteToken() {
            asked()
            awaitCancellation()
        }
    }

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    @Test
    fun whatIsThePersonsGoesFirstAndTheWelcomeDoesNotWait() {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val shade = app.getSystemService(NotificationManager::class.java)
        val scope = app.graph.appScope
        val api = SampleApi(signedIn = true)
        lateinit var push: PushGraph
        var left: Pair<NewsMode, Int>? = null
        val google = Silent { left = push.news.state.value.mode to shade.activeNotifications.size }
        push = PushGraph(app, api, MemorySecretStore(), app.graph.chat.sync, scope, Clock.System, Diag.Silent, google)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, scope, Diag.Silent)
        push.start(gate, flowOf(Config(news = NewsConfig(enabled = true))))
        gate.signedIn(AuthUser(SampleData.ME, AccountStatus.Active))
        until("the phone asks for its news") { push.news.state.value.mode == NewsMode.Checks }
        scope.launch {
            push.router.onMessage(mapOf("type" to "match", "conversationId" to "71", "id" to "901"), title = "You matched", body = "Say hello", sentTimeMillis = 0)
        }
        until("a match is told") { shade.activeNotifications.size == 1 }

        scope.launch { gate.signOut() }
        until("Google is asked") { left != null }
        assertEquals(NewsMode.None to 0, left)
        assertNotEquals("Google is given a moment", Root.SignIn, gate.root.value)
        shadowOf(Looper.getMainLooper()).idleFor(PushRegistrar.GOOGLE_WAIT_MS, TimeUnit.MILLISECONDS)
        assertEquals(Root.SignIn, gate.root.value)
    }

    /** The app's own work goes over the main thread, which the test stands on: it is let on until [holds]. */
    private fun until(what: String, holds: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 20_000
        while (!holds()) {
            check(System.currentTimeMillis() < deadline) { "$what: not in 20 s" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }
}
