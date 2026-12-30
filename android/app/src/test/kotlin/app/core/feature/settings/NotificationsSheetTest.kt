package app.core.feature.settings

import android.app.NotificationManager
import android.content.Context
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.NotificationPrefs
import app.core.model.NotificationPrefsPatch
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The Notifications sheet: a switch per kind, then «Offers» with its line,
 * off unless the person turned it on (its switch says only whether offers
 * are on; the kinds are a separate callback, each naming only itself), then
 * names and message text, off by default; nothing moves until the account's
 * own values are read; over them, while the phone itself keeps the app's
 * notifications away, that and the way to its settings; in Persian too.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class NotificationsSheetTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private fun show(prefs: () -> NotificationPrefs?, loaded: () -> Boolean = { true }, blocked: () -> Boolean = { false }) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                NotificationsSheet(
                    prefs(),
                    loaded = loaded(),
                    onDismiss = {},
                    onOffers = { calls += "offers:$it" },
                    blocked = blocked(),
                    onAllow = { calls += "phone" },
                ) { patch -> calls += "kinds:$patch" }
            }
        }
        compose.waitForIdle()
    }

    private val offers get() = compose.onNode(isToggleable() and hasText("Offers"))

    @Test
    fun aSwitchPerKindWithOffersAndPreviewsOffByDefault() {
        show({ NotificationPrefs() })
        compose.onAllNodes(isToggleable()).assertCountEquals(6)
        offers.assertIsOff()
        offers.assertIsEnabled()
        compose.onNode(isToggleable() and hasText("Occasional offers. Off unless you turn them on.")).assertExists()
        for (kind in listOf("New matches", "Likes", "Messages", "Calls")) compose.onNode(isToggleable() and hasText(kind)).assertIsOn()
        compose.onNode(isToggleable() and hasText("Show names and messages")).performScrollTo().assertIsOff()
    }

    @Test
    fun eachSwitchAsksForItsOwnKindOnly() {
        show({ NotificationPrefs() })
        compose.onNode(isToggleable() and hasText("Likes")).performClick()
        compose.onNode(isToggleable() and hasText("Show names and messages")).performScrollTo().performClick()
        assertEquals(
            listOf("kinds:${NotificationPrefsPatch(likes = false)}", "kinds:${NotificationPrefsPatch(previews = true)}"),
            calls,
        )
    }

    @Test
    fun theOffersSwitchAsksOnlyForOffers() {
        var prefs by mutableStateOf(NotificationPrefs())
        show({ prefs })
        offers.performClick()
        assertEquals(listOf("offers:true"), calls)
        // The model's answer moves it; turning it off again asks for off.
        prefs = prefs.copy(offers = true)
        compose.waitForIdle()
        offers.assertIsOn()
        offers.performClick()
        assertEquals(listOf("offers:true", "offers:false"), calls)
    }

    @Test
    fun nothingMovesBeforeTheAccountIsRead() {
        show({ null }, loaded = { false })
        offers.assertIsOff()
        offers.assertIsNotEnabled()
        offers.performClick()
        assertEquals(emptyList<String>(), calls)
    }

    @Test
    fun whileThePhoneBlocksThemTheSheetSaysSoAndLeadsToItsSettings() {
        val note = hasText("Notifications are off on your phone") and hasClickAction()
        var blocked by mutableStateOf(true)
        show({ NotificationPrefs() }, blocked = { blocked })
        compose.onNode(note).performClick()
        assertEquals(listOf("phone"), calls)
        // What to send is still the account's own choice.
        compose.onAllNodes(isToggleable()).assertCountEquals(6)
        blocked = false
        compose.waitForIdle()
        compose.onAllNodes(note).assertCountEquals(0)
    }

    @Test
    fun whetherThePhoneBlocksThemIsReadAgainOnTheWayBack() {
        val phone = shadowOf(ApplicationProvider.getApplicationContext<Context>().getSystemService(NotificationManager::class.java))
        phone.setNotificationsEnabled(false)
        val screen = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry(this)
        }
        compose.runOnUiThread { screen.lifecycle.currentState = Lifecycle.State.RESUMED }
        var blocked: Boolean? = null
        compose.setContent { CompositionLocalProvider(LocalLifecycleOwner provides screen) { blocked = notificationsBlocked() } }
        compose.waitForIdle()
        assertEquals(true, blocked)
        compose.runOnUiThread {
            screen.lifecycle.currentState = Lifecycle.State.STARTED
            phone.setNotificationsEnabled(true)
            screen.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        compose.waitForIdle()
        assertEquals(false, blocked)
    }

    @Test
    @Config(qualifiers = "+fa")
    fun inPersian() {
        show({ NotificationPrefs(offers = true) })
        compose.onNode(isToggleable() and hasText("پیشنهادها")).assertIsOn()
        compose.onNode(isToggleable() and hasText("پیشنهادهای گاه‌به‌گاه. خاموشه، مگه این‌که خودت روشنش کنی.")).assertExists()
    }
}
