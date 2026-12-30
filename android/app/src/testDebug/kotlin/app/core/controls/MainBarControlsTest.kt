package app.core.controls

import android.app.ActivityManager
import android.app.LocaleManager
import android.graphics.Bitmap
import android.os.LocaleList
import androidx.activity.ComponentActivity
import androidx.annotation.StringRes
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.appGraph
import app.core.brand.AppBrand
import app.core.feature.main.MainRoute
import app.core.feature.main.MainTab
import app.core.i18n.LocalAppName
import app.core.model.Controls
import app.core.net.Backend
import app.core.screens.TourPhotos
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** The bottom bar as the panel has it: its order, the likes out of it, the tab the app opens with, and where Back leads. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-xhdpi")
class MainBarControlsTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val asked = Channel<MainTab>(Channel.CONFLATED)

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    private fun open(controls: String) {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        shadowOf(app.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { totalMem = 8L shl 30 })
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("fa")
        val graph = app.appGraph
        graph.config.start()
        TourPhotos.install(app)
        val here = ControlsHere(Controls(Json.parseToJsonElement(controls).jsonObject))
        compose.setContent {
            val config by graph.config.config.collectAsStateWithLifecycle()
            AppTheme(template = Templates.of(if (isSystemInDarkTheme()) Templates.NEON else Templates.WHITE)) {
                CompositionLocalProvider(LocalAppGraph provides graph, LocalAppName provides AppBrand.appName, LocalControls provides here) {
                    if (config != null) Surface(Modifier.fillMaxSize()) { MainRoute(tabRequests = asked.receiveAsFlow()) }
                }
            }
        }
        compose.waitUntil(10_000) { tabs().isNotEmpty() }
    }

    private val tabRole = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)

    /** The bar's tabs in order, the chosen one marked. */
    private fun tabs(): List<String> = compose.onAllNodes(tabRole).fetchSemanticsNodes().filter { it.boundsInRoot.top > app.resources.displayMetrics.heightPixels * 0.8f }.map { node ->
        val label = node.config.getOrElse(SemanticsProperties.Text) { emptyList() }.lastOrNull()?.text ?: node.config.getOrElse(SemanticsProperties.ContentDescription) { emptyList() }.first()
        if (node.config.getOrElse(SemanticsProperties.Selected) { false }) "[$label]" else label
    }

    private fun str(@StringRes id: Int) = app.resources.getString(id)

    private fun names(vararg tabs: MainTab, chosen: MainTab?) = tabs.map { if (it == chosen) "[${str(it.label)}]" else str(it.label) }

    private fun press(tab: MainTab) {
        val at = tabs().indexOfFirst { it.trim('[', ']') == str(tab.label) }
        val all = compose.onAllNodes(tabRole)
        val offset = all.fetchSemanticsNodes().size - tabs().size
        all[offset + at].performClick()
        compose.waitForIdle()
    }

    private fun back() {
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
    }

    private fun capture(name: String) {
        val dir = System.getenv("SCREENS_DIR")?.takeIf { it.isNotBlank() } ?: return
        compose.waitForIdle()
        val file = File(dir, "$name.png").apply { parentFile?.mkdirs() }
        file.outputStream().use { compose.onAllNodes(isRoot())[0].captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test
    fun theAppAsItIsBuilt() {
        open("{}")
        assertEquals(names(MainTab.HOME, MainTab.DISCOVER, MainTab.LIKES, MainTab.CHATS, MainTab.SETTINGS, chosen = MainTab.HOME), tabs())
    }

    @Test
    fun theBarFollowsThePanel() {
        open("""{"tabs.order":{"order":["discover","home","chats","likes","settings"],"off":["likes"]},"tabs.first":"discover"}""")
        fun bar(chosen: MainTab?) = names(MainTab.DISCOVER, MainTab.HOME, MainTab.CHATS, MainTab.SETTINGS, chosen = chosen)
        assertEquals(bar(MainTab.DISCOVER), tabs())
        capture("bar-discover-first")
        // Back from any other tab comes to the one the app opened with.
        press(MainTab.CHATS)
        assertEquals(bar(MainTab.CHATS), tabs())
        back()
        assertEquals(bar(MainTab.DISCOVER), tabs())
        // The likes are still there (a notification's tap), with no tab of theirs lit.
        asked.trySend(MainTab.LIKES)
        compose.waitUntil(5_000) { tabs() == bar(null) }
        capture("bar-likes-outside")
        back()
        assertEquals(bar(MainTab.DISCOVER), tabs())
        press(MainTab.HOME)
        assertEquals(bar(MainTab.HOME), tabs())
        capture("bar-home")
    }

    @Test
    fun aFirstTabThatIsNotInTheBarGivesWayToTheBarsFirst() {
        open("""{"tabs.order":{"order":["chats","home","discover","likes","settings"],"off":["likes"]},"tabs.first":"likes"}""")
        assertEquals(names(MainTab.CHATS, MainTab.HOME, MainTab.DISCOVER, MainTab.SETTINGS, chosen = MainTab.CHATS), tabs())
    }
}
