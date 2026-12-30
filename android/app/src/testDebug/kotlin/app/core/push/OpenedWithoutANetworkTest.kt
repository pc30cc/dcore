package app.core.push

import android.Manifest
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Looper
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.auth.AuthGate
import app.core.model.AccountStatus
import app.core.model.AuthUser
import app.core.model.Config
import app.core.model.DeviceUpdate
import app.core.model.Id
import app.core.model.NewsConfig
import app.core.model.NewsMode
import app.core.model.NewsPage
import app.core.net.ApiError
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.net.ServerApi
import app.core.push.news.NewsAnswer
import app.core.push.news.NewsMemory
import app.core.push.news.Uptime
import app.core.realtime.RealtimeHealth
import app.core.storage.MemorySecretStore
import app.core.store.ExternalSignIn
import app.core.store.SmsCodeReceiver
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetworkCapabilities
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/**
 * The app opened where there is no network, or none that leads to the server.
 * What it had to ask and to say then is not lost: it is asked once there is a
 * way while somebody looks at the app, or what they see there is told to them
 * again a quarter of an hour after they have left it; and it is said before
 * the next question from the background, or the server puts nothing by for a
 * phone it knows nothing of.
 */
@RunWith(AndroidJUnit4::class)
class OpenedWithoutANetworkTest {

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()

    /** The sample's server, out of reach at first, and what it heard in order. */
    private class Far(private val api: SampleApi) : ServerApi by api {
        @Volatile var reached = false
        val asked = AtomicInteger()
        val heard = CopyOnWriteArrayList<String>()

        override suspend fun news(after: Id?): NewsPage {
            asked.incrementAndGet()
            if (!reached) throw ApiError.Network(IOException("no network"))
            heard += "a question"
            return api.news(after)
        }

        override suspend fun updateDevice(update: DeviceUpdate) {
            if (!reached) throw ApiError.Network(IOException("no network"))
            heard += "news: ${update.news?.wire}"
            api.updateDevice(update)
        }
    }

    private lateinit var api: Far
    private lateinit var push: PushGraph
    private val chat get() = app.graph.chat.sync

    /** Somebody looks at the app, or nobody does: the phone says so to the process, not to one of its screens. */
    private fun looking(at: Boolean) {
        (ProcessLifecycleOwner.get().lifecycle as LifecycleRegistry).currentState = if (at) Lifecycle.State.RESUMED else Lifecycle.State.CREATED
    }

    /** The phone has a network now, whether Google answers over it or not. */
    private fun aNetwork() {
        val phone = app.getSystemService(ConnectivityManager::class.java)
        shadowOf(phone).setNetworkCapabilities(
            phone.activeNetwork,
            ShadowNetworkCapabilities.newInstance().also { shadowOf(it).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) },
        )
    }

    /** Signed in, opened and looked at, with the server out of reach: the first question has come back without an answer. */
    @Before
    fun opened() {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        api = Far(SampleApi(signedIn = true))
        val scope = app.graph.appScope
        push = PushGraph(app, api, MemorySecretStore(), chat, scope, Clock.System, Diag.Silent, PushTransport.None)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, scope, Diag.Silent)
        looking(at = true)
        push.start(gate, flowOf(Config(news = NewsConfig(enabled = true))))
        gate.signedIn(AuthUser(SampleData.ME, AccountStatus.Active))
        until("the phone asks for its news") { push.news.state.value.mode == NewsMode.Checks && api.asked.get() > 0 }
        aMoment()
    }

    @After
    fun tearDown() {
        looking(at = false)
        System.clearProperty(Backend.SAMPLE_PROPERTY)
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

    private fun aMoment() = repeat(20) {
        shadowOf(Looper.getMainLooper()).idle()
        Thread.sleep(10)
    }

    @Test
    fun whatWaitedIsAskedForOnceTheAppIsConnected() {
        val inVain = api.asked.get()
        api.reached = true
        chat.onHealth(RealtimeHealth.CONNECTED)
        until("what waited is asked for") { api.asked.get() == inVain + 1 }
        // Its line comes and goes while somebody looks at it: it has everything already.
        chat.onHealth(RealtimeHealth.CONNECTING)
        aMoment()
        chat.onHealth(RealtimeHealth.CONNECTED)
        aMoment()
        assertEquals(inVain + 1, api.asked.get())

        aNetwork()
        val memory = NewsMemory.of(app)
        assertNull(memory.awayMillis(Uptime.now(app)))
        looking(at = false)
        until("it is known when the app was left") { memory.awayMillis(Uptime.now(app)) != null }
    }

    /** The job that repeats a registration waits until Google has answered; where it does not, the question itself is the first that gets through. */
    @Test
    fun whatTheServerDidNotHearItHearsBeforeTheNextQuestion() {
        looking(at = false)
        aNetwork()
        api.reached = true
        var answer: NewsAnswer? = null
        app.graph.appScope.launch { answer = push.news.check() }
        until("the background asks") { answer != null }
        assertEquals(listOf("news: checks", "a question"), api.heard)

        // Said once is enough.
        answer = null
        app.graph.appScope.launch { answer = push.news.check() }
        until("the background asks again") { answer != null }
        assertEquals(listOf("news: checks", "a question", "a question"), api.heard)
    }
}
