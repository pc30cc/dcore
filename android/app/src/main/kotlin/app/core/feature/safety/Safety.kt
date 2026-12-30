package app.core.feature.safety

import android.content.Context
import android.telephony.TelephonyManager
import app.core.common.Clock
import app.core.model.EmergencyKind
import app.core.model.EmergencyNumber
import app.core.model.Id
import app.core.model.SafetyConfig
import app.core.model.Wire
import app.core.storage.SecretStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.util.Locale

/**
 * Date safety (P2): a date's plan shared with a friend through the person's
 * own apps, a check-in reminder on this phone, and the emergency numbers of
 * the country the phone is in. Nothing of it goes to the server: the plan
 * leaves only through the share sheet the person picks a friend in, and the
 * reminder is a local notification.
 */
object EmergencyNumbers {
    /** Iran's social emergency line («اورژانس اجتماعی»): someone hurt or threatened by a person they know. */
    const val SOCIAL_EMERGENCY_IR = "123"

    /** The app's own list, used where the panel's has nothing for the country. */
    val builtIn = SafetyConfig(
        numbers = mapOf(
            "IR" to listOf(
                EmergencyNumber(EmergencyKind.Police, "110"),
                EmergencyNumber(EmergencyKind.Ambulance, "115"),
                EmergencyNumber(EmergencyKind.Helpline, SOCIAL_EMERGENCY_IR),
                EmergencyNumber(EmergencyKind.Fire, "125"),
            ),
            "TR" to listOf(EmergencyNumber(EmergencyKind.Emergency, "112")),
        ),
        fallback = listOf(EmergencyNumber(EmergencyKind.Emergency, "112")),
    )

    private val dialable = Regex("^[0-9+*#]{2,15}$")

    /**
     * The numbers to offer in [country] (ISO alpha-2, any case): the panel's
     * for that country, else the app's own for it, else the panel's
     * fallback, else 112. Never empty; numbers that cannot be dialled are left out.
     */
    fun forCountry(config: SafetyConfig?, country: String?): List<EmergencyNumber> {
        val code = country?.trim()?.uppercase(Locale.ROOT)?.takeIf { it.length == 2 }
        fun usable(list: List<EmergencyNumber>?) = list?.filter { dialable.matches(it.number) }?.takeIf { it.isNotEmpty() }
        return code?.let { usable(config?.numbers?.get(it)) ?: usable(builtIn.numbers[it]) }
            ?: usable(config?.fallback)
            ?: builtIn.fallback
    }
}

/** Where the phone is now: the network's country, else the SIM's; null when neither is known. */
fun deviceCountry(context: Context): String? {
    val phone = context.getSystemService(TelephonyManager::class.java) ?: return null
    return listOfNotNull(
        runCatching { phone.networkCountryIso }.getOrNull(),
        runCatching { phone.simCountryIso }.getOrNull(),
    ).firstOrNull { it.length == 2 }?.uppercase(Locale.ROOT)
}

/** The plan sheet's choices: which day (0 today … 6), the time, where, and the check-in's delay after the start (null: none). */
data class DatePlan(
    val dayOffset: Int,
    val time: LocalTime,
    val place: String,
    val checkInAfter: Duration?,
) {
    fun startsAt(today: LocalDate, zone: ZoneId): Instant = today.plusDays(dayOffset.toLong()).atTime(time).atZone(zone).toInstant()

    /** When to ask "are you OK?", or null without a check-in or when that moment has passed. */
    fun checkInAt(today: LocalDate, zone: ZoneId, now: Instant): Instant? =
        checkInAfter?.let { startsAt(today, zone).plus(it) }?.takeIf { it.isAfter(now) }

    companion object {
        const val DAYS = 7
        const val PLACE_MAX = 120
        val CHECK_IN_HOURS = listOf(1L, 2L, 3L)
        val DEFAULT_CHECK_IN: Duration = Duration.ofHours(2)

        /** The sheet's first choice: the next whole hour after the coming one (21:13 → 23:00), tomorrow when that is past midnight. */
        fun default(now: Instant, zone: ZoneId): DatePlan {
            val local = now.atZone(zone)
            val start = local.toLocalDate().atTime(local.hour, 0).plusHours(2)
            val offset = if (start.toLocalDate().isAfter(local.toLocalDate())) 1 else 0
            return DatePlan(offset, start.toLocalTime(), "", DEFAULT_CHECK_IN)
        }

        /** The times offered, every half hour of the day. */
        val TIMES: List<LocalTime> = (0 until 48).map { LocalTime.of(it / 2, (it % 2) * 30) }
    }
}

