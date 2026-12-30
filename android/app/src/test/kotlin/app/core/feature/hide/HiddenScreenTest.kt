package app.core.feature.hide

import android.app.Application
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.saveable.SaveableStateRegistry
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.brand.LocalMarket
import app.core.brand.Market
import app.core.feature.auth.PhoneNumbers
import app.core.model.HiddenContactsConfig
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.Duration
import java.time.Instant
import java.time.LocalDate

/**
 * «پنهان از آشناها», the page: both ways in, a row's menu, its swipe and what
 * is asked before it goes, every word the page has to say said once and by
 * the right voice, and nothing of a number or a name where somebody else
 * could find it.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class HiddenScreenTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: Application get() = ApplicationProvider.getApplicationContext()
    private val now = Instant.parse("2026-12-30T15:14:00Z")
    private val iran = PhoneNumbers.country("IR")!!
    private val calls = mutableListOf<String>()

    private var list by mutableStateOf(HiddenList(people = emptyList()))
    private var form by mutableStateOf(HideForm(iran))
    private var config by mutableStateOf(HiddenContactsConfig(enabled = true))
    private var there by mutableStateOf(true)
    private val saved = SaveableStateRegistry(restoredValues = null, canBeSaved = { true })

    private fun person(id: String, name: String?, tail: String?, days: Long) = HiddenPerson(id, id, now.minus(Duration.ofDays(days)), name, tail)

    private val two = listOf(person("7", "Negar", "67", 0), person("3", null, null, 4))

    private fun str(id: Int, vararg args: Any): String = app.getString(id, *args)

    private fun show() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalMarket provides Market(listOf("IR")), LocalSaveableStateRegistry provides saved) {
                    if (there) {
                        HiddenScreen(list, form, config, HideHands(calls), onContacts = { calls += "contacts" }, onBack = { calls += "back" }, now = now, today = LocalDate.of(2026, 12, 30))
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun change(change: () -> Unit) {
        compose.runOnUiThread(change)
        compose.waitForIdle()
    }

    private val dialog = hasAnyAncestor(isDialog())

    /** What stands on the page, and must; the one below, what is asked or said over it. */
    private fun page(id: Int, vararg args: Any): SemanticsNodeInteraction = compose.onNode(hasText(str(id, *args)) and !dialog).assertExists()

    private fun asked(id: Int, vararg args: Any): SemanticsNodeInteraction = compose.onNode(hasText(str(id, *args)) and dialog).assertExists()

    private fun count(text: String, times: Int) = compose.onAllNodes(hasText(text)).assertCountEquals(times)

    @Test
    fun bothWaysInAreThereBeforeTheListIsKnown() {
        list = HiddenList()
        show()
        page(R.string.hide_contacts).performClick()
        page(R.string.hide_write).performClick()
        assertEquals(listOf("contacts", "write"), calls)
        count(str(R.string.hide_limit), 1)
        count(str(R.string.hide_empty_title), 0)
        change { list = HiddenList(people = emptyList()) }
        count(str(R.string.hide_empty_title), 1)
    }

    @Test
    fun aRowTellsItsNameTheEndOfItsNumberAndSinceWhenAndOneFromAnotherPhoneOnlyTheDay() {
        list = HiddenList(people = two)
        show()
        count("Negar", 1)
        count(str(R.string.hide_unnamed), 1)
        compose.onAllNodes(hasText(app.resources.getQuantityString(R.plurals.hide_since_days, 4, "4"), substring = true)).assertCountEquals(1)
        // Dots are not read out.
        val line = compose.onNode(hasText(str(R.string.hide_tail_spoken, ltr("67")), substring = true)).fetchSemanticsNode()
        val spoken = line.config.getOrNull(SemanticsProperties.Text).orEmpty().joinToString()
        assertFalse("•" in spoken)
        assertTrue(str(R.string.hide_since_today) in spoken)
    }

    @Test
    fun aTapOpensWhatCanBeDoneAndComingOffIsAskedAbout() {
        list = HiddenList(people = two)
        show()
        compose.onNode(hasText("Negar") and hasClickAction()).performScrollTo().performClick()
        compose.onNode(hasText(str(R.string.hide_remove)) and hasClickAction()).performClick()
        asked(R.string.hide_ask, "\u2068Negar\u2069")
        asked(R.string.hide_ask_no).performClick()
        assertEquals(emptyList<String>(), calls)
        compose.onAllNodes(isDialog()).assertCountEquals(0)

        compose.onNode(hasText(str(R.string.hide_unnamed)) and hasClickAction()).performScrollTo().performClick()
        compose.onNode(hasText(str(R.string.hide_remove)) and hasClickAction()).performClick()
        asked(R.string.hide_ask_unnamed)
        asked(R.string.hide_ask_yes).performClick()
        assertEquals(listOf("unhide 3"), calls)
    }

    @Test
    fun aSwipeToEitherSideAsksToo() {
        list = HiddenList(people = two)
        show()
        compose.onNode(hasText("Negar") and hasClickAction()).performScrollTo().performTouchInput { swipeLeft() }
        asked(R.string.hide_ask, "\u2068Negar\u2069")
        asked(R.string.hide_ask_no).performClick()
        compose.onNode(hasText("Negar") and hasClickAction()).performTouchInput { swipeRight() }
        asked(R.string.hide_ask_yes).performClick()
        assertEquals(listOf("unhide 7"), calls)
        // A finger that thought better of it.
        compose.onNode(hasText("Negar") and hasClickAction()).performTouchInput { swipeRight(startX = centerX, endX = centerX + 60 * density) }
        compose.onAllNodes(isDialog()).assertCountEquals(0)
    }

    /** In a page read from right to left as well: what is pushed goes with the finger, not against it. */
    @Test
    @Config(qualifiers = "+fa")
    fun aRowGoesWithTheFinger() {
        list = HiddenList(people = two)
        show()
        val row = compose.onNode(hasText("Negar") and hasClickAction()).performScrollTo()
        fun at() = row.fetchSemanticsNode().positionInRoot.x
        val rest = at()
        row.performTouchInput {
            down(center)
            repeat(4) { moveBy(Offset(20 * density, 0f)) }
        }
        compose.waitForIdle()
        assertTrue("to the right", at() > rest)
        row.performTouchInput { repeat(8) { moveBy(Offset(-20 * density, 0f)) } }
        compose.waitForIdle()
        assertTrue("to the left", at() < rest)
        row.performTouchInput { cancel() }
    }

    @Test
    fun whoeverListensToTheRowCanDoBothWithoutTheMenu() {
        list = HiddenList(people = two)
        show()
        val row = compose.onNode(hasText("Negar") and hasClickAction()).fetchSemanticsNode()
        val actions = row.config[SemanticsActions.CustomActions]
        assertEquals(listOf(str(R.string.hide_remove), str(R.string.hide_name_change)), actions.map { it.label })
        change { actions.first().action() }
        asked(R.string.hide_ask, "\u2068Negar\u2069")
    }

    @Test
    fun aNameIsChangedOnThisPhone() {
        list = HiddenList(people = two)
        show()
        compose.onNode(hasText(str(R.string.hide_unnamed)) and hasClickAction()).performScrollTo().performClick()
        compose.onNode(hasText(str(R.string.hide_name_add)) and hasClickAction()).performClick()
        asked(R.string.hide_name_title)
        asked(R.string.edit_save).performClick()
        compose.waitForIdle()
        assertEquals(listOf("call 3 "), calls)
    }

    @Test
    fun whoIsOnTheirWayIsShownAndCannotBePressed() {
        list = HiddenList(people = two, coming = listOf(HiddenPerson("new.1", null, now, "Sara", "31")))
        show()
        compose.onNode(hasText("Sara") and hasText(str(R.string.hide_coming))).assertIsNotEnabled()
        change { list = HiddenList(people = two.map { it.copy(leaving = true) }) }
        compose.onNode(hasText("Negar") and hasClickAction()).assertIsNotEnabled()
    }

    @Test
    fun aGoodWordIsSaidOnceAndTheNextOneComesTheSameWay() {
        show()
        page(R.string.hide_write).performClick()
        change { list = HiddenList(people = two, words = listOf(HideWord.Done(1)), last = 1) }
        page(R.string.hide_done)
        assertEquals(listOf("write", "told 1"), calls)
        compose.onNode(hasText(str(R.string.hide_another)) and hasClickAction()).performClick()
        compose.waitForIdle()
        assertEquals("the way the last one came", listOf("write", "told 1", "write"), calls)

        page(R.string.hide_contacts).performScrollTo().performClick()
        change { list = HiddenList(people = two, words = listOf(HideWord.There(2)), last = 2) }
        page(R.string.hide_there)
        compose.onNode(hasText(str(R.string.hide_another)) and hasClickAction()).performClick()
        compose.waitForIdle()
        assertEquals("contacts", calls.last())

        change { list = HiddenList(people = two, words = listOf(HideWord.Done(3)), last = 3) }
        page(R.string.hide_done)
        compose.mainClock.advanceTimeBy(20_000)
        count(str(R.string.hide_done), 0)
    }

    @Test
    fun aGoodWordIsAboutTheLastNumberOnly() {
        val sara = HiddenPerson("new.2", null, now, "Sara", "31")
        list = HiddenList(people = two, last = 1)
        show()
        change { list = HiddenList(people = two, words = listOf(HideWord.Done(1)), last = 1) }
        page(R.string.hide_done)
        // The next one was asked for while it stood there.
        change { list = HiddenList(people = two, coming = listOf(sara), last = 2) }
        compose.mainClock.advanceTimeBy(1_000)
        count(str(R.string.hide_done), 0)
        // And here the next one was on its way before the answer came.
        change { list = HiddenList(people = two, coming = listOf(sara.copy(key = "new.4")), words = listOf(HideWord.Done(3)), last = 4) }
        compose.mainClock.advanceTimeBy(1_000)
        count(str(R.string.hide_done), 0)
        assertEquals(listOf("told 1", "told 3"), calls)
        change { list = HiddenList(people = two, words = listOf(HideWord.Done(4)), last = 4) }
        page(R.string.hide_done)
    }

    @Test
    fun aNumberThatIsNotOnTheListStandsThereUntilItWasRead() {
        list = HiddenList(people = two, words = listOf(HideWord.Refused(1, HideRefusal.Offline, "Sara", "+989120000031")))
        show()
        asked(R.string.hide_refused, "\u2068Sara\u2069")
        asked(R.string.error_offline)
        asked(R.string.action_try_again).performClick()
        assertEquals(listOf("again 1"), calls)
        change { list = HiddenList(people = two, words = listOf(HideWord.Refused(2, HideRefusal.Own, null, "+989120000031"))) }
        asked(R.string.hide_refused_unnamed)
        asked(R.string.hide_error_own)
        asked(R.string.action_ok).performClick()
        assertEquals("told 2", calls.last())
        change { list = HiddenList(people = two, words = listOf(HideWord.Refused(3, HideRefusal.Full, "Sara", "+989120000031"))) }
        asked(R.string.hide_full_title)
        asked(R.string.hide_full_body)
        asked(R.string.action_ok).performClick()
        assertEquals("told 3", calls.last())
    }

    @Test
    fun whoIsStillOnTheListAfterAllIsTakenOffFromThereOnceMore() {
        list = HiddenList(people = two, words = listOf(HideWord.Stayed(1, HideRefusal.Offline, "7")))
        show()
        asked(R.string.hide_stayed)
        asked(R.string.error_offline)
        asked(R.string.action_try_again).performClick()
        assertEquals(listOf("told 1", "unhide 7"), calls)
        change { list = HiddenList(people = two, words = listOf(HideWord.Stayed(2, HideRefusal.Failed, null))) }
        asked(R.string.action_try_again).performClick()
        assertEquals(listOf("told 2", "unhide all"), calls.drop(2))
        // Asked too often already: nothing to press but «all right».
        change { list = HiddenList(people = two, words = listOf(HideWord.Stayed(3, HideRefusal.Often, "7"))) }
        compose.onAllNodes(hasText(str(R.string.action_try_again))).assertCountEquals(0)
        asked(R.string.action_ok).performClick()
        assertEquals("told 3", calls.last())
    }

    @Test
    fun switchedOffMeanwhileItIsSaidAndThePageIsLeft() {
        list = HiddenList(people = two)
        show()
        change { config = config.copy(enabled = false) }
        asked(R.string.hide_off_title)
        asked(R.string.hide_off_body)
        asked(R.string.action_ok).performClick()
        assertEquals(listOf("back"), calls)
        compose.waitForIdle()
        compose.onAllNodes(isDialog()).assertCountEquals(0)
    }

    @Test
    fun whoIsNotOnTheListBecauseItWasSwitchedOffIsNamedBeforeThePageIsLeft() {
        val sara = HideWord.Refused(1, HideRefusal.Off, "Sara", "+989120000031")
        val nameless = HideWord.Refused(2, HideRefusal.Off, null, "+989120000032")
        list = HiddenList(people = two, unread = HideRefusal.Off, words = listOf(sara, nameless))
        show()
        val why = "${str(R.string.hide_off_title)}. ${str(R.string.hide_off_body)}"
        asked(R.string.hide_refused, "\u2068Sara\u2069")
        count(why, 1)
        asked(R.string.action_ok).performClick()
        assertEquals("the other one first", listOf("told 1"), calls)
        change { list = list.copy(words = listOf(nameless)) }
        asked(R.string.hide_refused_unnamed)
        count(why, 1)
        count(str(R.string.hide_unread), 0)
        asked(R.string.action_ok).performClick()
        assertEquals(listOf("told 1", "told 2", "back"), calls)
        compose.waitForIdle()
        compose.onAllNodes(isDialog()).assertCountEquals(0)
    }

    @Test
    fun switchedOffWithNobodyOnTheListNobodyIsSpokenOf() {
        list = HiddenList(people = emptyList(), unread = HideRefusal.Off)
        show()
        asked(R.string.hide_off_title)
        compose.onAllNodes(hasText(str(R.string.hide_off_body), substring = true)).assertCountEquals(0)
    }

    @Test
    fun howManyAreLeftIsSaidOnlyOnceItMatters() {
        list = HiddenList(people = two, spent = 2, day = LocalDate.of(2026, 12, 30))
        show()
        fun left(id: Int, count: Int) = compose.onAllNodes(hasText(app.resources.getQuantityString(id, count, "$count"))).fetchSemanticsNodes().size
        assertEquals(0, left(R.plurals.hide_left_today, 18))
        change { list = list.copy(spent = 16) }
        assertEquals(1, left(R.plurals.hide_left_today, 4))
        change { config = config.copy(max = 3) }
        assertEquals("the list's end is the harder one", 1, left(R.plurals.hide_left_all, 1))
        change { config = config.copy(max = 2) }
        count("${str(R.string.hide_full_title)}. ${str(R.string.hide_full_body)}", 1)
        // The server counts, not the phone: it may still be tried.
        page(R.string.hide_contacts).performScrollTo().assertIsEnabled()
    }

    @Test
    fun whileNothingNewIsTakenBothWaysWaitAndSayUntilWhen() {
        list = HiddenList(people = two, pause = HidePause(now.plus(Duration.ofDays(2)), HideRefusal.Day))
        show()
        compose.onAllNodes(hasClickAction() and hasText(str(R.string.hide_contacts)) and isEnabled()).assertCountEquals(0)
        compose.onAllNodes(hasClickAction() and hasText(str(R.string.hide_write)) and isEnabled()).assertCountEquals(0)
        count("${str(R.string.hide_day_title)}. ${str(R.string.hide_day_body)}", 1)
        change { list = list.copy(pause = HidePause(now.minusSeconds(1), HideRefusal.Day)) }
        page(R.string.hide_contacts).assertIsEnabled()
    }

    @Test
    fun aListThatCouldNotBeReadSaysSoOverWhatThePhoneRemembers() {
        list = HiddenList(people = two, unread = HideRefusal.Offline)
        show()
        count(str(R.string.error_offline), 1)
        count("Negar", 1)
        compose.onNode(hasText(str(R.string.action_try_again)) and hasClickAction()).performScrollTo().performClick()
        assertEquals(listOf("read"), calls)
        change { list = HiddenList(unread = HideRefusal.Failed) }
        count(str(R.string.hide_unread), 1)
        count(str(R.string.hide_empty_title), 0)
    }

    @Test
    fun allOfThemComeOffTogetherOnlyWhereThereAreSome() {
        show()
        compose.onAllNodes(hasContentDescription(str(R.string.action_more))).assertCountEquals(0)
        change { list = HiddenList(people = two) }
        compose.onNode(hasContentDescription(str(R.string.action_more))).performClick()
        compose.onNode(hasText(str(R.string.hide_remove_all)) and hasClickAction()).performClick()
        asked(R.string.hide_ask_all_body)
        asked(R.string.hide_ask_all_yes).performClick()
        assertEquals(listOf("unhide all"), calls)
    }

    @Test
    fun aLongListIsThereDownToTheLastOneAsItIsRead() {
        list = HiddenList(people = List(75) { person("$it", "Somebody $it", null, 9) })
        show()
        count("75", 1)
        // The page opens with the first of them, and not with what nobody sees yet.
        count("Somebody 0", 1)
        count("Somebody 74", 0)
        for (read in listOf(29, 59, 74)) compose.onNode(hasText("Somebody $read")).performScrollTo()
        // What stands under the list is still under it.
        page(R.string.hide_know).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun theSheetSaysWhatIsWrongAtTheNumberAndWaitsForAWholeOne() {
        form = HideForm(iran, open = true, number = "0912345")
        show()
        val send = hasText(str(R.string.hide_sheet_action)) and hasClickAction() and dialog
        compose.onNode(send).assertIsNotEnabled()
        change { form = form.copy(number = "02188000000") }
        compose.onAllNodes(hasText("That isn’t a mobile number", substring = true) and dialog).assertCountEquals(1)
        compose.onNode(send).assertIsNotEnabled()
        change { form = form.copy(number = "09123456767") }
        compose.onNode(send).performClick()
        assertEquals(listOf("send"), calls)
        fun marked() = SemanticsProperties.Error in compose.onNode(hasTestTag(HIDE_NUMBER_TAG), useUnmergedTree = true).fetchSemanticsNode().config
        change { form = form.copy(refusal = HideRefusal.Own) }
        asked(R.string.hide_error_own)
        assertTrue("the number itself is marked", marked())
        compose.onNode(send).assertIsNotEnabled()
        change {
            form = form.copy(refusal = HideRefusal.Day)
            list = list.copy(pause = HidePause(now.plus(Duration.ofDays(2)), HideRefusal.Day))
        }
        compose.onAllNodes(hasText("${str(R.string.hide_day_title)}. ${str(R.string.hide_day_body)}") and dialog).assertCountEquals(1)
        assertFalse("a full day is no mistake of the number's", marked())
        compose.onNode(send).assertIsNotEnabled()
        // It closes by itself once there is nothing more to do here.
        change { form = form.copy(done = true) }
        assertEquals("closed", calls.last())
    }

    @Test
    fun aSheetWhoseButtonWaitsSaysUntilWhenForEveryNumberWrittenInIt() {
        val full = "${str(R.string.hide_day_title)}. ${str(R.string.hide_day_body)}"
        list = HiddenList(people = two, pause = HidePause(now.plus(Duration.ofDays(2)), HideRefusal.Day))
        // The next number after the one that was refused: the refusal went with it, the full day did not.
        form = HideForm(iran, open = true, number = "09123456768")
        show()
        compose.onNode(hasText(str(R.string.hide_sheet_action)) and hasClickAction() and dialog).assertIsNotEnabled()
        compose.onAllNodes(hasText(full) and dialog).assertCountEquals(1)
        // What is wrong with the number itself is said beside it, not in its place.
        change { form = form.copy(number = "02188000000") }
        compose.onAllNodes(hasText("That isn’t a mobile number", substring = true) and dialog).assertCountEquals(1)
        compose.onAllNodes(hasText(full) and dialog).assertCountEquals(1)
    }

    @Test
    fun theWindowIsThePersonsAloneWhileThePageIsOpen() {
        fun secure() = compose.activity.window.attributes.flags and FLAG_SECURE != 0
        show()
        assertTrue(secure())
        change { there = false }
        assertFalse(secure())
        compose.runOnUiThread { compose.activity.window.addFlags(FLAG_SECURE) }
        change { there = true }
        change { there = false }
        assertTrue("another page's own wish is left alone", secure())
    }

    @Test
    fun nothingOfANumberOrANameIsInTheSavedState() {
        list = HiddenList(people = two, coming = listOf(HiddenPerson("new.1", null, now, "Sara", "31")), words = listOf(HideWord.Refused(1, HideRefusal.Offline, "Babak", "+989120000055")))
        form = HideForm(iran, open = true, number = "09123456767", name = "Uncle")
        show()
        compose.onNode(hasTestTag(HIDE_NUMBER_TAG), useUnmergedTree = true).fetchSemanticsNode()
        val kept = saved.performSave().toString()
        assertTrue("something is saved: the check looks in the right place", kept.length > 2)
        for (secret in listOf("0912", "912345", "6767", "Negar", "Sara", "Babak", "Uncle")) assertFalse(secret, secret in kept)
        change { form = HideForm(iran) }
        change { list = HiddenList(people = two) }
        compose.onNode(hasText("Negar") and hasClickAction()).performScrollTo().performClick()
        compose.onNode(hasText(str(R.string.hide_name_change)) and hasClickAction()).performClick()
        compose.waitForIdle()
        assertFalse("nor of a name being changed", "Negar" in saved.performSave().toString())
    }
}
