package app.core.feature.hide

import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.FakeClock
import app.core.feature.auth.PhoneNumbers
import app.core.feature.hide.HideApi.Companion.ME
import app.core.feature.hide.HideApi.Companion.offline
import app.core.feature.hide.HideApi.Companion.refusal
import app.core.model.ProblemCodes
import app.core.storage.MemorySecretStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The sheet a number is written in, and what comes back from the contacts:
 * what is taken as it is, what is put before the person to be put right, and
 * what each answer leaves standing in the field.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(AndroidJUnit4::class)
class HideModelTest {

    private val dispatcher = UnconfinedTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val clock = FakeClock()
    private val api = HideApi(clock)
    private val iran = PhoneNumbers.country("IR")!!
    private val turkey = PhoneNumbers.country("TR")!!
    private var contact: PickedNumber? = null

    private val people by lazy { HiddenPeople(api, HiddenNotes(MemorySecretStore()), clock, CoroutineScope(dispatcher), account = { ME }).also { it.open() } }
    private val model by lazy { HideModel(people, iran, oneCountry = true) { contact } }

    private val form get() = model.form.value
    private val list get() = model.list.value

    private fun run(test: suspend TestScope.() -> Unit) = runTest(dispatcher) { test() }

    private fun write(number: String, name: String = "") {
        model.write()
        model.numberChanged(number)
        model.nameChanged(name)
    }

    @Test
    fun whatIsWrittenAtHomeGoesOutWithItsCode() = run {
        write("۰۹۱۲ ۳۴۵ ۶۷۶۷", "نگار")
        assertEquals("09123456767", form.number)
        model.send()
        assertNotNull("on its way", form.sent)
        model.send()
        advanceUntilIdle()
        assertEquals("a second press sends nothing", listOf("list", "hide +989123456767"), api.log)
        assertTrue("the sheet goes, and the page has the good word", form.done)
        assertTrue(list.words.single() is HideWord.Done)
        model.closed()
        assertEquals("nothing of it stays in the field", HideForm(iran), form)
    }

    @Test
    fun whatIsNoNumberIsRefusedAtTheFieldAndNothingIsAsked() = run {
        for (number in listOf("0912", "02188000000", "+905321234567", "")) {
            write(number)
            model.send()
            advanceUntilIdle()
            assertEquals(number, HideRefusal.Number, form.refusal)
            assertTrue("it stays, to be put right", form.open)
        }
        assertEquals(0, api.count("hide"))
        model.numberChanged("0912 345")
        assertNull("the word goes with the next key", form.refusal)
    }

    @Test
    fun whatIsWrongWithTheNumberStandsAtTheNumber() = run {
        for ((answer, why) in listOf(
            refusal(400, ProblemCodes.PHONE_INVALID) to HideRefusal.Number,
            refusal(422, ProblemCodes.PHONE_OWN) to HideRefusal.Own,
            offline() to HideRefusal.Offline,
            refusal(429, ProblemCodes.QUOTA_EXCEEDED) to HideRefusal.Day,
        )) {
            write("09123456767", "نگار")
            api.refuse("hide", answer)
            model.send()
            advanceUntilIdle()
            assertEquals(why, form.refusal)
            assertEquals("09123456767", form.number)
            assertEquals("نگار", form.name)
            assertNull(form.sent)
            assertFalse(form.done)
            assertEquals("said once, and here", emptyList<HideWord>(), list.words)
        }
    }

    @Test
    fun aNumberThatIsWrongIsNotSentASecondTimeAsItStands() = run {
        write("09123456767")
        api.refuse("hide", refusal(422, ProblemCodes.PHONE_OWN))
        model.send()
        advanceUntilIdle()
        model.send()
        advanceUntilIdle()
        assertEquals(1, api.count("hide"))
        assertEquals(HideRefusal.Own, form.refusal)
        model.numberChanged("09123456768")
        model.send()
        advanceUntilIdle()
        assertEquals("hide +989123456768", api.log.last())
        assertTrue(form.done)
    }

    @Test
    fun whileNothingNewIsTakenTheKeyboardSendsNothingEither() = run {
        write("09123456767")
        api.refuse("hide", refusal(429, ProblemCodes.QUOTA_EXCEEDED))
        model.send()
        advanceUntilIdle()
        // The button is off; «Done» on the keyboard is not.
        model.numberChanged("09123456768")
        model.send()
        advanceUntilIdle()
        assertEquals(1, api.count("hide"))
        assertEquals(HideRefusal.Day, form.refusal)
        assertNull("it is not on its way", form.sent)
        assertEquals("said here, and nowhere else", emptyList<HideWord>(), list.words)
    }

