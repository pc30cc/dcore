package app.core.feature.social

import androidx.compose.runtime.saveable.SaverScope
import app.core.common.Clock
import app.core.feature.safety.DatePlan
import app.core.testing.unsupportedApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneOffset

/** A plan while it is being written: when it starts from by itself, what another day does to it, and what is kept of it. */
class PlanDraftTest {

    private val day: LocalDate = LocalDate.of(2026, 12, 24)

    @Test
    fun itStartsWhenSomebodyWouldReallyMeet() {
        // Deep in the night: that morning, once people are up.
        assertEquals(day.atTime(10, 0), sensibleStart(day.atTime(2, 40)))
        // In the day: some two hours on, at a whole hour.
        assertEquals(day.atTime(8, 0), sensibleStart(day.atTime(6, 5)))
        assertEquals(day.atTime(11, 0), sensibleStart(day.atTime(9, 10)))
        assertEquals(day.atTime(21, 0), sensibleStart(day.atTime(19, 59)))
        // Too late for today: tomorrow evening.
        assertEquals(day.plusDays(1).atTime(18, 0), sensibleStart(day.atTime(20, 0)))
        assertEquals(day.plusDays(1).atTime(18, 0), sensibleStart(day.atTime(23, 59)))
    }

    @Test
    fun whatItOffersIsAlwaysATimeThatMayBeChosenAndPosted() {
        for (minute in 0 until 24 * 60 step 7) {
            val now = day.atTime(LocalTime.MIN).plusMinutes(minute.toLong())
            val start = sensibleStart(now)
            assertTrue("$now offers $start", start.toLocalTime() in DatePlan.TIMES)
            val model = SocialPlansModel(unsupportedApi(), Clock { now.toInstant(ZoneOffset.UTC).toEpochMilli() })
            assertTrue("$now may not post $start", model.startsInTime(start.toInstant(ZoneOffset.UTC)))
        }
    }

    @Test
    fun aChosenDayStaysUntilItHasGoneBy() {
        val draft = PlanDraft()
        draft.settle(day.atTime(9, 10))
        assertEquals(day to LocalTime.of(11, 0), draft.date to draft.time)

        draft.choose(day.plusDays(2), DatePlan.TIMES)
        draft.settle(day.plusDays(1).atTime(9, 10))
        assertEquals(day.plusDays(2) to LocalTime.of(11, 0), draft.date to draft.time)

        // Left lying about for a week, it offers one that is still ahead.
        draft.settle(day.plusDays(7).atTime(9, 10))
        assertEquals(day.plusDays(7) to LocalTime.of(11, 0), draft.date to draft.time)
    }

    @Test
    fun anotherDayKeepsTheTimeWhereItCanAndElseTakesTheNextOneThere() {
        val draft = PlanDraft(date = day.plusDays(1), time = LocalTime.of(10, 0))
        draft.choose(day.plusDays(2), DatePlan.TIMES)
        assertEquals(LocalTime.of(10, 0), draft.time)

        val evening = DatePlan.TIMES.filter { it >= LocalTime.of(17, 30) }
        draft.choose(day, evening)
        assertEquals(day to LocalTime.of(17, 30), draft.date to draft.time)
    }

    @Test
    fun everythingWrittenComesBackWithTheProcess() {
        val written = PlanDraft(step = 1, purpose = 4, title = "Coffee", note = "By the park", date = day, time = LocalTime.of(17, 30), seats = 6)
        val kept = with(PlanDraft.Saver) { SaverScope { true }.save(written) }
        val back = PlanDraft.Saver.restore(requireNotNull(kept))!!
        assertEquals(listOf(1, 4, "Coffee", "By the park", day, LocalTime.of(17, 30), 6), listOf(back.step, back.purpose, back.title, back.note, back.date, back.time, back.seats))

        // One that was only opened has no day yet, and still comes back.
        val empty = PlanDraft.Saver.restore(requireNotNull(with(PlanDraft.Saver) { SaverScope { true }.save(PlanDraft()) }))!!
        assertNull(empty.date)
        assertNull(empty.purpose)
        assertEquals(PlanDraft.SEATS, empty.seats)
    }

    @Test
    fun oncePostedTheNextOneStartsFromNothing() {
        val draft = PlanDraft(step = 2, purpose = 4, title = "Coffee", note = "By the park", date = day, time = LocalTime.of(17, 30), seats = 6)
        draft.startOver(purpose = 1)
        assertEquals(listOf(0, 1, "", "", null, null, PlanDraft.SEATS), listOf(draft.step, draft.purpose, draft.title, draft.note, draft.date, draft.time, draft.seats))
    }
}
