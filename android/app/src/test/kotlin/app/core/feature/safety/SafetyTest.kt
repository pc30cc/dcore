package app.core.feature.safety

import app.core.common.FakeClock
import app.core.model.EmergencyKind
import app.core.model.EmergencyNumber
import app.core.model.Id
import app.core.model.SafetyConfig
import app.core.model.Wire
import app.core.storage.MemorySecretStore
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId

class SafetyTest {

    private val panel = SafetyConfig(
        numbers = mapOf("DE" to listOf(EmergencyNumber(EmergencyKind.Emergency, "112"), EmergencyNumber(EmergencyKind.Police, "110"))),
        fallback = listOf(EmergencyNumber(EmergencyKind.Emergency, "911")),
    )

    @Test
    fun theNumbersAreThePanelsForTheCountryThenTheAppsThenAFallback() {
        assertEquals(listOf("112", "110"), EmergencyNumbers.forCountry(panel, "de").map { it.number })
        // The panel lists nothing for Iran: the app's own list, police first.
        assertEquals(listOf("110", "115", "123", "125"), EmergencyNumbers.forCountry(panel, "IR").map { it.number })
        assertEquals(EmergencyKind.Police, EmergencyNumbers.forCountry(panel, "IR").first().kind)
        // Anywhere else: the panel's fallback, else 112.
        assertEquals(listOf("911"), EmergencyNumbers.forCountry(panel, "BR").map { it.number })
        assertEquals(listOf("112"), EmergencyNumbers.forCountry(null, "BR").map { it.number })
        assertEquals(listOf("112"), EmergencyNumbers.forCountry(null, null).map { it.number })
        assertEquals(listOf("112"), EmergencyNumbers.forCountry(null, "TR").map { it.number })
    }

    @Test
    fun aNumberThatCannotBeDialledIsLeftOutAndTheListIsNeverEmpty() {
        val odd = SafetyConfig(
            numbers = mapOf("IR" to listOf(EmergencyNumber(EmergencyKind.Police, "call 110"))),
            fallback = listOf(EmergencyNumber(EmergencyKind.Emergency, "")),
        )
        assertEquals(listOf("110", "115", "123", "125"), EmergencyNumbers.forCountry(odd, "IR").map { it.number })
        assertEquals(listOf("112"), EmergencyNumbers.forCountry(odd, "XX").map { it.number })
    }

    @Test
    fun theConfigSectionReadsAndAnUnknownKindIsKept() {
        val config = Wire.json.decodeFromString(
            SafetyConfig.serializer(),
            """{"numbers":{"IR":[{"kind":"police","number":"110"}]},"fallback":[{"kind":"sparkle","number":"112"}],"later":1}""",
        )
        assertEquals(EmergencyKind.Police, config.numbers.getValue("IR").single().kind)
        assertEquals(EmergencyKind.Unknown, config.fallback.single().kind)
    }

    @Test
    fun thePlanStartsTwoHoursOnAtTheHourAndCrossesMidnightToTomorrow() {
        val zone = ZoneId.of("Asia/Tehran")
        val evening = LocalDate.of(2026, 12, 11).atTime(21, 13).atZone(zone).toInstant()
        val plan = DatePlan.default(evening, zone)
        assertEquals(0, plan.dayOffset)
        assertEquals(LocalTime.of(23, 0), plan.time)
        val late = LocalDate.of(2026, 12, 11).atTime(22, 40).atZone(zone).toInstant()
        val tomorrow = DatePlan.default(late, zone)
        assertEquals(1, tomorrow.dayOffset)
        assertEquals(LocalTime.of(0, 0), tomorrow.time)
        assertEquals(48, DatePlan.TIMES.size)
        assertTrue(plan.time in DatePlan.TIMES && tomorrow.time in DatePlan.TIMES)
    }

