package app.core.feature.settings

import android.Manifest
import android.app.LocaleManager
import android.app.NotificationManager
import android.net.Uri
import android.os.LocaleList
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.core.app.ActivityOptionsCompat
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.brand.AppBrand
import app.core.i18n.LocalAppName
import app.core.model.NewsConfig
import app.core.model.NewsMode
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.push.news.LiveNews
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * «Always tell me» on the app's own graph, from Settings to the end of it:
 * what it means is said first, then the phone is asked to leave the app out
 * of its battery saver, and each sheet comes back to the switches. Google
 * Play's build has nothing of it. And what the phone answers when it is asked
 * from here whether the app may notify.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "en-w411dp-h891dp")
class NewsRouteTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val news get() = app.graph.push.news
    private val always get() = compose.onNode(isToggleable() and hasText("Always tell me"))
    private fun button(words: String) = compose.onNode(hasText(words) and hasClickAction())

    /** The phone's own question over the app, which stands there until the test answers it. */
    private class Question : ActivityResultRegistry(), ActivityResultRegistryOwner {
        override val activityResultRegistry: ActivityResultRegistry get() = this
        val asked = mutableListOf<Any?>()
        private var code = 0

        override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
            asked += input
            code = requestCode
        }

        fun answer(given: Boolean) = dispatchResult(code, given)
    }

    private val question = Question()

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    /** The app's own work goes over the main thread, which the test stands on: it is let on until [holds]. */
    private fun until(holds: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 20_000
        while (!holds()) {
            check(System.currentTimeMillis() < deadline) { "no answer in 20 s" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    /** Settings with somebody signed in and the panel letting the phone ask for its news, on its notifications sheet, which begins with [truth]. */
    private fun open(truth: String = "Notifications are on") {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("en")
        val graph = app.graph
        var ready = false
        graph.appScope.launch {
            graph.push.registrar.bind(SampleData.ME, "signed in")
            news.accountIs(may = true)
            news.configured(NewsConfig(enabled = true, live = true))
            ready = true
        }
        until { ready }
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(
                    LocalAppGraph provides graph,
                    LocalAppName provides AppBrand.appName,
                    LocalIoDispatcher provides Dispatchers.Main,
                    LocalActivityResultRegistryOwner provides question,
                ) {
                    Surface(Modifier.fillMaxSize()) { SettingsRoute(SettingsLinks(onDelete = {})) }
                }
            }
        }
        compose.waitForIdle()
        compose.onNode(hasText("Notifications") and hasClickAction()).performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNode(hasText(truth)).assertExists()
    }

    /** Google Play's build keeps no connection: there is nothing to choose. */
    private fun offered(): Boolean {
        if (!LiveNews.OFFERED) compose.onAllNodes(hasText("Always tell me")).assertCountEquals(0)
        return LiveNews.OFFERED
    }

    @Test
    fun whatItMeansFirstThenTheBatterySaverThenTheSwitches() {
        open()
        if (!offered()) return
        always.performScrollTo().assertIsOff().performClick()
        compose.waitForIdle()
        assertFalse("nothing is chosen before it is agreed to", news.state.value.always)
        button("Turn on").performClick()
        compose.waitForIdle()
        assertTrue(news.state.value.always)
        assertEquals(NewsMode.Live, news.state.value.mode)

        button("Open battery settings").performClick()
        compose.waitForIdle()
        val asked = shadowOf(app).nextStartedActivity
        assertEquals(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, asked.action)
        assertEquals(Uri.parse("package:${app.packageName}"), asked.data)

        // Back at the switches; the phone has not agreed yet, so the step that is left stays there.
        always.performScrollTo().assertIsOn()
        button("One step left").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNode(hasContentDescription("Close") and hasClickAction()).performClick()
        compose.waitForIdle()

        // Off it is off at once.
        always.performScrollTo().performClick()
        compose.waitForIdle()
        always.assertIsOff()
        assertFalse(news.state.value.always)
        assertEquals(NewsMode.Checks, news.state.value.mode)
        compose.onAllNodes(hasText("One step left")).assertCountEquals(0)
    }

    @Test
    fun aPhoneThatLeavesItAloneIsNotAskedAnything() {
        shadowOf(app.getSystemService(PowerManager::class.java)).setIgnoringBatteryOptimizations(app.packageName, true)
        open()
        if (!offered()) return
        always.performScrollTo().performClick()
        compose.waitForIdle()
        button("Turn on").performClick()
        compose.waitForIdle()
        always.performScrollTo().assertIsOn()
        compose.onAllNodes(hasText("One step left")).assertCountEquals(0)
    }

    /** Allowed on the phone's own question, which leaves the app in front under it: from that moment on the server sends, and the phone asks. */
    @Test
    fun letThroughFromHereTheNewsComesFromThenOn() {
        val phone = shadowOf(app.getSystemService(NotificationManager::class.java))
        phone.setNotificationsEnabled(false)
        open(truth = "Notifications are off on your phone")
        val api = app.graph.api as SampleApi
        assertEquals(NewsMode.None, news.state.value.mode)
        assertEquals(false, api.device?.notificationsEnabled)

        val offers = isToggleable() and hasText("Offers")
        compose.waitUntil(20_000) { compose.onAllNodes(offers and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(offers).performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(listOf<Any?>(Manifest.permission.POST_NOTIFICATIONS), question.asked)

        phone.setNotificationsEnabled(true)
        compose.runOnUiThread { question.answer(given = true) }
        until { api.device?.notificationsEnabled == true }
        assertEquals(NewsMode.Checks, api.device?.news)
        assertEquals(NewsMode.Checks, news.state.value.mode)
    }

    /** What the panel says while somebody is on their way through the sheets. */
    private fun panelSays(live: Boolean) {
        app.graph.appScope.launch { news.configured(NewsConfig(enabled = true, live = live)) }
        until { news.state.value.alwaysOffered == live }
        compose.waitForIdle()
    }

    /** The panel closes the connections while it is read what one means: there is nothing to agree to any more. */
    @Test
    fun whatIsTakenBackWhileItIsReadGoes() {
        open()
        if (!offered()) return
        always.performScrollTo().performClick()
        compose.waitForIdle()
        button("Turn on").assertExists()
        panelSays(live = false)
        compose.onAllNodes(hasText("Turn on")).assertCountEquals(0)
        compose.onNode(hasText("Notifications are on")).assertExists()
        compose.onAllNodes(hasText("Always tell me")).assertCountEquals(0)
        assertFalse(news.state.value.always)
    }

    /** And after it was agreed to: the phone is asked for nothing on behalf of a connection that is not kept. */
    @Test
    fun theBatterySaverIsNotAskedForWhatDoesNotRun() {
        open()
        if (!offered()) return
        always.performScrollTo().performClick()
        compose.waitForIdle()
        button("Turn on").performClick()
        compose.waitForIdle()
        button("Open battery settings").assertExists()
        panelSays(live = false)
        compose.onAllNodes(hasText("Open battery settings")).assertCountEquals(0)
        compose.onNode(hasText("Notifications are on")).assertExists()
        assertNull(shadowOf(app).nextStartedActivity)

        // Theirs is the choice all the same: it holds again when the panel opens them.
        panelSays(live = true)
        always.performScrollTo().assertIsOn()
        button("One step left").assertExists()
    }

    @Test
    fun notNowLeavesItOff() {
        open()
        if (!offered()) return
        always.performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNode(hasContentDescription("Close") and hasClickAction()).performClick()
        compose.waitForIdle()
        always.performScrollTo().assertIsOff()
        assertFalse(news.state.value.always)
    }
}
