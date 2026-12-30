package app.core.feature.hide

import androidx.compose.runtime.Immutable
import app.core.common.Clock
import app.core.common.runCatchingUnlessCancelled
import app.core.model.HiddenContact
import app.core.model.Id
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

/** Somebody this person is hidden from, as this phone knows them. It never says itself in a log line. */
@Immutable
data class HiddenPerson(
    /** The row's own: it stays the same when a number on its way becomes a row of the server's. */
    val key: String,
    /** The server's; null while the number is on its way. */
    val id: Id?,
    val since: Instant,
    /** What the person calls them; null for one that was added on another phone. */
    val name: String? = null,
    /** The last two digits of the number, for telling two rows apart. */
    val tail: String? = null,
    /** On its way off the list. */
    val leaving: Boolean = false,
) {
    override fun toString(): String = "HiddenPerson(…)"
}

/** Why a number was not taken, or a row stayed. */
enum class HideRefusal {
    /** Not the number of a mobile phone: by the field's own reading, or the server's. */
    Number,

    /** The number the account signs in with. */
    Own,

    /** No room in the list. */
    Full,

    /** No more new ones today. */
    Day,

    /** Asked too often. */
    Often,

    /** The whole thing was switched off meanwhile. */
    Off,
    Offline,
    Failed,
    ;

    /** It is this number that is wrong: sent once more as it stands, it would be refused once more. */
    val ofNumber: Boolean get() = this == Number || this == Own

    /** It holds for every number, and is said once for all of them. */
    val forAll: Boolean get() = this == Full || this == Day || this == Often

    internal companion object {
        fun of(e: Throwable): HideRefusal = when (e) {
            is ApiError.Network -> Offline
            is ApiError.Http -> when (e.code) {
                ProblemCodes.PHONE_INVALID, ProblemCodes.VALIDATION_FAILED -> Number
                ProblemCodes.PHONE_OWN -> Own
                ProblemCodes.LIMIT_REACHED -> Full
                ProblemCodes.QUOTA_EXCEEDED -> Day
                ProblemCodes.RATE_LIMITED -> Often
                ProblemCodes.HIDDEN_CONTACTS_OFF -> Off
                else -> Failed
            }
            else -> Failed
        }
    }
}

/** What there is to say about something the person did, once ([HiddenPeople.told]). */
sealed interface HideWord {
    /** What it answers: what [HiddenPeople.hide] or a removal gave back. */
    val about: Int

    /** The number is on the list. The same word for every number: whose it is, nobody says. */
    data class Done(override val about: Int) : HideWord

    /** It was there before, and used up nothing. */
    data class There(override val about: Int) : HideWord

    /** It is not on the list. [name] is what the person calls them. */
    class Refused(override val about: Int, val why: HideRefusal, val name: String?, internal val phone: String) : HideWord

    /** The row is still on the list; without an [id], all of them are. */
    class Stayed(override val about: Int, val why: HideRefusal, val id: Id?) : HideWord
}

/** The same word once the server answers again: what did not happen because it was all switched off can be asked for once more. */
private fun HideWord.onceOn(): HideWord = when {
    this is HideWord.Refused && why == HideRefusal.Off -> HideWord.Refused(about, HideRefusal.Failed, name, phone)
    this is HideWord.Stayed && why == HideRefusal.Off -> HideWord.Stayed(about, HideRefusal.Failed, id)
    else -> this
}

/** Until when nothing new is taken, as the server said. */
@Immutable
data class HidePause(val until: Instant, val why: HideRefusal)

@Immutable
data class HiddenList(
    /** The newest first; null until this phone knows them. */
    val people: List<HiddenPerson>? = null,
    /** On their way to it, the last one first. */
    val coming: List<HiddenPerson> = emptyList(),
    /** Why the list could not be read: [HideRefusal.Offline], [HideRefusal.Off] or [HideRefusal.Failed]. What is shown is what this phone remembers. */
    val unread: HideRefusal? = null,
    val pause: HidePause? = null,
    /** Numbers that were new on [day] (UTC), as far as this phone knows. The server counts: this is for a line of text. */
    val spent: Int = 0,
    val day: LocalDate = LocalDate.EPOCH,
    val words: List<HideWord> = emptyList(),
    /** The last thing that was asked for ([HideWord.about]). A good word about one before it is over: whom it was about may be gone again, and the next may not have come. */
    val last: Int = 0,
) {
    /** All that is shown: who is coming over who is there. */
    val rows: List<HiddenPerson> get() = coming + people.orEmpty()

    /** How many more a day that takes [perDay] still takes. */
    fun leftToday(perDay: Int, now: Instant): Int {
        val today = now.utcDay()
        return perDay - maxOf(if (day == today) spent else 0, people.orEmpty().count { it.since.utcDay() == today })
    }
}

