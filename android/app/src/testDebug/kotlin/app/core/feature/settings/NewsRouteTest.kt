package app.core.feature.settings

import android.app.LocaleManager
import android.net.Uri
import android.os.LocaleList
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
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
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.brand.AppBrand
import app.core.i18n.LocalAppName
import app.core.model.NewsConfig
import app.core.model.NewsMode
import app.core.net.Backend
import app.core.push.news.LiveNews
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
 * Play's build has nothing of it.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "en-w411dp-h891dp")
class NewsRouteTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val news get() = app.graph.push.news
    private val always get() = compose.onNode(isToggleable() and hasText("Always tell me"))
    private fun button(words: String) = compose.onNode(hasText(words) and hasClickAction())

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    /** Settings with somebody signed in and the panel letting the phone ask for its news, on its notifications sheet. */
    private fun open() {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("en")
        val graph = app.graph
        var ready = false
        graph.appScope.launch {
            news.accountIs(may = true)
            news.configured(NewsConfig(enabled = true, live = true))
            ready = true
        }
        val deadline = System.currentTimeMillis() + 20_000
        while (!ready) {
            check(System.currentTimeMillis() < deadline) { "no answer in 20 s" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalAppGraph provides graph, LocalAppName provides AppBrand.appName, LocalIoDispatcher provides Dispatchers.Main) {
                    Surface(Modifier.fillMaxSize()) { SettingsRoute(SettingsLinks(onDelete = {})) }
                }
            }
        }
        compose.waitForIdle()
        compose.onNode(hasText("Notifications") and hasClickAction()).performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNode(hasText("Notifications are on")).assertExists()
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
