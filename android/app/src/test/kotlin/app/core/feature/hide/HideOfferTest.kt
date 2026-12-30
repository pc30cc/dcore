package app.core.feature.hide

import android.app.Application
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.brand.LocalMarket
import app.core.brand.Market
import app.core.feature.auth.PhoneNumbers
import app.core.feature.onboarding.SignUpTheme
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.time.Instant
import java.time.LocalDate

/** The offer in sign-up: one page, one press past it, and nobody leaves it believing something that did not happen. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class HideOfferTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: Application get() = ApplicationProvider.getApplicationContext()
    private val now = Instant.parse("2026-12-30T15:14:00Z")
    private val calls = mutableListOf<String>()
    private var list by mutableStateOf(HiddenList(people = emptyList()))
    private var form by mutableStateOf(HideForm(PhoneNumbers.country("IR")!!))
    private val negar = HiddenPerson("7", "7", now, "Negar", "67")
    private val sara = HiddenPerson("new.1", null, now, "Sara", "31")

    private fun str(id: Int): String = app.getString(id)

    private fun show() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalMarket provides Market(listOf("IR"))) {
                    SignUpTheme {
                        HideOfferPage(
                            list,
                            form,
                            HideHands(calls),
                            onContacts = { calls += "contacts" },
                            onDone = { calls += "done" },
                            now = now,
                            today = LocalDate.of(2026, 12, 30),
                        )
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun press(id: Int) {
        compose.onNode(hasText(str(id)) and hasClickAction()).performClick()
        compose.waitForIdle()
    }

    private fun change(change: () -> Unit) {
        compose.runOnUiThread(change)
        compose.waitForIdle()
    }

    private fun secure() = compose.activity.window.attributes.flags and FLAG_SECURE != 0

    @Test
    fun laterGoesOnAtOnce() {
        show()
        // What anybody wants to know before they answer, for as long as nobody is on the list.
        compose.onAllNodes(hasText(str(R.string.hide_offer_unread))).assertCountEquals(1)
        compose.onAllNodes(hasText(str(R.string.hide_offer_untold))).assertCountEquals(1)
        press(R.string.hide_offer_later)
        assertEquals(listOf("done"), calls)
        assertFalse("nothing to hide on it yet: the page may be photographed like its neighbours", secure())
    }

    @Test
    fun bothWaysAreOnePressBehindTheButton() {
        show()
        press(R.string.hide_offer_add)
        press(R.string.hide_contacts)
        assertEquals(listOf("contacts"), calls)
        press(R.string.hide_offer_add)
        press(R.string.hide_write)
        assertEquals(listOf("contacts", "write"), calls)
    }

    @Test
    fun aNumberIsNobodyElsesToSeeWhileItIsWritten() {
        show()
        change { form = form.copy(open = true, number = "09123456767") }
        assertTrue(secure())
        // The sheet goes, and the number stands on the page now.
        change {
            form = form.copy(open = false, number = "")
            list = HiddenList(people = listOf(negar))
        }
        assertTrue(secure())
        change { list = HiddenList(people = emptyList()) }
        assertFalse(secure())
        change { list = HiddenList(people = emptyList(), words = listOf(HideWord.Refused(1, HideRefusal.Offline, "Sara", "+989120000031"))) }
        assertTrue("whose number was not taken stands on it with a name", secure())
    }

    /** A sheet and a dialog are windows of their own. */
    @Test
    fun neitherIsTheSheetItIsWrittenInNorWhatIsSaidOverThePage() {
        fun latest() = ShadowDialog.getLatestDialog().window!!.attributes.flags and FLAG_SECURE != 0
        show()
        change { form = form.copy(open = true, number = "09123456767") }
        compose.onNode(hasTestTag(HIDE_SHEET_TAG), useUnmergedTree = true).assertExists()
        assertTrue("the sheet with the number in it", latest())
        change {
            form = form.copy(open = false, number = "")
            list = HiddenList(people = emptyList(), words = listOf(HideWord.Refused(1, HideRefusal.Offline, "Sara", "+989120000031")))
        }
        compose.onNode(hasText(str(R.string.error_offline)) and hasAnyAncestor(isDialog())).assertExists()
        assertTrue("the word with her name in it", latest())
    }

    @Test
    fun withSomebodyOnTheListItShowsThemAndGoesOn() {
        show()
        change { list = HiddenList(people = listOf(negar), words = listOf(HideWord.Done(1)), last = 1) }
        compose.onAllNodes(hasText(str(R.string.hide_done))).assertCountEquals(1)
        val said = compose.onNode(hasText(str(R.string.hide_done))).getUnclippedBoundsInRoot()
        val negarIs = compose.onNode(hasText("Negar")).getUnclippedBoundsInRoot()
        assertTrue("what came of it stands over the people: under a long list nobody sees it", said.bottom <= negarIs.top)
        compose.onAllNodes(hasText(str(R.string.hide_offer_later))).assertCountEquals(0)
        compose.onAllNodes(hasText(str(R.string.hide_offer_unread))).assertCountEquals(0)
        assertTrue(secure())
        press(R.string.hide_another)
        press(R.string.hide_contacts)
        press(R.string.onboarding_continue)
        assertEquals(listOf("told 1", "contacts", "done"), calls)
    }

    /** The word has its room before it comes: the page does not go down and up again for one contact. */
    @Test
    @Config(qualifiers = "+fa-w320dp-h640dp")
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun theTitleStandsStillWhenTheWordComes() {
        show()
        fun title() = compose.onNode(hasText(str(R.string.hide_offer_title))).getUnclippedBoundsInRoot().top
        val before = title()
        change { list = HiddenList(people = emptyList(), coming = listOf(sara), last = 1) }
        compose.onAllNodes(hasText(str(R.string.hide_done))).assertCountEquals(0)
        val coming = title()
        assertEquals("nor when the first one is on the way", before.value, coming.value, 8f)
        change { list = HiddenList(people = listOf(sara.copy(id = "8")), words = listOf(HideWord.Done(1)), last = 1) }
        compose.onAllNodes(hasText(str(R.string.hide_done))).assertCountEquals(1)
        assertEquals(coming.value, title().value, 1f)
    }

    @Test
    fun aGoodWordIsAboutTheLastNumberOnly() {
        show()
        change { list = HiddenList(people = listOf(negar), words = listOf(HideWord.Done(1)), last = 1) }
        compose.onAllNodes(hasText(str(R.string.hide_done))).assertCountEquals(1)
        change { list = HiddenList(people = listOf(negar), coming = listOf(sara), last = 2) }
        compose.onAllNodes(hasText(str(R.string.hide_done))).assertCountEquals(0)
        // She is not on the list: nothing here may sound as if she were.
        change { list = HiddenList(people = listOf(negar), last = 2) }
        compose.onAllNodes(hasText(str(R.string.hide_done))).assertCountEquals(0)
    }

    @Test
    fun nobodyGoesOnWhileANumberIsOnItsWay() {
        list = HiddenList(people = listOf(negar), coming = listOf(sara))
        show()
        compose.onNode(hasText("Sara") and hasText(str(R.string.hide_coming))).performScrollTo()
        compose.onAllNodes(hasText(str(R.string.onboarding_continue)) and hasClickAction()).fetchSemanticsNodes().forEach { node ->
            assertTrue("not to be pressed while it waits", SemanticsProperties.Disabled in node.config)
        }
        change { list = HiddenList(people = listOf(sara.copy(id = "8"), negar)) }
        press(R.string.onboarding_continue)
        assertEquals(listOf("done"), calls)
    }

    @Test
    fun aFullDayIsNoReasonToStay() {
        list = HiddenList(people = listOf(negar), pause = HidePause(now.plusSeconds(200_000), HideRefusal.Day))
        show()
        compose.onNode(hasText(str(R.string.hide_another)) and hasClickAction()).assertIsNotEnabled()
        compose.onAllNodes(hasText(str(R.string.hide_day_title), substring = true)).assertCountEquals(1)
        press(R.string.onboarding_continue)
        assertEquals(listOf("done"), calls)
        // With nobody on the list any more the same holds, and «later» is the way on.
        change { list = list.copy(people = emptyList()) }
        compose.onNode(hasText(str(R.string.hide_offer_add)) and hasClickAction()).assertIsNotEnabled()
        compose.onAllNodes(hasText(str(R.string.hide_day_title), substring = true)).assertCountEquals(1)
        press(R.string.hide_offer_later)
        assertEquals(listOf("done", "done"), calls)
    }

    @Test
    fun switchedOffMeanwhileItIsSaidOnceAndSignUpGoesOn() {
        list = HiddenList(people = listOf(negar), unread = HideRefusal.Off)
        show()
        press(R.string.action_ok)
        assertEquals(listOf("done"), calls)
    }

    @Test
    fun switchedOffBeforeAnybodyWasAddedSignUpGoesOnWithoutAWord() {
        list = HiddenList(unread = HideRefusal.Off)
        show()
        compose.onAllNodes(hasText(str(R.string.hide_off_title), substring = true)).assertCountEquals(0)
        assertEquals(listOf("done"), calls)
    }
}
