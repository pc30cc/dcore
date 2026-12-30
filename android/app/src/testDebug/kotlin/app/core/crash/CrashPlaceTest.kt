package app.core.crash

import android.app.ActivityManager
import android.app.LocaleManager
import android.os.LocaleList
import androidx.activity.ComponentActivity
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.performClick
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.brand.AppBrand
import app.core.i18n.LocalAppName
import app.core.net.Backend
import app.core.push.OpenTarget
import app.core.screens.TourPhotos
import app.core.ui.nav.AppNavHost
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * Which screen a crash report names while somebody goes through the app. A
 * report without a line of code (out of memory, stopped answering) is told
 * from another by its screen alone, and the tabs, where most of the time is
 * spent, are one page to the navigation.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "en-w411dp-h891dp-xhdpi")
class CrashPlaceTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    private fun open() {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        shadowOf(app.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { totalMem = 8L shl 30 })
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("en")
        val graph = app.graph
        graph.config.start()
        TourPhotos.install(app)
        compose.setContent {
            val config by graph.config.config.collectAsStateWithLifecycle()
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalAppGraph provides graph, LocalAppName provides AppBrand.appName) {
                    Surface(Modifier.fillMaxSize()) { config?.let { AppNavHost(it) } }
                }
            }
        }
        compose.waitUntil(20_000) { compose.onAllNodes(tab(R.string.tab_chats)).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun str(@StringRes id: Int) = app.resources.getString(id)

    private fun tab(@StringRes label: Int) =
        SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab) and (hasText(str(label)) or hasContentDescription(str(label), substring = true))

    private fun press(@StringRes label: Int) {
        compose.onAllNodes(tab(label)).onLast().performClick()
        compose.waitForIdle()
    }

    /** The screen in a report written at this moment. */
    private fun named(): String? {
        (Thread.getDefaultUncaughtExceptionHandler() as CrashHandler).write(IllegalStateException())
        val report = File(app.noBackupFilesDir, CrashShelf.FOLDER).listFiles().orEmpty().single { it.name.endsWith(".json") }
        return Json.parseToJsonElement(report.readText()).jsonObject["screen"]?.jsonPrimitive?.content.also { report.delete() }
    }

    @Test
    fun eachTabIsAPlaceOfItsOwnAndSoIsAPageOverThem() {
        open()
        assertEquals("Home", named())
        press(R.string.tab_discover)
        assertEquals("Deck", named())
        press(R.string.tab_explore)
        assertEquals("Explore", named())
        press(R.string.tab_likes)
        assertEquals("Likes", named())
        press(R.string.tab_chats)
        assertEquals("Chats", named())
        press(R.string.settings_title)
        assertEquals("Settings", named())

        app.graph.push.links.open(OpenTarget.Safety)
        compose.waitForIdle()
        assertEquals("Safety", named())
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        assertEquals("back on the tab it was opened over", "Settings", named())
    }
}
