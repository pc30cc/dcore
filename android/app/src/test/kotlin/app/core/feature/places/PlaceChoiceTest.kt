package app.core.feature.places

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.places.Province
import app.core.places.Town
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

/**
 * The picker of provinces and cities: by hand (a province, then its city) or
 * by a name, in one tap each; the place that stands is shown and can be taken
 * away, and while one is on its way nothing else is taken.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp")
class PlaceChoiceTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()
    private var chosen by mutableStateOf<String?>(null)
    private var saving by mutableStateOf<String?>(null)
    private var saved by mutableStateOf(false)
    private var error by mutableStateOf<String?>(null)

    /** The sheet as a page opens it; [whole]: a province may be the answer itself. */
    private fun open(whole: Boolean = true) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalIoDispatcher provides Dispatchers.Main) {
                    PlaceSheet(
                        "اصالتاً اهل",
                        onDismiss = { calls += "dismiss" },
                        onTown = { town: Town -> calls += town.name },
                        chosen = chosen,
                        saving = saving,
                        saved = saved,
                        error = error,
                        onProvince = if (whole) ({ province: Province -> calls += "استان ${province.name}" }) else null,
                        onClear = if (chosen != null) ({ calls += "clear" }) else null,
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    private val sheet = hasAnyAncestor(isDialog())
    private val heading = SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading)

    private fun scrollTo(text: String) {
        compose.onNode(hasScrollToIndexAction() and sheet).performScrollToNode(hasText(text) and hasClickAction())
        compose.waitForIdle()
    }

    /** A province's row, which opens it. */
    private fun openProvince(name: String) {
        compose.onNode(hasText(name) and isButton and sheet).performClick()
        compose.waitForIdle()
    }

    private val isButton = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button)

    private fun type(text: String) {
        compose.onNode(hasSetTextAction() and sheet).performTextClearance()
        compose.onNode(hasSetTextAction() and sheet).performTextInput(text)
        compose.waitForIdle()
    }

    private fun backKey() {
        compose.runOnUiThread { ShadowDialog.getLatestDialog().onBackPressed() }
        compose.waitForIdle()
    }

    @Test
    fun aProvinceThenACityOfIt() {
        open()
        scrollTo("فارس")
        openProvince("فارس")
        compose.onNode(hasText("فارس") and heading).assertIsDisplayed()
        // Its capital leads, said to be it.
        compose.onNode(hasText("شیراز") and hasText("مرکز استان") and isSelectable()).performClick()
        assertEquals(listOf("شیراز"), calls)
    }

    @Test
    fun aBigCityInOneTap() {
        open()
        compose.onNode(hasText("مشهد") and isSelectable() and sheet).performClick()
        assertEquals(listOf("مشهد"), calls)
    }

    @Test
    fun aNameFindsItAnywhere() {
        open()
        type("خمینی شهر")
        compose.onNode(hasText("خمینی‌شهر") and hasText("استان اصفهان") and isSelectable()).performClick()
        assertEquals(listOf("خمینی‌شهر"), calls)
        // A province by its name opens; it is not an answer by itself.
        type("کردستان")
        openProvince("استان کردستان")
        compose.onNode(hasText("کردستان") and heading).assertIsDisplayed()
        assertEquals(1, calls.size)
        type("پاریس")
        compose.onNode(hasText("همچین شهری پیدا نشد")).assertIsDisplayed()
    }

    @Test
    fun aWholeProvinceOnlyWhereItIsAnAnswer() {
        open()
        type("یزد")
        openProvince("استان یزد")
        compose.onNode(hasText("استان یزد") and hasText("شهرش رو نمی‌گم") and isSelectable()).performClick()
        assertEquals(listOf("استان یزد"), calls)
    }

    @Test
    fun whereSomebodyLivesIsACity() {
        open(whole = false)
        type("یزد")
        openProvince("استان یزد")
        compose.onNode(hasText("یزد") and heading).assertIsDisplayed()
        compose.onNode(hasText("شهرش رو نمی‌گم")).assertDoesNotExist()
    }

    /** Back leaves the province before it leaves the sheet, with the list where it was. */
    @Test
    fun backGoesToTheCountryFirst() {
        open()
        scrollTo("هرمزگان")
        openProvince("هرمزگان")
        compose.onNode(hasText("هرمزگان") and heading).assertIsDisplayed()
        backKey()
        compose.onNode(hasText("هرمزگان") and heading).assertDoesNotExist()
        compose.onNode(hasText("هرمزگان") and hasClickAction()).assertIsDisplayed()
        assertEquals(emptyList<String>(), calls)
        // The same by the disc beside its name.
        openProvince("هرمزگان")
        compose.onNode(hasContentDescription("همه‌ی استان‌ها") and sheet).performClick()
        compose.waitForIdle()
        compose.onNode(hasText("هرمزگان") and heading).assertDoesNotExist()
        backKey()
        assertEquals(listOf("dismiss"), calls)
    }

    @Test
    fun whatStandsIsFirstAndCanBeTakenAway() {
        chosen = "c:115019"
        open()
        compose.onNode(hasText("شیراز") and hasText("انتخاب فعلی")).assertIsDisplayed()
        compose.onNode(hasText("شیراز") and isSelectable() and sheet).assertIsSelected()
        compose.onNode(hasContentDescription("برش دار") and sheet).performClick()
        assertEquals(listOf("clear"), calls)
        // A province that stands is called one.
        compose.runOnUiThread { chosen = "p:4" }
        compose.waitForIdle()
        compose.onNode(hasText("استان اصفهان") and hasText("انتخاب فعلی")).assertIsDisplayed()
    }

    @Test
    fun whileOneIsOnItsWayNothingElseIsTakenAndThenTheSheetLeaves() {
        open()
        type("شیراز")
        compose.runOnUiThread { saving = "c:115019" }
        compose.waitForIdle()
        compose.onNode(hasText("شیراز") and isSelectable() and sheet).assertIsNotEnabled()
        backKey()
        assertEquals("it cannot be closed under a save", emptyList<String>(), calls)
        // It did not come through: said under the field, and the rows are back.
        compose.runOnUiThread { saving = null; error = "ذخیره نشد" }
        compose.waitForIdle()
        compose.onNode(hasText("ذخیره نشد")).assertIsDisplayed()
        compose.onNode(hasText("شیراز") and isSelectable() and sheet).performClick()
        assertEquals(listOf("شیراز"), calls)
        compose.runOnUiThread { saved = true }
        compose.waitForIdle()
        assertEquals(listOf("شیراز", "dismiss"), calls)
    }

    @Test
    fun noCountryIsEverNamed() {
        open()
        for (word in listOf("ایران", "کشور", "ترکیه")) compose.onAllNodes(hasText(word, substring = true)).assertCountEquals(0)
    }
}
