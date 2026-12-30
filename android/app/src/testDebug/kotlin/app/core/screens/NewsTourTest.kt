package app.core.screens

import android.app.NotificationManager
import android.widget.FrameLayout
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.settings.AlwaysSheet
import app.core.feature.settings.BatterySheet
import app.core.feature.settings.LegalSheet
import app.core.feature.settings.NewsAlone
import app.core.feature.settings.NewsHow
import app.core.feature.settings.NewsWay
import app.core.feature.settings.NotificationsSheet
import app.core.feature.settings.PhoneGuideSheet
import app.core.feature.settings.PhoneMaker
import app.core.feature.settings.SettingsLinks
import app.core.feature.settings.SettingsRoute
import app.core.model.NotificationPrefs
import app.core.net.Backend
import app.core.push.PushChannels
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.Dispatchers
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** What Settings says of news on this phone, state by state, with everything it leads to; and what is said of crashes under the rules. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class NewsTourTest : PictureTour() {

    override var part = ""

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    @Test @Config(qualifiers = "+fa") fun light() = all()
    @Test @Config(qualifiers = "+fa-night") fun dark() = all()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun small() = all()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-night-xhdpi", fontScale = 1.5f) fun smallLargeText() = all()
    @Test @Config(qualifiers = "+en") fun english() = all("en-")
    @Test @Config(qualifiers = "+tr-night") fun turkish() = all("tr-")

    private fun all(language: String = "") {
        part = language
        walk(
            "fine" to { Switches(NewsWay(always = false)) },
            "fine-play" to { Switches(NewsWay()) },
            "no-google" to { Switches(NewsWay(alone = NewsAlone(services = false, NewsHow.Every(15)), always = false, maker = R.string.phone_guide_xiaomi)) },
            "no-google-play" to { Switches(NewsWay(alone = NewsAlone(services = false, NewsHow.Every(60)))) },
            "at-once" to { Switches(NewsWay(alone = NewsAlone(services = false, NewsHow.AtOnce), always = true)) },
            "one-step-left" to { Switches(NewsWay(alone = NewsAlone(services = true, NewsHow.AtOnce), always = true, unfinished = true, maker = R.string.phone_guide_samsung)) },
            "for-now" to { Switches(NewsWay(alone = NewsAlone(services = false, NewsHow.ForNow))) },
            "only-open" to { Switches(NewsWay(alone = NewsAlone(services = false, NewsHow.OnlyOpen))) },
            "some-off" to { Switches(NewsWay(off = setOf(PushChannels.MESSAGES, PushChannels.CALLS), always = false)) },
            "some-off-no-google" to { Switches(NewsWay(off = setOf(PushChannels.CALLS), alone = NewsAlone(services = false, NewsHow.Every(15)), always = false)) },
            "phone-blocks" to { Switches(NewsWay(always = false, maker = R.string.phone_guide_huawei), blocked = true) },
            "always" to { AlwaysSheet({}, {}) },
            "battery" to { BatterySheet({}, {}) },
            *PhoneMaker.entries.map { maker -> "guide-${maker.name.lowercase()}" to @Composable { PhoneGuideSheet(maker, maker.calls(), {}, {}) } }.toTypedArray(),
            "legal" to { LegalSheet("https://app.example/terms", "https://app.example/privacy", "https://app.example/rules", {}, {}, {}, crashReports = true) },
        )
    }

    @Composable
    private fun Switches(way: NewsWay, blocked: Boolean = false) =
        NotificationsSheet(NotificationPrefs(), loaded = true, onDismiss = {}, onOffers = {}, blocked = blocked, way = way) {}

    /** Every stop on its own, and the end of the ones that do not fit. */
    private fun walk(vararg stops: Pair<String, @Composable () -> Unit>) {
        val at = mutableIntStateOf(0)
        show(emptyMap()) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) { key(at.intValue) { stops[at.intValue].second() } }
        }
        for ((index, stop) in stops.withIndex()) {
            compose.runOnUiThread { at.intValue = index }
            compose.waitForIdle()
            write(stop.first)
            val more = compose.onAllNodes(hasScrollAction()).fetchSemanticsNodes().lastIndex
            if (more < 0) continue
            val page = compose.onAllNodes(hasScrollAction())[more]
            val range = page.fetchSemanticsNode().config.getOrNull(SemanticsProperties.VerticalScrollAxisRange) ?: continue
            if (range.maxValue() <= 0f) continue
            page.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, range.maxValue()) }
            compose.waitForIdle()
            write("${stop.first}-end")
        }
    }

    @Test @Config(qualifiers = "+fa") fun rowLight() = row()
    @Test @Config(qualifiers = "+fa-night") fun rowDark() = row()

    /** The row in Settings while the phone keeps the notifications away. */
    private fun row() {
        part = "row-"
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        val graph = (app as CoreApp).graph
        shadowOf(app.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(false)
        show(emptyMap()) {
            CompositionLocalProvider(LocalAppGraph provides graph, LocalIoDispatcher provides Dispatchers.Main) {
                Surface(Modifier.fillMaxSize()) { SettingsRoute(SettingsLinks(onDelete = {})) }
            }
        }
        compose.onNode(hasText(app.getString(R.string.settings_notifications)) and hasClickAction()).performScrollTo()
        compose.waitForIdle()
        write("settings")
    }
}