/** A check-in waiting on this phone: ask about the date with [name] at [atMillis]. */
@Serializable
data class CheckIn(val conversationId: Id, val name: String, val atMillis: Long)

/** Where check-ins are woken; WorkManager on the phone, a list in tests. */
interface CheckInScheduler {
    fun schedule(checkIn: CheckIn, delay: Duration)
    fun cancel(conversationId: Id)
    fun cancelAll()
}

/**
 * The check-ins this phone keeps, one per conversation (a new plan replaces
 * the old one), encrypted at rest: they name the person met. Kept until they
 * fire or are cancelled; all go at sign-out.
 */
class SafetyCheckIns(
    private val store: SecretStore,
    private val scheduler: CheckInScheduler,
    private val clock: Clock,
) {
    private val mutex = Mutex()
    private val _list = MutableStateFlow<List<CheckIn>>(emptyList())
    val list: StateFlow<List<CheckIn>> = _list.asStateFlow()
    private var loaded = false

    private suspend fun current(): List<CheckIn> {
        if (!loaded) {
            val text = runCatching { store.readSecret(KEY) }.getOrNull()
            val read = text?.let { runCatching { Wire.json.decodeFromString(SERIALIZER, it) }.getOrNull() }.orEmpty()
            // A check-in long past (the phone was off when it was due) is no longer news.
            _list.value = read.filter { it.atMillis > clock.nowMillis() - STALE_MS }
            loaded = true
        }
        return _list.value
    }

    private suspend fun save(next: List<CheckIn>) {
        _list.value = next
        // A store that cannot write (the keystore is gone) keeps them for this run; the reminder still fires.
        try {
            store.writeSecret(KEY, if (next.isEmpty()) null else Wire.json.encodeToString(SERIALIZER, next))
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    suspend fun load() {
        mutex.withLock { current() }
    }

    /** Asks about the date with [name] at [at]; replaces this conversation's earlier check-in. */
    suspend fun plan(conversationId: Id, name: String, at: Instant): CheckIn = mutex.withLock {
        val checkIn = CheckIn(conversationId, name.take(NAME_MAX), at.toEpochMilli())
        save(current().filterNot { it.conversationId == conversationId } + checkIn)
        scheduler.schedule(checkIn, Duration.ofMillis((checkIn.atMillis - clock.nowMillis()).coerceAtLeast(0)))
        checkIn
    }

    suspend fun cancel(conversationId: Id) = mutex.withLock {
        scheduler.cancel(conversationId)
        save(current().filterNot { it.conversationId == conversationId })
    }

    /** The reminder is due: it leaves the list and is shown, once. */
    suspend fun fired(conversationId: Id): CheckIn? = mutex.withLock {
        val all = current()
        val due = all.firstOrNull { it.conversationId == conversationId } ?: return@withLock null
        save(all - due)
        due
    }

    /** Sign-out: nothing about this account's dates stays on the phone. */
    suspend fun clear() = mutex.withLock {
        scheduler.cancelAll()
        loaded = true
        save(emptyList())
    }

    private companion object {
        const val KEY = "safety.checkIns"
        const val NAME_MAX = 60
        const val STALE_MS = 12 * 60 * 60 * 1_000L
        val SERIALIZER = ListSerializer(CheckIn.serializer())
    }
}
