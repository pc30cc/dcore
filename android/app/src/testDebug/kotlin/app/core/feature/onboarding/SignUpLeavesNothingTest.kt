package app.core.feature.onboarding

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.AppGraph
import app.core.CoreApp
import app.core.feature.auth.Root
import app.core.net.Backend
import app.core.net.SampleApi
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

/**
 * On the app's own graph: whichever way a session ends (signed out in the
 * settings, lost on the server, closed for age), neither what somebody had
 * typed in sign-up nor the pictures they sent from here stay on the phone.
 */
@RunWith(AndroidJUnit4::class)
class SignUpLeavesNothingTest {

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()

    @After fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    @Test fun aSessionThatEndsByItselfTakesEverythingWithIt() = leavesNothing { auth.ended(null) }

    @Test fun signingOutAnywhereInTheAppTakesEverythingWithIt() = leavesNothing { auth.signOut() }

    private fun leavesNothing(end: suspend AppGraph.() -> Unit) {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        val graph = app.graph
        check(graph.api is SampleApi) { "runs on the sample backend" }
        val picture = ByteArray(2_048) { 7 }
        // The Keystore that seals the draft does not exist here: its place in the store is what counts.
        waitFor(graph) { graph.secureStore.write(DRAFT, "sealed") }
        graph.photoCache.saveTemp("l:1", picture)
        graph.photoCache.save(SENT, picture)
        assertNotNull(waitFor(graph) { graph.secureStore.read(DRAFT) })
        assertNotNull(graph.photoCache.temp("l:1"))

        waitFor(graph) { graph.end() }
        until("signed out") { graph.auth.root.value == Root.SignIn }
        assertNull("what was typed", waitFor(graph) { graph.secureStore.read(DRAFT) })
        assertNull("a picture still being sent", graph.photoCache.temp("l:1"))
        assertNull("a picture that was sent", graph.photoCache.file(SENT))
    }

    /** [block]'s answer, asked on the app's own scope. */
    private fun <T> waitFor(graph: AppGraph, block: suspend () -> T): T {
        var result: Result<T>? = null
        graph.appScope.launch { result = runCatching { block() } }
        until("an answer") { result != null }
        return checkNotNull(result).getOrThrow()
    }

    private fun until(what: String, there: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 20_000
        while (!there()) {
            check(System.currentTimeMillis() < deadline) { "$what: not in 20 s" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    private companion object {
        const val DRAFT = "signup.draft"
        const val SENT = "7001"
    }
}
