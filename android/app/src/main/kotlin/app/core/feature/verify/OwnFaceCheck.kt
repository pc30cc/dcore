package app.core.feature.verify

import app.core.common.Clock
import app.core.common.runCatchingUnlessCancelled
import app.core.model.ProblemCodes
import app.core.model.RealtimeEvent
import app.core.model.Verification
import app.core.model.VerificationStatus
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.time.Duration

/**
 * Where the person stands with the face check, once for the whole app: its
 * page, the card in the profile editor and the one on Home read the same
 * answer. The server is asked when one of them comes into view, after a
 * film was sent, when realtime says it was decided ([follow]) and after a
 * tap on the push; never at the app's start.
 *
 * What has to last between two visits is in [marks]: that a film waits, that
 * the person put it off, and what to celebrate once.
 */
class OwnFaceCheck(
    private val api: ServerApi,
    private val marks: FaceMarks,
    private val clock: Clock,
    /** The server says it has no face check: the configuration is to be read again, and every way to it goes. */
    private val onSwitchedOff: () -> Unit = {},
) {
    private val _said = MutableStateFlow<Verification?>(null)

    /** The server's last answer; null while it was not asked. */
    val said: StateFlow<Verification?> = _said.asStateFlow()

    private val _kept = MutableStateFlow<Kept?>(null)

    /** What this phone knows without asking; null until its marks are read ([remember]). */
    val kept: StateFlow<Kept?> = _kept.asStateFlow()

    /**
     * The movements of a check that was begun and not sent, while the app
     * lives: a start costs one of the day's three, so who leaves the page
     * and comes back within the hour goes on with the one they have.
     */
    internal var ticket: HeldTicket? = null

    /** The start that is on its way. */
    private var starting: CompletableDeferred<HeldTicket?>? = null
    private val celebrating = Mutex()
    private var askedAt = 0L

    /** Whose all of this is; another one after a sign-out. */
    private var account = Any()

    /** A film on its way through the team since [sentAt], put off since [laterAt] (this phone's time), and a yes nobody has seen yet ([news]). */
    data class Kept(val sentAt: Long? = null, val laterAt: Long? = null, val news: Boolean = false) {
        /** Whether a film waits for its answer. One nobody looked at is given up by the server in time, and so it is here. */
        fun waits(now: Long): Boolean = sentAt != null && now - sentAt in 0 until WAIT_MS

        /** Whether the person said «later» less than [days] ago. */
        fun putOff(now: Long, days: Int): Boolean = laterAt != null && now - laterAt in 0 until Duration.ofDays(days.toLong()).toMillis()
    }

    /** Asks the server. Throws [ApiError]. */
    suspend fun read(): Verification {
        val whose = account
        val answer = noticingTheSwitch { api.verification() }
        // Answered only after the sign-out: it says nothing of who is here now.
        if (account !== whose) return answer
        askedAt = clock.nowMillis()
        took(answer)
        // The badge is on the profile too: where the two disagree the account is read again, for every place that draws it.
        val badge = runCatchingUnlessCancelled { api.cachedMe() }.getOrNull()?.profile?.verified
        if (badge != null && badge != (answer.state == VerificationStatus.Verified)) runCatchingUnlessCancelled { api.me() }
        return answer
    }

    /**
     * The movements of a check: those that can still be filmed, or new ones,
     * which cost one of the day's three starts. So one start is on its way at
     * a time and answers everybody who asks meanwhile, and it is seen through:
     * the movements of a page that was left wait in [ticket]. Null when this
     * build does not know them. Throws [ApiError].
     */
    internal suspend fun begin(): HeldTicket? {
        ticket?.takeIf { it.lives(clock) }?.let { return it }
        starting?.let { return it.await() }
        val mine = CompletableDeferred<HeldTicket?>()
        starting = mine
        withContext(NonCancellable) {
            val given = runCatching {
                noticingTheSwitch { api.startVerification() }.takeIf { it.isKnown }?.let { HeldTicket.of(it, clock) }
            }
            // Unless the person signed out meanwhile.
            if (starting === mine) {
                starting = null
                ticket = given.getOrNull()
            }
            given.fold(mine::complete, mine::completeExceptionally)
        }
        return mine.await()
    }

    private suspend fun <T> noticingTheSwitch(ask: suspend () -> T): T = try {
        ask()
    } catch (e: ApiError) {
        if (e.code == ProblemCodes.NOT_FOUND) onSwitchedOff()
        throw e
    }

    /** An answer that came another way (what a submit returned). */
    suspend fun took(answer: Verification) {
        if (answer.state != VerificationStatus.Verified) marks.setGift(answer.superLike)
        val before = remember()
        val now = clock.nowMillis()
        val sentAt = if (answer.state == VerificationStatus.Pending) before.sentAt?.takeIf { before.waits(now) } ?: now else null
        val news = newsAt(answer) != null
        // A yes nobody has seen leaves its mark on the phone: the next start of the app asks again, and has the news.
        if (sentAt != before.sentAt && !news) marks.setSentAt(sentAt)
        _kept.update { (it ?: before).copy(sentAt = sentAt, news = news) }
        _said.value = answer
    }

    /** This phone's marks, read once; what was learned while they were read stands. */
    suspend fun remember(): Kept {
        _kept.value?.let { return it }
        val read = Kept(marks.sentAt(), marks.laterAt())
        _kept.compareAndSet(null, read)
        return _kept.value ?: read
    }

    /** While a film waits: asks how it stands, at most once every [ASK_EVERY_MS]. Without a waiting film it asks nothing. */
    suspend fun wonder() {
        val kept = remember()
        val now = clock.nowMillis()
        if (!kept.waits(now) || now - askedAt in 0 until ASK_EVERY_MS) return
        runCatchingUnlessCancelled { read() }
    }

    /** The person put it off: Home does not offer it for a while. */
    suspend fun later() {
        val before = remember()
        val now = clock.nowMillis()
        marks.setLaterAt(now)
        _kept.update { (it ?: before).copy(laterAt = now) }
    }

    /** What there is to celebrate in this [yes], once for each, however many saw it at once; null for one that was celebrated, or is no news. */
    suspend fun celebrate(yes: Verification): Joy? = celebrating.withLock {
        val at = newsAt(yes) ?: return null
        marks.setCelebrated(at)
        marks.setSentAt(null)
        _kept.update { it?.copy(news = false) }
        Joy(superLike = marks.gift()).also { marks.setGift(false) }
    }

    /** The time of a yes that is still news here: not celebrated, and not old (a new phone, a badge from before). */
    private suspend fun newsAt(answer: Verification): Long? = answer.takeIf { it.state == VerificationStatus.Verified }
        ?.decidedAt?.toEpochMilli()
        ?.takeIf { clock.nowMillis() - it <= NEWS_MS && marks.celebrated() != it }

    /** A yes to celebrate, with the [superLike] that was promised for it. */
    data class Joy(val superLike: Boolean)

    /** Asks again whenever realtime says the team decided. */
    fun follow(events: Flow<RealtimeEvent>, scope: CoroutineScope) {
        scope.launch {
            events.collect { event ->
                if (event is RealtimeEvent.ProfileModerated && event.profile.verification != null) runCatchingUnlessCancelled { read() }
            }
        }
    }

    /** Another account: nothing of this one's stays. */
    suspend fun clear() {
        account = Any()
        _said.value = null
        _kept.value = Kept()
        ticket = null
        starting = null
        askedAt = 0
        marks.clear()
    }

    companion object {
        /** A little longer than the server keeps a film nobody looked at, whatever its panel says: while one waits it is asked. */
        val WAIT_MS: Long = Duration.ofDays(31).toMillis()
        val ASK_EVERY_MS: Long = Duration.ofMinutes(10).toMillis()
        val NEWS_MS: Long = Duration.ofDays(14).toMillis()
    }
}