    @Test
    fun theCheckInIsHoursAfterTheStartAndNoneOnceThatHasPassed() {
        val zone = ZoneId.of("Europe/Istanbul")
        val today = LocalDate.of(2026, 12, 11)
        val plan = DatePlan(1, LocalTime.of(19, 30), "Moda", Duration.ofHours(2))
        val now = today.atTime(10, 0).atZone(zone).toInstant()
        assertEquals(today.plusDays(1).atTime(21, 30).atZone(zone).toInstant(), plan.checkInAt(today, zone, now))
        assertNull(plan.copy(checkInAfter = null).checkInAt(today, zone, now))
        val past = DatePlan(0, LocalTime.of(6, 0), "Moda", Duration.ofHours(1))
        assertNull(past.checkInAt(today, zone, now))
    }

    private class Wakes : CheckInScheduler {
        val scheduled = mutableListOf<Pair<Id, Duration>>()
        val cancelled = mutableListOf<Id>()
        var all = 0
        override fun schedule(checkIn: CheckIn, delay: Duration) {
            scheduled += checkIn.conversationId to delay
        }
        override fun cancel(conversationId: Id) {
            cancelled += conversationId
        }
        override fun cancelAll() {
            all++
        }
    }

    @Test
    fun aCheckInIsKeptEncryptedReplacedPerConversationAndFiresOnce() = runTest {
        val clock = FakeClock()
        val store = MemorySecretStore()
        val wakes = Wakes()
        val checkIns = SafetyCheckIns(store, wakes, clock)
        val at = clock.now().plus(Duration.ofHours(3))
        checkIns.plan("c1", "Sara", at)
        checkIns.plan("c2", "Ali", at.plusSeconds(600))
        checkIns.plan("c1", "Sara", at.plusSeconds(1_800))
        assertEquals(listOf("c2", "c1"), checkIns.list.value.map { it.conversationId })
        assertEquals(Duration.ofHours(3), wakes.scheduled.first().second)
        // Stored as a secret, never in the plain preferences.
        assertTrue(store.storedSecrets.values.single().contains("Sara"))

        // A fresh start reads them back.
        val again = SafetyCheckIns(store, Wakes(), clock)
        again.load()
        assertEquals(setOf("c1", "c2"), again.list.value.map { it.conversationId }.toSet())

        assertEquals("Sara", again.fired("c1")?.name)
        assertNull(again.fired("c1"))
        again.cancel("c2")
        assertTrue(again.list.value.isEmpty())
        assertTrue(store.storedSecrets.isEmpty())
    }

    @Test
    fun signingOutCancelsEveryCheckInAndForgetsThem() = runTest {
        val clock = FakeClock()
        val store = MemorySecretStore()
        val wakes = Wakes()
        val checkIns = SafetyCheckIns(store, wakes, clock)
        checkIns.plan("c1", "Sara", clock.now().plusSeconds(60))
        checkIns.clear()
        assertEquals(1, wakes.all)
        assertTrue(checkIns.list.value.isEmpty())
        assertTrue(store.storedSecrets.isEmpty())
    }

    @Test
    fun aCheckInLongPastIsDroppedWhenRead() = runTest {
        val clock = FakeClock()
        val store = MemorySecretStore()
        SafetyCheckIns(store, Wakes(), clock).plan("c1", "Sara", clock.now().plusSeconds(60))
        clock.advance(Duration.ofHours(13).toMillis())
        val later = SafetyCheckIns(store, Wakes(), clock)
        later.load()
        assertTrue(later.list.value.isEmpty())
        assertNull(later.fired("c1"))
    }

    @Test
    fun aDueTimeAlreadyPastWakesAtOnce() = runTest {
        val clock = FakeClock()
        val wakes = Wakes()
        SafetyCheckIns(MemorySecretStore(), wakes, clock).plan("c1", "Sara", Instant.ofEpochMilli(clock.millis - 5_000))
        assertEquals(Duration.ZERO, wakes.scheduled.single().second)
    }
}
