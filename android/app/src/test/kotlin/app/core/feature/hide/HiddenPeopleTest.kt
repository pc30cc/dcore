package app.core.feature.hide

import app.core.common.FakeClock
import app.core.feature.hide.HideApi.Companion.ME
import app.core.feature.hide.HideApi.Companion.offline
import app.core.feature.hide.HideApi.Companion.refusal
import app.core.model.Id
import app.core.model.ProblemCodes
import app.core.storage.MemorySecretStore
import app.core.storage.SecretStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.time.Duration
import java.time.Instant

/**
 * The list as the whole app knows it: what somebody asked for is seen
 * through and answered with one word, the names stay on this phone, and
 * nothing is left of them after the sign-out.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class HiddenPeopleTest {

    private val clock = FakeClock()
    private val api = HideApi(clock)
    private val store = MemorySecretStore()
    private var account: Id? = ME
    private var switchedOff = 0

    /** The app after a start: only what it wrote down is still there. */
    private fun TestScope.started(store: SecretStore = this@HiddenPeopleTest.store) =
        HiddenPeople(api, HiddenNotes(store), clock, CoroutineScope(UnconfinedTestDispatcher(testScheduler)), account = { account }, onSwitchedOff = { switchedOff++ })

    private val HiddenPeople.now: HiddenList get() = list.value
    private val HiddenPeople.names: List<String?> get() = now.rows.map { it.name }

    // MARK: - Adding

    @Test
    fun aNumberStandsInTheListAtOnceAndStaysThereWhenTheServerAnswers() = runTest {
        val people = started().also { it.open() }
        val about = people.hide(NEGAR, "  نگار ")
        val coming = people.now.coming.single()
        assertEquals("نگار", coming.name)
        assertEquals("67", coming.tail)
        assertNull("not the server's yet", coming.id)
        advanceUntilIdle()
        val there = people.now.people!!.single()
        assertEquals("the same row, not another one", coming.key, there.key)
        assertEquals(api.ids.single(), there.id)
        assertEquals(emptyList<HiddenPerson>(), people.now.coming)
        assertEquals(listOf(HideWord.Done(about)), people.now.words)
        assertEquals(listOf("list", "hide $NEGAR"), api.log)
    }

    @Test
    fun everyNumberTakesTheSameMomentAtLeastHoweverQuickTheAnswer() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, null)
        advanceTimeBy(HiddenPeople.LEAST_MS - 1)
        runCurrent()
        assertEquals(1, people.now.coming.size)
        assertEquals(emptyList<HideWord>(), people.now.words)
        advanceTimeBy(2)
        runCurrent()
        assertEquals(1, people.now.words.size)
    }

    @Test
    fun aQuickRefusalWaitsTheSameMoment() = runTest {
        val people = started().also { it.open() }
        api.refuse("hide", refusal(422, ProblemCodes.PHONE_OWN))
        people.hide(NEGAR, null)
        advanceTimeBy(HiddenPeople.LEAST_MS - 1)
        runCurrent()
        assertEquals("a row that has just come does not go at once", 1, people.now.coming.size)
        advanceTimeBy(2)
        runCurrent()
        assertEquals(emptyList<HiddenPerson>(), people.now.coming)
        assertEquals(1, people.now.words.size)
    }

    @Test
    fun theNextOneIsPickedWhileTheLastIsOnItsWay() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, "نگار")
        people.hide(BOSS, "رئیس")
        people.hide(COUSIN, "پسرعمو")
        assertEquals("the last one first", listOf("پسرعمو", "رئیس", "نگار"), people.names)
        advanceUntilIdle()
        assertEquals("one after the other, as they were asked for", listOf("hide $NEGAR", "hide $BOSS", "hide $COUSIN"), api.log.drop(1))
        assertEquals(listOf("پسرعمو", "رئیس", "نگار"), people.names)
        assertEquals(3, people.now.words.count { it is HideWord.Done })
        assertEquals(3, people.now.spent)
    }

    @Test
    fun theSameNumberAgainIsSaidToBeThereAndTakesTheNewName() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, "نگار")
        advanceUntilIdle()
        people.told(people.now.words.single())
        val about = people.hide(NEGAR, "نگار خونه")
        advanceUntilIdle()
        assertEquals(listOf(HideWord.There(about)), people.now.words)
        assertEquals(listOf("نگار خونه"), people.names)
        assertEquals("a second time uses up nothing", 1, people.now.spent)
        people.hide(NEGAR, null)
        advanceUntilIdle()
        assertEquals("and without a name it keeps the one it has", listOf("نگار خونه"), people.names)
    }

    @Test
    fun aContactCalledByItsNumberHasNoName() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, "0912 345 6767")
        advanceUntilIdle()
        assertNull(people.now.rows.single().name)
        assertFalse("no number in what this phone keeps", store.storedSecrets.values.any { "345" in it || "۳۴۵" in it })
    }

    @Test
    fun aNumberWrittenIntoANameIsNotKeptWithIt() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, "نگار 0912 345 6767")
        advanceUntilIdle()
        assertEquals(listOf("نگار"), people.names)
        people.call(people.now.people!!.single().id!!, "نگار خونه (۰۹۱۲۳۴۵۶۷۶۷)")
        advanceUntilIdle()
        assertEquals("nor when the person writes it there", listOf("نگار خونه"), people.names)
        assertFalse(store.storedSecrets.values.any { "345" in it || "۳۴۵" in it })
        api.refuse("hide", offline())
        people.hide(BOSS, "رئیس 09351112233")
        advanceUntilIdle()
        assertEquals("nor said over the page", "رئیس", people.now.words.filterIsInstance<HideWord.Refused>().single().name)
    }

    @Test
    fun aGoodWordIsOverOnceSomethingElseWasAskedFor() = runTest {
        val people = started().also { it.open() }
        val negar = people.hide(NEGAR, "نگار")
        advanceUntilIdle()
        assertEquals(negar, people.now.last)
        val gone = people.unhide(api.ids.single())
        assertEquals("whoever it was about may be gone again", gone, people.now.last)
        api.refuse("hide", offline())
        val boss = people.hide(BOSS, "رئیس")
        assertEquals(boss, people.now.last)
        advanceUntilIdle()
        assertTrue(people.now.words.filterIsInstance<HideWord.Done>().none { it.about == people.now.last })
    }

    // MARK: - What this phone keeps

    @Test
    fun afterAStartTheNamesAreThereBeforeTheServerSaysAnything() = runTest {
        started().also { it.open() }.hide(NEGAR, "نگار")
        advanceUntilIdle()
        val people = started()
        api.slowList = CompletableDeferred()
        people.open()
        runCurrent()
        assertEquals(listOf("نگار"), people.names)
        assertEquals("67", people.now.rows.single().tail)
        assertEquals("the day's count goes on", 1, people.now.spent)
    }

    @Test
    fun withoutAConnectionTheListIsWhatThisPhoneRemembers() = runTest {
        started().also { it.open() }.hide(NEGAR, "نگار")
        advanceUntilIdle()
        api.refuse("list", offline())
        val people = started().also { it.open() }
        advanceUntilIdle()
        assertEquals(listOf("نگار"), people.names)
        assertEquals(HideRefusal.Offline, people.now.unread)
        people.read()
        advanceUntilIdle()
        assertNull("asked again, it is read", people.now.unread)
    }

    @Test
    fun oneFromAnotherPhoneIsANumberAndOneTakenOffThereLeavesWithItsName() = runTest {
        started().also { it.open() }.hide(NEGAR, "نگار")
        advanceUntilIdle()
        clock.advance(HOUR)
        api.has(BOSS)
        api.lost(NEGAR)
        val people = started().also { it.open() }
        advanceUntilIdle()
        assertEquals(listOf<String?>(null), people.names)
        assertNull(people.now.rows.single().tail)
        assertFalse("nothing is kept of somebody who is no longer hidden from", store.storedSecrets.values.any { "نگار" in it })
    }

    @Test
    fun onlyTheEndOfANumberIsKeptAndItIsKeptAsASecret() = runTest {
        started().also { it.open() }.hide(NEGAR, "نگار")
        advanceUntilIdle()
        val kept = store.storedSecrets.values.single()
        assertTrue("نگار" in kept)
        assertFalse(NEGAR.drop(3) in kept)
        assertFalse(NEGAR.takeLast(4) in kept)
        assertTrue("67" in kept)
    }

    @Test
    fun aNewNameIsThisPhonesAlone() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, null)
        advanceUntilIdle()
        val asked = api.log.size
        people.call(api.ids.single(), "نگار")
        advanceUntilIdle()
        assertEquals("nothing went out", asked, api.log.size)
        assertEquals(listOf("نگار"), started().also { it.open() }.names)
        people.call(api.ids.single(), "   ")
        advanceUntilIdle()
        assertEquals(listOf<String?>(null), people.names)
    }

    @Test
    fun theSignOutTakesAllOfItAndWhatIsOnItsWayWritesNothing() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, "نگار")
        advanceUntilIdle()
        api.slowAdd = CompletableDeferred()
        people.hide(BOSS, "رئیس")
        people.hide(COUSIN, "پسرعمو")
        runCurrent()
        people.clear()
        api.slowAdd!!.complete(Unit)
        advanceUntilIdle()
        assertEquals(HiddenList(), people.now)
        assertEquals(emptyMap<String, String>(), store.storedSecrets)
        assertEquals("the one behind it is not even asked for", 0, api.log.count { COUSIN in it })
    }

    @Test
    fun anotherAccountFindsNothingOfTheLast() = runTest {
        started().also { it.open() }.hide(NEGAR, "نگار")
        advanceUntilIdle()
        account = "me00000000001"
        api.lost(NEGAR)
        val people = started().also { it.open() }
        advanceUntilIdle()
        assertEquals(emptyList<HiddenPerson>(), people.now.people)
        assertFalse(store.storedSecrets.values.any { "نگار" in it })
    }

    @Test
    fun aPageThatOpensOnlyTheSecondTimeLosesNoName() = runTest {
        started().also { it.open() }.hide(NEGAR, "نگار")
        advanceUntilIdle()
        var closed = 1
        val people = started(object : SecretStore by store {
            override suspend fun readSecret(name: String): String? = if (closed-- > 0) null else store.readSecret(name)
        })
        people.open()
        advanceUntilIdle()
        assertEquals(listOf("نگار"), people.names)
        assertTrue("and it is not written over without them", "نگار" in store.storedSecrets.values.single())
    }

    @Test
    fun onAPhoneThatWritesNothingMoreTheListStillWorks() = runTest {
        started().also { it.open() }.hide(NEGAR, "نگار")
        advanceUntilIdle()
        api.lost(NEGAR)
        account = "me00000000001"
        val people = started(object : SecretStore by store {
            override suspend fun writeSecret(name: String, value: String?) = throw IOException("no space left")
        })
        people.open()
        people.hide(BOSS, "رئیس")
        advanceUntilIdle()
        assertEquals("the last account's page stays shut, and holds nothing up", listOf("رئیس"), people.names)
        assertTrue(people.now.words.single() is HideWord.Done)
    }

    @Test
    fun nothingOfItSaysItself() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, "نگار")
        api.refuse("hide", refusal(422, ProblemCodes.PHONE_OWN))
        people.hide(BOSS, "رئیس")
        advanceUntilIdle()
        val said = people.now.toString()
        assertTrue(people.now.words.any { it is HideWord.Refused })
        for (secret in listOf("نگار", "رئیس", NEGAR.drop(3), BOSS.drop(3))) assertFalse(secret, secret in said)
    }

    // MARK: - Refusals

    @Test
    fun everyRefusalOfTheContractHasItsWord() = runTest {
        val table = listOf(
            refusal(400, ProblemCodes.PHONE_INVALID) to HideRefusal.Number,
            refusal(400, ProblemCodes.VALIDATION_FAILED) to HideRefusal.Number,
            refusal(422, ProblemCodes.PHONE_OWN) to HideRefusal.Own,
            refusal(422, ProblemCodes.LIMIT_REACHED, "limit" to 300) to HideRefusal.Full,
            refusal(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "hidden_contacts", "canBuy" to false) to HideRefusal.Day,
            refusal(429, ProblemCodes.RATE_LIMITED, "retryAfterSeconds" to 60) to HideRefusal.Often,
            refusal(403, ProblemCodes.HIDDEN_CONTACTS_OFF) to HideRefusal.Off,
            refusal(409, "something_new") to HideRefusal.Failed,
            offline() to HideRefusal.Offline,
        )
        for ((answer, why) in table) {
            val people = started().also { it.open() }
            api.refuse("hide", answer)
            val about = people.hide(BOSS, "رئیس")
            advanceUntilIdle()
            val word = people.now.words.single() as HideWord.Refused
            assertEquals("$why", why, word.why)
            assertEquals(about, word.about)
            assertEquals("رئیس", word.name)
            assertEquals("not on the list", emptyList<HiddenPerson>(), people.now.rows)
        }
        assertEquals("told to read the configuration again, once", 1, switchedOff)
    }

    @Test
    fun aFullDayPausesUntilTheServersDayTurns() = runTest {
        val until = Instant.parse("2025-11-07T00:30:00Z")
        for ((answer, end) in listOf(
            refusal(429, ProblemCodes.QUOTA_EXCEEDED, "resetsAt" to until.toString()) to until,
            // The end of its day where the answer names none.
            refusal(429, ProblemCodes.QUOTA_EXCEEDED) to Instant.parse("2025-11-07T00:00:00Z"),
        )) {
            val people = started().also { it.open() }
            api.refuse("hide", answer)
            people.hide(NEGAR, null)
            advanceUntilIdle()
            assertEquals(HidePause(end, HideRefusal.Day), people.now.pause)
        }
    }

    @Test
    fun askedTooOftenItPausesForAsLongAsTheServerSays() = runTest {
        val people = started().also { it.open() }
        api.refuse("hide", refusal(429, ProblemCodes.RATE_LIMITED, "retryAfterSeconds" to 90))
        people.hide(NEGAR, null)
        advanceUntilIdle()
        assertEquals(HidePause(clock.now().plusSeconds(90), HideRefusal.Often), people.now.pause)
    }

    @Test
    fun whileNothingNewIsTakenNothingIsAskedFor() = runTest {
        val people = started().also { it.open() }
        api.refuse("hide", offline(), refusal(429, ProblemCodes.RATE_LIMITED, "retryAfterSeconds" to 90))
        people.hide(NEGAR, "نگار")
        people.hide(BOSS, "رئیس")
        advanceUntilIdle()
        val (negar, boss) = people.now.words.map { it as HideWord.Refused }
        people.told(boss)
        // Once more from a word that is older than the pause, and a contact that was being chosen when it began.
        val again = people.again(negar)
        val cousin = people.hide(COUSIN, "پسرعمو")
        advanceUntilIdle()
        assertEquals("the server said when to come back", 2, api.count("hide"))
        assertEquals(listOf(again to "نگار", cousin to "پسرعمو"), people.now.words.map { it.about to (it as HideWord.Refused).name })
        assertTrue(people.now.words.all { (it as HideWord.Refused).why == HideRefusal.Often })
        assertEquals("neither is on its way", emptyList<HiddenPerson>(), people.now.rows)

        clock.advance(90_000)
        people.hide(COUSIN, "پسرعمو")
        advanceUntilIdle()
        assertEquals("and then it is asked again", listOf("پسرعمو"), people.names)
    }

    @Test
    fun whatHoldsForEveryNumberIsToldOnce() = runTest {
        val people = started().also { it.open() }
        val full = refusal(429, ProblemCodes.QUOTA_EXCEEDED)
        api.refuse("hide", full, full, refusal(422, ProblemCodes.PHONE_OWN))
        people.hide(NEGAR, "نگار")
        people.hide(BOSS, "رئیس")
        people.hide(COUSIN, "من")
        advanceUntilIdle()
        assertEquals(3, people.now.words.size)
        people.told(people.now.words.first())
        assertEquals("the day is full for both; the own number is another matter", listOf(HideRefusal.Own), people.now.words.map { (it as HideWord.Refused).why })
    }

    @Test
    fun whatWasLostWhileItWasSwitchedOffIsToldOfEachAndCanBeAskedForAgainOnceItIsOn() = runTest {
        api.has(COUSIN)
        val people = started().also { it.open() }
        advanceUntilIdle()
        val off = refusal(403, ProblemCodes.HIDDEN_CONTACTS_OFF)
        api.refuse("hide", off, off)
        api.refuse("show", off)
        people.hide(NEGAR, "نگار")
        people.hide(BOSS, "رئیس")
        people.unhide(api.ids.single())
        advanceUntilIdle()
        assertEquals(HideRefusal.Off, people.now.unread)
        people.told(people.now.words.first())
        assertEquals("the boss is not on the list either", "رئیس", (people.now.words.first() as HideWord.Refused).name)

        // On again: the next way in asks at once, though the list was read a moment ago.
        people.open()
        advanceUntilIdle()
        assertNull(people.now.unread)
        val (boss, cousin) = people.now.words
        assertEquals("once more is worth it now", HideRefusal.Failed, (boss as HideWord.Refused).why)
        assertEquals(HideRefusal.Failed, (cousin as HideWord.Stayed).why)
        people.again(boss)
        advanceUntilIdle()
        assertEquals(listOf("رئیس", null), people.names)
    }

    @Test
    fun oneThatIsThereIsFoundEvenOnAFullDay() = runTest {
        api.has(BOSS)
        val people = started().also { it.open() }
        advanceUntilIdle()
        api.refuse("hide", refusal(429, ProblemCodes.QUOTA_EXCEEDED))
        people.hide(NEGAR, "نگار")
        people.hide(BOSS, "رئیس")
        advanceUntilIdle()
        assertEquals("each number is asked for itself", listOf("رئیس"), people.names)
        assertTrue(people.now.words.any { it is HideWord.There })
    }

    @Test
    fun aServerThatCannotFinishIsAskedTwiceMoreAndThenItIsSaid() = runTest {
        val people = started().also { it.open() }
        val busy = refusal(503, ProblemCodes.SERVICE_UNAVAILABLE, "retryAfterSeconds" to 2)
        api.refuse("hide", busy, busy)
        people.hide(NEGAR, "نگار")
        advanceTimeBy(4_001)
        runCurrent()
        assertEquals("still under way, and nothing said", 1, people.now.coming.size)
        assertEquals(emptyList<HideWord>(), people.now.words)
        advanceUntilIdle()
        assertTrue(people.now.words.single() is HideWord.Done)
        assertEquals(3, api.count("hide"))

        api.refuse("hide", busy, busy, busy)
        people.hide(BOSS, "رئیس")
        advanceUntilIdle()
        assertEquals(HideRefusal.Failed, (people.now.words.last() as HideWord.Refused).why)
        assertEquals("then the list is read: it is the one that knows", "list", api.log.last())
    }

    @Test
    fun aServerThatBrokeIsAskedOnceMore() = runTest {
        val people = started().also { it.open() }
        api.refuse("hide", refusal(500, ProblemCodes.INTERNAL), refusal(500, ProblemCodes.INTERNAL))
        people.hide(NEGAR, "نگار")
        advanceUntilIdle()
        assertEquals(2, api.count("hide"))
        assertEquals(HideRefusal.Failed, (people.now.words.single() as HideWord.Refused).why)
        assertEquals("list", api.log.last())
    }

    @Test
    fun aNumberWhoseAnswerWasLostIsOnTheListAndTakesItsNameTheSecondTime() = runTest {
        val people = started().also { it.open() }
        // It arrived; the answer did not.
        api.has(NEGAR)
        api.refuse("hide", offline())
        people.hide(NEGAR, "نگار")
        advanceUntilIdle()
        val word = people.now.words.single() as HideWord.Refused
        assertEquals("the row is there, and nobody knows yet whose it is", listOf<String?>(null), people.names)
        people.again(word)
        advanceUntilIdle()
        assertEquals(listOf("نگار"), people.names)
        assertTrue(people.now.words.single() is HideWord.There)
    }

    @Test
    fun aNumberThatWasNotTakenWaitsUntilSomebodyIsThereToHearIt() = runTest {
        val people = started().also { it.open() }
        api.refuse("hide", offline())
        people.hide(NEGAR, "نگار")
        advanceUntilIdle()
        clock.advance(HOUR)
        people.open()
        advanceUntilIdle()
        assertEquals("نگار", (people.now.words.single() as HideWord.Refused).name)
    }

    // MARK: - Taking off

    @Test
    fun aRowLeavesOnceTheServerAnswered() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, "نگار")
        people.hide(BOSS, "رئیس")
        advanceUntilIdle()
        val id = people.now.people!!.first { it.name == "نگار" }.id!!
        people.unhide(id)
        advanceUntilIdle()
        assertEquals(listOf("رئیس"), people.names)
        assertFalse(store.storedSecrets.values.any { "نگار" in it })
        assertEquals("a place in the list, not one of the day's", 2, people.now.spent)
    }

    @Test
    fun aRowThatCouldNotBeTakenOffStays() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, "نگار")
        advanceUntilIdle()
        people.told(people.now.words.single())
        for ((answer, why) in listOf(offline() to HideRefusal.Offline, refusal(429, ProblemCodes.RATE_LIMITED, "retryAfterSeconds" to 60) to HideRefusal.Often, refusal(400, ProblemCodes.VALIDATION_FAILED) to HideRefusal.Number)) {
            api.refuse("show", answer)
            people.unhide(api.ids.single())
            advanceUntilIdle()
            val word = people.now.words.single() as HideWord.Stayed
            assertEquals(why, word.why)
            assertEquals("whom it can be asked for once more", api.ids.single(), word.id)
            assertFalse(people.now.rows.single().leaving)
            people.told(word)
        }
        assertEquals("asking too often is no reason to ask more", 3, api.count("list"))
    }

    @Test
    fun allOfThemLeaveTogether() = runTest {
        api.has(COUSIN)
        val people = started().also { it.open() }
        people.hide(NEGAR, "نگار")
        advanceUntilIdle()
        people.told(people.now.words.single())
        api.refuse("clear", offline())
        people.unhideAll()
        advanceUntilIdle()
        val stayed = people.now.words.single() as HideWord.Stayed
        assertNull("all of them", stayed.id)
        assertEquals(2, people.now.rows.size)
        people.told(stayed)

        people.unhideAll()
        assertTrue(people.now.rows.all { it.leaving })
        advanceUntilIdle()
        assertEquals(emptyList<HiddenPerson>(), people.now.people)
        assertEquals(2, api.count("clear"))
        assertFalse(store.storedSecrets.values.any { "نگار" in it })
    }

    @Test
    fun aRowThatWasTakenOffIsNotSaidToBeStillThere() = runTest {
        val people = started().also { it.open() }
        people.hide(NEGAR, "نگار")
        people.hide(BOSS, "رئیس")
        advanceUntilIdle()
        people.now.words.forEach(people::told)
        val id = people.now.people!!.first { it.name == "نگار" }.id!!
        // It arrived; the answer did not.
        api.lost(NEGAR)
        api.refuse("show", offline())
        people.unhide(id)
        advanceUntilIdle()
        assertEquals(listOf("رئیس"), people.names)
        assertEquals("nobody is to believe they are still hidden from her", emptyList<HideWord>(), people.now.words)

        api.refuse("clear", offline())
        people.unhideAll()
        advanceUntilIdle()
        assertNull("one is still there", (people.now.words.single() as HideWord.Stayed).id)
        api.lost(BOSS)
        people.read()
        advanceUntilIdle()
        assertEquals(emptyList<HiddenPerson>(), people.now.people)
        assertEquals(emptyList<HideWord>(), people.now.words)
    }

    // MARK: - Reading

    @Test
    fun aListThatLeftBeforeAChangeIsNotTakenForTheListAfterIt() = runTest {
        val gate = CompletableDeferred<Unit>()
        api.slowList = gate
        val people = started().also { it.open() }
        people.hide(NEGAR, "نگار")
        advanceUntilIdle()
        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals("asked again", 2, api.count("list"))
        assertEquals(listOf("نگار"), people.names)
    }

    @Test
    fun aWayInAsksAtMostOnceAMinute() = runTest {
        val people = started()
        repeat(3) {
            people.open()
            advanceUntilIdle()
        }
        assertEquals(1, api.count("list"))
        clock.advance(HiddenPeople.FRESH_MS)
        people.open()
        advanceUntilIdle()
        assertEquals(2, api.count("list"))
    }

    @Test
    fun switchedOffItIsAskedForNoMoreAndTheConfigurationIsReadAgain() = runTest {
        api.refuse("list", refusal(403, ProblemCodes.HIDDEN_CONTACTS_OFF))
        val people = started().also { it.open() }
        advanceUntilIdle()
        assertEquals(HideRefusal.Off, people.now.unread)
        assertEquals(1, switchedOff)
    }

    @Test
    fun howManyAreLeftTodayCountsThisPhonesAndTheOthers() {
        val now = Instant.parse("2025-11-06T09:14:03Z")
        val today = HiddenPerson("a", "a", now.minus(Duration.ofHours(2)))
        val before = HiddenPerson("b", "b", now.minus(Duration.ofDays(1)))
        assertEquals(20, HiddenList().leftToday(20, now))
        assertEquals("another phone's of today", 19, HiddenList(people = listOf(today, before)).leftToday(20, now))
        val list = HiddenList(people = listOf(today), spent = 4, day = java.time.LocalDate.of(2025, 11, 6))
        assertEquals("three of today's were taken off again: their turns are spent", 16, list.leftToday(20, now))
        assertEquals("a new day, a new round", 20, list.leftToday(20, now.plus(Duration.ofDays(1))))
    }

    private companion object {
        const val NEGAR = "+989123456767"
        const val BOSS = "+989351112233"
        const val COUSIN = "+989901234512"
        const val HOUR = 3_600_000L
    }
}