private fun Instant.utcDay(): LocalDate = atOffset(ZoneOffset.UTC).toLocalDate()

/** When the server's next day begins, and with it another round of new numbers. */
internal fun Instant.nextUtcDay(): Instant = utcDay().plusDays(1).atStartOfDay().toInstant(ZoneOffset.UTC)

/**
 * «پنهان از آشناها», once for the whole app: who is on the list, what is on
 * its way to it, and what is to be said about it. The page, its row in
 * Settings and the offer in sign-up read the same one.
 *
 * What the person asked for is seen through wherever they go meanwhile: the
 * next contact can be picked at once and the page can be left, and a number
 * that was not taken waits here to be told. Somebody who believes they are
 * hidden and is not is the one mistake this must not make.
 *
 * The server tells nobody whether a number is a member's. Nothing here may
 * either: one word for every number, and none about how long it took.
 */
class HiddenPeople(
    private val api: ServerApi,
    private val notes: HiddenNotes,
    private val clock: Clock,
    /** The main thread's, and the app's: what is asked for outlives the page. */
    private val scope: CoroutineScope,
    private val account: suspend () -> Id?,
    /** The server says there is no such list any more: the configuration is to be read again, and every way to it goes. */
    private val onSwitchedOff: () -> Unit = {},
) {
    private val _list = MutableStateFlow(HiddenList())
    val list: StateFlow<HiddenList> = _list.asStateFlow()

    /** All that is under way for this account. */
    private var work: Job = SupervisorJob()

    /** Additions and removals go one after another, in the order they were asked for. */
    private val writing = Mutex()

    /** Grows with every change, so that a list read before one is not taken for the list after it. */
    private var changes = 0
    private var asked = 0
    private var readAt: Long? = null
    private var reading: Job? = null

    /** A way in came into view: what this phone remembers, and then what the server says, unless it was just asked. */
    fun open() {
        val at = readAt
        if (at == null || _list.value.unread != null || clock.nowMillis() - at !in 0 until FRESH_MS) read()
    }

    fun read() {
        if (reading?.isActive == true) return
        _list.update { it.copy(unread = null) }
        reading = scope.launch(work) {
            remember()
            do {
                val before = changes
                val answer = runCatchingUnlessCancelled { api.hiddenContacts() }
                // What changed while it was on its way is not in it: it is asked for again.
                val stale = writing.withLock { (answer.isSuccess && before != changes).also { if (!it) took(answer) } }
            } while (stale)
        }
    }

    /**
     * Hides from [phone] (`+98…`), whom the person calls [name]. The answer
     * comes as a [HideWord] about the number this gives back.
     */
    fun hide(phone: String, name: String?): Int {
        val about = ++asked
        val person = HiddenPerson(key = "new.$about", id = null, since = clock.now(), name = called(name), tail = phone.takeLast(TAIL))
        val pause = _list.value.pause?.takeIf { it.until.isAfter(person.since) }
        if (pause != null) {
            // The server said when to come back, and until then it is not asked, whichever way a number came past the button that waits.
            _list.update { it.copy(words = it.words + HideWord.Refused(about, pause.why, person.name, phone), last = about) }
            return about
        }
        _list.update { it.copy(coming = listOf(person) + it.coming, last = about) }
        write {
            unhurried { patiently { api.hideContact(phone) } }.fold({ added(about, person, it) }, { refused(about, phone, person, it) })
        }
        return about
    }

    /** The number of a [refused] one once more. */
    fun again(refused: HideWord.Refused): Int {
        told(refused)
        return hide(refused.phone, refused.name)
    }

    /** Takes the row off the list. */
    fun unhide(id: Id): Int = remove(id) { api.unhideContact(id) }

    fun unhideAll(): Int = remove(null) { api.unhideAllContacts() }

    /** What the row is called from now on; null for no name. Only this phone hears of it. */
    fun call(id: Id, name: String?) {
        _list.update { list -> list.copy(people = list.people?.map { if (it.id == id) it.copy(name = called(name)) else it }) }
        scope.launch(work) { keep() }
    }

    /** It was said. What is true of every number is said once for all of them. */
    fun told(word: HideWord) {
        val why = (word as? HideWord.Refused)?.why?.takeIf { it.forAll }
        _list.update { list -> list.copy(words = list.words.filterNot { it === word || (why != null && it is HideWord.Refused && it.why == why) }) }
    }

    /** Another account, or none: nothing of this one's stays, and nothing of it is still sent. */
    suspend fun clear() {
        work.cancel()
        work = SupervisorJob()
        reading = null
        readAt = null
        _list.value = HiddenList()
        notes.forget()
    }

    /** One change of the list. Where its answer was lost [change] says so, and the list is read again: it is the one that knows. */
    private fun write(change: suspend () -> Boolean) {
        val whose = work
        scope.launch(whose) {
            val lost = writing.withLock {
                // A sign-out calls them off one by one, and the first hands the turn on to the next before that one hears of it.
                whose.ensureActive()
                changes++
                try {
                    change()
                } finally {
                    changes++
                }
            }
            // A list that was never read here is read now too: there may be more on it than this phone wrote down.
            if (lost || readAt == null) read()
        }
    }

    private suspend fun added(about: Int, person: HiddenPerson, row: HiddenContact): Boolean {
        remember()
        _list.update { list ->
            val people = list.people.orEmpty()
            val there = people.any { it.id == row.id }
            val day = row.createdAt.utcDay()
            list.copy(
                coming = list.coming.filter { it.key != person.key },
                people = if (there) {
                    people.map { if (it.id == row.id) it.copy(name = person.name ?: it.name, tail = person.tail) else it }
                } else {
                    listOf(person.copy(id = row.id, since = row.createdAt)) + people
                },
                day = if (there) list.day else day,
                spent = if (there) list.spent else if (list.day == day) list.spent + 1 else 1,
                words = list.words + if (there) HideWord.There(about) else HideWord.Done(about),
            )
        }
        keep()
        return false
    }

    private fun refused(about: Int, phone: String, person: HiddenPerson, e: Throwable): Boolean {
        val why = HideRefusal.of(e)
        val problem = (e as? ApiError.Http)?.problem
        _list.update { list ->
            list.copy(
                coming = list.coming.filter { it.key != person.key },
                pause = when (why) {
                    HideRefusal.Day -> HidePause(problem?.resetsAt ?: clock.now().nextUtcDay(), why)
                    HideRefusal.Often -> HidePause(clock.now().plusSeconds(problem?.retryAfterSeconds ?: OFTEN_SECONDS), why)
                    else -> list.pause
                },
                words = list.words + HideWord.Refused(about, why, person.name, phone),
            )
        }
        if (why == HideRefusal.Off) switchedOff()
        return why == HideRefusal.Offline || why == HideRefusal.Failed
    }

    /** Takes [id] off the list, or everybody where there is none. */
    private fun remove(id: Id?, ask: suspend () -> Unit): Int {
        val about = ++asked
        fun meant(person: HiddenPerson) = id == null || person.id == id
        fun leaving(leaving: Boolean) =
            _list.update { list -> list.copy(people = list.people?.map { if (meant(it)) it.copy(leaving = leaving) else it }) }
        _list.update { it.copy(last = about) }
        leaving(true)
        write {
            val answer = runCatchingUnlessCancelled { patiently(ask) }
            answer.onSuccess {
                _list.update { list -> list.copy(people = list.people?.filterNot(::meant)) }
                keep()
            }
            val why = answer.exceptionOrNull()?.let(HideRefusal::of) ?: return@write false
            leaving(false)
            _list.update { it.copy(words = it.words + HideWord.Stayed(about, why, id)) }
            if (why == HideRefusal.Off) switchedOff()
            why != HideRefusal.Off && why != HideRefusal.Often
        }
        return about
    }

    /**
     * The server's list, with what this phone knows its rows by; or why there
     * is none. A row that is not on it was taken off after all: that it stayed
     * is not said any more.
     */
    private suspend fun took(answer: Result<List<HiddenContact>>) {
        answer.onSuccess { rows ->
            remember()
            readAt = clock.nowMillis()
            _list.update { list ->
                val known = list.people.orEmpty().associateBy { it.id }
                list.copy(
                    people = rows.map { row -> known[row.id]?.copy(since = row.createdAt) ?: HiddenPerson(row.id, row.id, row.createdAt) },
                    unread = null,
                    words = list.words.filterNot { it is HideWord.Stayed && rows.none { row -> it.id == null || row.id == it.id } }.map { it.onceOn() },
                )
            }
            keep()
        }.onFailure { e ->
            when (HideRefusal.of(e)) {
                HideRefusal.Off -> switchedOff()
                HideRefusal.Offline -> _list.update { it.copy(unread = HideRefusal.Offline) }
                else -> _list.update { it.copy(unread = HideRefusal.Failed) }
            }
        }
    }

    /** The server says so, whatever it was asked. The next way in that comes into view asks again. */
    private fun switchedOff() {
        _list.update { it.copy(unread = HideRefusal.Off) }
        onSwitchedOff()
    }

    /**
     * The list as this phone wrote it down, for as long as the server was not
     * heard. A page that does not open now is tried once more before it is
     * written over: the names stand nowhere else.
     */
    private suspend fun remember() {
        if (_list.value.people != null) return
        val whose = account() ?: return
        val page = runCatchingUnlessCancelled { notes.of(whose) }.getOrNull() ?: return
        _list.update { list ->
            if (list.people != null) return@update list
            list.copy(
                people = page.rows.map { HiddenPerson(it.id, it.id, Instant.ofEpochMilli(it.at), it.name, it.tail) },
                day = LocalDate.ofEpochDay(page.day),
                spent = page.spent,
            )
        }
    }

    /** On a phone with no room left the names are lost with the next start, and nothing else is. */
    private suspend fun keep() {
        val whose = account() ?: return
        val list = _list.value
        val rows = list.people.orEmpty().mapNotNull { person -> person.id?.let { HiddenNotes.Row(it, person.since.toEpochMilli(), person.name, person.tail) } }
        runCatchingUnlessCancelled { notes.keep(HiddenNotes.Page(whose, rows, list.day.toEpochDay(), list.spent)) }
    }

    /** Asks again where the server could not finish (it says so itself), and once more where it broke. A request that got no answer was sent three times already. */
    private suspend fun <T> patiently(ask: suspend () -> T): T {
        var broke = false
        for (wait in AGAIN_MS) {
            try {
                return ask()
            } catch (e: ApiError.Http) {
                if (e.code != ProblemCodes.SERVICE_UNAVAILABLE && (e.status != BROKE || broke)) throw e
                broke = e.status == BROKE
            }
            delay(wait)
        }
        return ask()
    }

    /** A quick answer waits a moment, so that a row does not flicker, and no number is quicker than another; a refusal waits like a yes. */
    private suspend fun <T> unhurried(ask: suspend () -> T): Result<T> = coroutineScope {
        val least = launch { delay(LEAST_MS) }
        runCatchingUnlessCancelled { ask() }.also { least.join() }
    }

    /** A name as it is kept: never with a number in it, and none where it is nothing else. */
    private fun called(name: String?): String? = name?.let(HideNumbers::nameIn)?.take(NAME_MOST)

    companion object {
        /** A name's length, as long as any contact is called. */
        const val NAME_MOST = 40

        /** The contract: beside a name never more of its number. */
        private const val TAIL = 2

        /** A list read this short a while ago is not asked for again. */
        internal const val FRESH_MS = 60_000L
        internal const val LEAST_MS = 450L

        /** The client itself has waited the two seconds the server asks for. */
        private val AGAIN_MS = listOf(4_000L, 8_000L)
        private const val BROKE = 500
        private const val OFTEN_SECONDS = 86_400L
    }
}
