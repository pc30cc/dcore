package app.core.feature.settings

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.brand.LocalMarket
import app.core.brand.Market
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * «موقعیت» and its list of cities, one sheet after the other: each leaves
 * with its own motion before the next one comes, whether a row was tapped,
 * the city was kept, or the phone could not tell where it is.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class PlaceSheetsTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    @Test
    fun aKeptCityClosesItsList() {
        var saved by mutableStateOf(false)
        compose.setContent {
            AppTheme(template = Templates.White) {
                PlaceCitySheet(PlaceUi(), travel = false, saved = saved, onDismiss = { calls += "dismiss" }, onSearch = {}) { _, _ -> }
            }
        }
        compose.waitForIdle()
        compose.onAllNodes(hasText("Which city?")).assertCountEquals(1)
        assertEquals(emptyList<String>(), calls)
        saved = true
        compose.waitForIdle()
        assertEquals(listOf("dismiss"), calls)
    }

    /** In an app for Iran the list is its provinces and cities, for the home and for a trip of so many days. */
    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun inIranItIsTheProvincesAndCities() {
        var travel by mutableStateOf(false)
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalMarket provides Market(listOf("IR")), LocalIoDispatcher provides Dispatchers.Main) {
                    key(travel) {
                        PlaceCitySheet(PlaceUi(), travel, saved = false, onDismiss = { calls += "dismiss" }, onSearch = { calls += "asked the server" }) { city, days -> calls += "${city.id} $days" }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNode(hasText("استان‌ها")).assertExists()
        compose.onNode(hasText("چند روز؟")).assertDoesNotExist()
        compose.onNode(hasText("شیراز") and isSelectable()).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf("115019 7"), calls)
        calls.clear()
        compose.runOnUiThread { travel = true }
        compose.waitForIdle()
        compose.onNode(hasText("۳ روز") and isSelectable()).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        compose.onNode(hasSetTextAction()).performTextInput("کیش")
        compose.waitForIdle()
        compose.onNode(hasText("کیش") and hasText("استان هرمزگان") and isSelectable()).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals("found without the server", listOf("126914 3"), calls)
    }

    @Test
    fun theListOfCitiesComesByARowOrWhenThePhoneCannotTell() {
        var byHand by mutableStateOf(false)
        compose.setContent {
            AppTheme(template = Templates.White) {
                LocationSheet(
                    PlaceUi(),
                    byHand = byHand,
                    until = { "" },
                    onDismiss = { calls += "dismiss" },
                    onUseLocation = {},
                    onPickCity = { calls += "cities" },
                    onTravel = {},
                    onEndTravel = {},
                )
            }
        }
        compose.waitForIdle()
        compose.onNode(hasText("Pick my city")).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        assertEquals(listOf("dismiss", "cities"), calls)
        calls.clear()
        byHand = true
        compose.waitForIdle()
        assertEquals(listOf("dismiss", "cities"), calls)
    }
}