    @Test
    fun aFullListTakesTheSheetAwayAndKeepsTheNumberForTheRoomThatIsMade() = run {
        write("09123456767", "نگار")
        api.refuse("hide", refusal(422, ProblemCodes.LIMIT_REACHED, "limit" to 300))
        model.send()
        advanceUntilIdle()
        assertTrue(form.done)
        assertEquals("the page says it, over the list it is about", HideRefusal.Full, (list.words.single() as HideWord.Refused).why)
        model.closed()
        assertEquals("09123456767", form.number)
        assertFalse(form.open)
        assertNull(form.refusal)
        model.write()
        model.send()
        advanceUntilIdle()
        assertTrue(form.done)
        assertTrue(list.words.last() is HideWord.Done)
    }

    @Test
    fun aSheetClosedMeanwhileLeavesTheAnswerToThePage() = run {
        write("09123456767", "نگار")
        api.slowAdd = CompletableDeferred()
        api.refuse("hide", refusal(422, ProblemCodes.PHONE_OWN))
        model.send()
        model.closed()
        api.slowAdd!!.complete(Unit)
        advanceUntilIdle()
        assertEquals(HideForm(iran), form)
        assertEquals(HideRefusal.Own, (list.words.single() as HideWord.Refused).why)
    }

    @Test
    fun aContactIsTakenAsItIsWritten() = run {
        contact = PickedNumber("+98 912 345 6767", "نگار")
        model.picked(Uri.EMPTY)
        advanceUntilIdle()
        assertEquals("hide +989123456767", api.log.last())
        assertEquals("نگار", list.rows.single().name)
        assertFalse("nothing opens for one that is right", form.open)
    }

    @Test
    fun aContactsPhoneAtHomeIsPutBeforeThePerson() = run {
        for (called in listOf("عمو", "عمو 021 8800 0000")) {
            contact = PickedNumber("021 8800 0000", called)
            model.picked(Uri.EMPTY)
            advanceUntilIdle()
            assertEquals(0, api.count("hide"))
            assertTrue(form.open)
            assertEquals("02188000000", form.number)
            assertEquals("the number has a field of its own", "عمو", form.name)
            assertEquals(HideRefusal.Number, form.refusal)
        }
    }

    @Test
    fun aContactThatCannotBeReadAndAPhoneWithoutContactsLeadToTheField() = run {
        contact = null
        model.picked(Uri.EMPTY)
        advanceUntilIdle()
        assertTrue(form.open && form.instead)
        assertNull("nothing was wrong with a number", form.refusal)
        model.closed()
        model.missing()
        assertTrue(form.open && form.instead)
        model.numberChanged("0")
        assertFalse(form.instead)
    }

    @Test
    fun inAnAppForSeveralCountriesACodeChoosesItsCountry() = run {
        val several = HideModel(people, turkey, oneCountry = false) { null }
        several.write()
        several.numberChanged("+98 912 345 6767")
        assertEquals(iran, several.form.value.country)
        several.countryChanged(turkey)
        assertEquals("a chosen country takes the code's place", "9123456767", several.form.value.number)
        several.countryChanged(iran)
        several.send()
        several.countryChanged(turkey)
        assertEquals("what is on its way stands as it was sent", iran, several.form.value.country)
        advanceUntilIdle()
        assertEquals("hide +989123456767", api.log.last())
    }

    @Test
    fun whatWentWellWhileNobodyLookedIsNotSaidLater() = run {
        api.refuse("hide", offline())
        people.hide("+989351112233", "رئیس")
        people.hide("+989123456767", "نگار")
        advanceUntilIdle()
        assertEquals(2, people.list.value.words.size)
        assertEquals("what did not is still to be told", listOf("رئیس"), list.words.map { (it as HideWord.Refused).name })
    }

    @Test
    fun theFormDoesNotSayItself() = run {
        write("09123456767", "نگار")
        assertFalse("912" in form.toString())
        assertFalse("نگار" in form.toString())
        assertFalse("912" in PickedNumber("0912", "نگار").toString())
    }
}
