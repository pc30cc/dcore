package app.core.feature.card

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.settings.UnitsSheet
import app.core.model.DistanceUnit
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The person's units: automatic follows the account's country, metric and
 * imperial override it; a height follows the distance's unit, in feet and
 * inches where miles are shown; Settings → «واحدها» picks one.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class UnitsTest {

    @get:Rule val compose = createComposeRule()

    @Test
    fun aChoiceOverridesTheCountryAndAutomaticFollowsIt() {
        assertEquals(DistanceUnit.Mi, UnitChoice.Auto.resolve(DistanceUnit.Mi))
        assertEquals(DistanceUnit.Km, UnitChoice.Auto.resolve(DistanceUnit.Km))
        assertEquals(DistanceUnit.Km, UnitChoice.Auto.resolve(DistanceUnit.Unknown))
        for (account in DistanceUnit.entries) {
            assertEquals(DistanceUnit.Km, UnitChoice.Metric.resolve(account))
            assertEquals(DistanceUnit.Mi, UnitChoice.Imperial.resolve(account))
        }
        assertEquals(UnitChoice.Imperial, UnitChoice.of("imperial"))
        assertEquals("an unknown or missing key is automatic", UnitChoice.Auto, UnitChoice.of("furlongs"))
        assertEquals(UnitChoice.Auto, UnitChoice.of(null))
    }

    @Test
    fun centimetresAreWholeFeetAndInches() {
        assertEquals(5 to 7, Heights.feetInches(170))
        assertEquals(6 to 0, Heights.feetInches(183))
        // 180 cm is 70.87 in: 71 inches, 5′ 11″.
        assertEquals(5 to 11, Heights.feetInches(180))
        assertEquals(4 to 11, Heights.feetInches(150))
        assertEquals(0 to 0, Heights.feetInches(0))
    }

    private fun heights(unit: DistanceUnit): String {
        var out = ""
        compose.setContent {
            CompositionLocalProvider(LocalDistanceUnit provides unit) {
                val number = rememberNumbers()
                out = heightFact(170, LocalDistanceUnit.current, number)
            }
        }
        compose.waitForIdle()
        return out
    }

    @Test
    @Config(qualifiers = "en-w411dp-h891dp")
    fun aHeightFollowsTheUnit() {
        assertEquals("5′ 7″", heights(DistanceUnit.Mi))
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun persianSaysFeetAndInchesInWords() {
        assertEquals("۵ فوت و ۷ اینچ", heights(DistanceUnit.Mi))
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun kilometresKeepCentimetres() {
        assertEquals("۱۷۰ سانت", heights(DistanceUnit.Km))
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun settingsPicksTheUnits() {
        val chosen = mutableListOf<UnitChoice>()
        compose.setContent {
            AppTheme(template = Templates.White) {
                UnitsSheet(UnitChoice.Auto, onDismiss = {}) { chosen += it }
            }
        }
        compose.waitForIdle()
        compose.onAllNodes(hasText("خودکار، بر اساس کشورت")).assertCountEquals(1)
        compose.onNode(hasText("مایل و فوت")).performSemanticsAction(SemanticsActions.OnClick)
        // The sheet leaves with its own motion, then the choice is made.
        compose.waitForIdle()
        assertEquals(listOf(UnitChoice.Imperial), chosen)
    }
}
