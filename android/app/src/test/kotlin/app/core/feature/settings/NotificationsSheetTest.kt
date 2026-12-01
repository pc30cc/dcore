package app.core.feature.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.NotificationPrefs
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The Notifications sheet: the two groups sign-up asked about, then «Offers»
 * with its line, off unless the person turned it on; its switch says only
 * whether offers are on (the groups are a separate callback); nothing moves
 * until the account's own values are read; in Persian too.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class NotificationsSheetTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private fun show(prefs: () -> NotificationPrefs?, loaded: () -> Boolean = { true }) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                NotificationsSheet(
                    prefs(),
                    loaded = loaded(),
                    onDismiss = {},
                    onOffers = { calls += "offers:$it" },
                ) { matches, messages -> calls += "groups:$matches:$messages" }
            }
        }
        compose.waitForIdle()
    }

    private val offers get() = compose.onNode(isToggleable() and hasText("Offers"))

    @Test
    fun threeSwitchesWithOffersOffByDefaultAndItsLine() {
        show({ NotificationPrefs() })
        compose.onAllNodes(isToggleable()).assertCountEquals(3)
        offers.assertIsOff()
        offers.assertIsEnabled()
        compose.onNode(isToggleable() and hasText("Occasional offers. Off unless you turn them on.")).assertExists()
        compose.onNode(isToggleable() and hasText("Matches and likes")).assertIsOn()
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
    @Config(qualifiers = "+fa")
    fun inPersian() {
        show({ NotificationPrefs(offers = true) })
        compose.onNode(isToggleable() and hasText("پیشنهادها")).assertIsOn()
        compose.onNode(isToggleable() and hasText("پیشنهادهای گاه‌به‌گاه. خاموشه، مگه این‌که خودت روشنش کنی.")).assertExists()
    }
}
