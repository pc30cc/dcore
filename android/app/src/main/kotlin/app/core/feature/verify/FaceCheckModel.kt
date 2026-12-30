package app.core.feature.verify

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.common.Clock
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.profile.mainPhoto
import app.core.model.Id
import app.core.model.OwnProfile
import app.core.model.ProblemCodes
import app.core.model.Verification
import app.core.model.VerificationPrompt
import app.core.model.VerificationStatus
import app.core.model.VerificationTicket
import app.core.model.VerificationUpload
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.time.Duration

/**
 * The face check's page: how things stand, the camera, the film to look at,
 * and sending it.
 *
 * What costs one of the day's three starts is asked for only with a tap in
 * front of the camera ([ready]) and never again by itself, whatever became
 * of the answer. The movements it brings are told once, so they are kept
 * until the film they are for has arrived: through filming again, a lost
 * network, the end of the process ([FaceNotes]) and leaving the page
 * ([OwnFaceCheck.ticket]).
 *
 * The film exists as long as somebody may still send it, and no longer:
 * [FaceClips.forget] is on every way out of here.
 */
class FaceCheckModel(
    private val api: ServerApi,
    private val own: OwnFaceCheck,
    private val sender: FaceSender,
    private val films: FaceClips,
    private val clock: Clock,
    saved: SavedStateHandle,
) : ViewModel() {
    private val notes = FaceNotes(saved)
    private val _ui = MutableStateFlow(FaceCheckUi(light = notes.light))
    val ui: StateFlow<FaceCheckUi> = _ui.asStateFlow()

    /** How far the film in hand has got on its way up. */
    private var way = FaceSender.Way()
    private var reading: Job? = null
    private var filming: Job? = null
    private var sending: Job? = null
    private var refusals = 0

    /** The movements that were given, and until when their film may be sent. */
    private var ticket: HeldTicket?
        get() = notes.ticket ?: own.ticket
        set(value) {
            notes.ticket = value
            own.ticket = value
        }

    init {
        ticket = notes.ticket ?: own.ticket
        viewModelScope.launch { own.said.filterNotNull().collect(::heard) }
        viewModelScope.launch {
            comeBack()
            read()
        }
    }

    // MARK: - How things stand

    /** The page came into view, perhaps from the photos. While somebody films or looks, nothing is asked. */
    fun look() {
        if (_ui.value.place == FacePlace.NoPhoto) stand(FacePlace.Standing)
        if (_ui.value.place == FacePlace.Standing) read()
    }

    fun read() {
        if (reading?.isActive == true) return
        _ui.update { if (it.place == FacePlace.Standing) it.copy(trouble = null) else it }
        reading = viewModelScope.launch {
            launch { readMe() }
            runCatchingUnlessCancelled { own.read() }.onFailure { e ->
                if ((e as? ApiError)?.code == ProblemCodes.NOT_FOUND) return@onFailure close()
                _ui.update { if (it.place == FacePlace.Standing) it.copy(trouble = troubleOf(e)) else it }
            }
        }
    }

    /** The photo in the ring: what this phone has of it at once, then the server's word on it. */
    private suspend fun readMe() {
        if (_ui.value.photo == null) runCatchingUnlessCancelled { api.cachedMe() }.getOrNull()?.profile?.let { show(it, known = false) }
        runCatchingUnlessCancelled { api.me().value.profile }.getOrNull()?.let { show(it, known = true) }
    }

    private fun show(profile: OwnProfile, known: Boolean) = _ui.update {
        it.copy(photo = profile.mainPhoto, name = profile.name, age = profile.age, mainPhoto = if (known) profile.faceCheckPhoto else it.mainPhoto)
    }

    private suspend fun heard(answer: Verification) {
        val yes = answer.state == VerificationStatus.Verified
        val waits = answer.state == VerificationStatus.Pending
        val joy = if (yes) own.celebrate(answer) else null
        _ui.update { it.copy(said = answer, joy = joy ?: it.joy, justSent = it.justSent && waits, underWay = underWay()) }
        if (yes || waits) letGo()
    }

    /** The team has a film already, or has said yes: one in hand could never be sent, and none has to be made. */
    private fun letGo() {
        val place = _ui.value.place
        val idle = place is FacePlace.Looking || place is FacePlace.Held || (place as? FacePlace.Filming)?.shot == Shot.Framing
        if (!idle) return
        dropFilm()
        dropTicket()
        stand(FacePlace.Standing)
    }

    /** What an ended process left: the film first, else the camera with the movements it had. A film the phone cleared away meanwhile is said to be gone. */
    private suspend fun comeBack() {
        val name = notes.film
        val film = name?.let { films.kept(it) }
        if (film == null) notes.film = null
        val place = when {
            film != null -> FacePlace.Looking(film, left = true)
            notes.filming -> FacePlace.Filming()
            else -> return
        }
        _ui.update { it.copy(place = place, trouble = FaceTrouble.CutOff.takeIf { name != null && film == null }, underWay = underWay()) }
    }

    private fun underWay(): Boolean = ticket?.lives(clock) == true

    // MARK: - The camera

    /** Whether there is a photo to compare a film with; without one the page says so instead. */
    fun mayFilm(): Boolean {
        val photo = _ui.value.mainPhoto
        if (photo != MainPhoto.Missing && photo != MainPhoto.InReview) return true
        stand(FacePlace.NoPhoto)
        return false
    }

    /** The camera may be used: in front of it. Who stands there already (the system asked them only then) still reads why they film again. */
    fun toCamera() {
        refusals = 0
        notes.filming = true
        _ui.update { if (it.place is FacePlace.Filming) it else it.copy(place = FacePlace.Filming(), trouble = null) }
    }

    /**
     * The camera was refused. The system asks again as long as it would
     * [explain] itself; [waited] tells a first question that was only waved
     * away from one that was never shown.
     */
    fun cameraRefused(explain: Boolean, waited: Long) {
        refusals++
        notes.filming = false
        _ui.update { it.copy(place = FacePlace.NoCamera(asks = explain || (refusals == 1 && waited > NOT_SHOWN_MS)), trouble = null) }
    }

    /** «آماده‌ام»: the movements, if there are none that still live, and then the film. */
    fun ready() {
        val here = _ui.value.place as? FacePlace.Filming ?: return
        if (here.shot != Shot.Framing) return
        if (underWay()) return roll(here)
        _ui.update { it.copy(place = here.copy(shot = Shot.Asking), trouble = null) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { own.begin() }.onSuccess(::began).onFailure { notBegun(it) }
        }
    }

    private fun began(given: HeldTicket?) {
        if (given == null) {
            notes.filming = false
            _ui.update { it.copy(place = FacePlace.OldApp) }
            return
        }
        ticket = given
        _ui.update { it.copy(underWay = true) }
        // The person may have gone back meanwhile: the movements wait for them.
        (_ui.value.place as? FacePlace.Filming)?.takeIf { it.shot == Shot.Asking }?.let(::roll)
    }

    private fun roll(here: FacePlace.Filming) =
        _ui.update { it.copy(place = FacePlace.Filming(Shot.Counting(COUNT_FROM), here.take + 1), trouble = null) }

    private suspend fun notBegun(e: Throwable) {
        val problem = (e as? ApiError.Http)?.problem
        when ((e as? ApiError)?.code) {
            ProblemCodes.MAIN_PHOTO_REQUIRED -> noPhoto()
            ProblemCodes.QUOTA_EXCEEDED -> {
                val opens = problem?.resetsAt ?: clock.now().plus(DAY)
                // By a clock that is ahead the day is open again: the start would lead back here again and again, without a word.
                if (!opens.isAfter(clock.now())) return notYet(FaceTrouble.TooFast)
                _ui.update { it.copy(until = opens) }
                standAgain()
            }
            // Another phone was faster, or the team was: how things stand says it better than a refusal.
            ProblemCodes.FACE_CHECK_OPEN, ProblemCodes.ALREADY_VERIFIED -> standAgain()
            ProblemCodes.NOT_FOUND -> close()
            else -> notYet(troubleOf(e))
        }
    }

    /** Still in front of the camera, with the reason [why] nothing began. */
    private fun notYet(why: FaceTrouble) = _ui.update {
        val here = it.place as? FacePlace.Filming ?: return@update it
        it.copy(place = here.copy(shot = Shot.Framing), trouble = why)
    }

    /** There is no approved main photo, or it is not that any more. How it stands is read first: the page says to add one, or that the team is looking at it. */
    private suspend fun noPhoto() {
        readMe()
        dropFilm()
        stand(FacePlace.NoPhoto)
    }

    /**
     * Films one take with [camera]: 3, 2, 1, then each movement in the
     * server's order for [seconds], and the end. The movements start with the
     * film itself, so none is asked for before it can be seen.
     */
    fun film(camera: FaceCamera, seconds: Int) {
        val ticket = ticket ?: return
        if ((_ui.value.place as? FacePlace.Filming)?.shot !is Shot.Counting) return
        filming?.cancel()
        filming = viewModelScope.launch {
            val file = films.fresh()
            for (left in COUNT_FROM downTo 1) {
                shot(Shot.Counting(left))
                delay(COUNT_MS)
            }
            val each = Duration.ofSeconds(seconds.toLong()).toMillis()
            val whole = each * ticket.prompts.size + TAIL_MS
            val end = coroutineScope {
                val moves = launch(start = CoroutineStart.LAZY) {
                    ticket.prompts.forEachIndexed { i, prompt ->
                        shot(Shot.Moving(prompt, i, ticket.prompts.size, each))
                        delay(each)
                    }
                    shot(Shot.Ending)
                }
                try {
                    withTimeoutOrNull(whole + PATIENCE_MS) { camera.film(file, whole) { moves.start() } } ?: FilmEnd.Broken
                } finally {
                    moves.cancel()
                }
            }
            filmed(file, end)
        }
    }

    /** The page went out of sight: what was being filmed is no film, and one that was only asked for waits for another «آماده‌ام». */
    fun cut() {
        if (filming?.isActive != true) return shot(Shot.Framing)
        filming?.cancel()
        filmed(null, FilmEnd.Broken)
    }

    private fun shot(shot: Shot) = _ui.update {
        val here = it.place as? FacePlace.Filming ?: return@update it
        it.copy(place = here.copy(shot = shot))
    }

    private fun filmed(file: File?, end: FilmEnd) {
        if (file != null && end == FilmEnd.Whole) {
            way = FaceSender.Way()
            notes.film = file.name
            _ui.update { it.copy(place = FacePlace.Looking(file), trouble = null) }
        } else {
            filmAgain(if (end == FilmEnd.TooHeavy) FaceTrouble.TooHeavy else FaceTrouble.CutOff)
        }
    }

    // MARK: - The film

    /** «دوباره»: another film of the same movements. It costs nothing. */
    fun again() = filmAgain(null)

    private fun filmAgain(why: FaceTrouble?) {
        dropFilm()
        if (why == FaceTrouble.TooHeavy) notes.light = true
        // Back in front of the camera, unless the person went elsewhere meanwhile.
        val place = _ui.value.place
        val stays = place is FacePlace.Filming || place is FacePlace.Looking || place is FacePlace.Held || place is FacePlace.Sending
        if (!stays) return
        notes.filming = true
        _ui.update { it.copy(place = FacePlace.Filming(), trouble = why, light = notes.light, underWay = underWay()) }
    }

    /** «بفرست», and «دوباره بفرست». */
    fun send() {
        val film = when (val here = _ui.value.place) {
            is FacePlace.Looking -> here.film
            is FacePlace.Held -> here.film
            else -> return
        }
        val check = ticket?.checkId ?: return filmAgain(FaceTrouble.Late)
        _ui.update { it.copy(place = FacePlace.Sending(film, 0f), trouble = null) }
        sending = viewModelScope.launch {
            val sent = sender.send(check, film, way) { share -> _ui.update { if (it.place is FacePlace.Sending) it.copy(place = FacePlace.Sending(film, share)) else it } }
            when (sent) {
                is Sent.Arrived -> arrived(sent.said)
                is Sent.FilmAgain -> filmAgain(sent.why)
                is Sent.Held -> _ui.update { it.copy(place = FacePlace.Held(film), trouble = sent.why) }
                // The check lives on: its movements are there once the photo is.
                Sent.NoPhoto -> noPhoto()
                Sent.Over -> over(film)
            }
        }
    }

    private suspend fun arrived(said: Verification) {
        dropFilm()
        dropTicket()
        own.took(said)
        _ui.update { it.copy(justSent = true) }
        heard(said)
        stand(FacePlace.Standing)
    }

    /** The check is not known any more: it arrived after all, or its hour is over. */
    private suspend fun over(film: File) {
        val said = runCatchingUnlessCancelled { own.read() }.getOrElse { e ->
            if ((e as? ApiError)?.code == ProblemCodes.NOT_FOUND) return close()
            _ui.update { it.copy(place = FacePlace.Held(film), trouble = troubleOf(e)) }
            return
        }
        dropTicket()
        val open = said.state != VerificationStatus.Pending && said.state != VerificationStatus.Verified && said.nextStartAt == null
        if (open) return filmAgain(FaceTrouble.Late)
        dropFilm()
        heard(said)
        stand(FacePlace.Standing)
    }

    // MARK: - Leaving

    /** One step back: out of the camera to how things stand. False when the page itself is to be left. */
    fun back(): Boolean {
        val here = _ui.value.place
        if (here !is FacePlace.Filming && here !is FacePlace.NoCamera) return false
        filming?.cancel()
        dropFilm()
        stand(FacePlace.Standing)
        return true
    }

    /** «بعداً»: Home does not offer it for a while. The page goes with the same tap, and the mark is written all the same. */
    fun later() {
        viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) { withContext(NonCancellable) { own.later() } }
    }

    override fun onCleared() = films.forget()

    private suspend fun standAgain() {
        dropTicket()
        // Heard here and not only as it goes round: the page changes to what is true, in one step.
        runCatchingUnlessCancelled { own.read() }.onSuccess { heard(it) }
        stand(FacePlace.Standing)
    }

    /** There is no face check any more, by the server's word or the panel's: what goes on stops, and nothing of it stays. */
    fun close() {
        filming?.cancel()
        sending?.cancel()
        dropFilm()
        dropTicket()
        stand(FacePlace.Closed)
    }

    private fun stand(place: FacePlace) {
        notes.filming = false
        _ui.update { it.copy(place = place, trouble = null, underWay = underWay()) }
    }

    private fun dropFilm() {
        notes.film = null
        films.forget()
    }

    private fun dropTicket() {
        ticket = null
    }

    private fun troubleOf(e: Throwable): FaceTrouble = when {
        e is ApiError.Network -> FaceTrouble.Offline
        (e as? ApiError)?.code == ProblemCodes.RATE_LIMITED -> FaceTrouble.TooFast
        else -> FaceTrouble.Busy
    }

    companion object {
        /**
         * The film's bits a second: what the server's team sees well enough,
         * less when a longer film would outgrow what it takes, and less again
         * once one did ([light]).
         */
        fun bitRate(seconds: Int, light: Boolean): Int {
            val whole = seconds * PROMPTS + TAIL_MS / 1_000f
            val fits = VerificationUpload.MAX_BYTES * 8 * ROOM / whole
            return (minOf(USUAL_BITS, fits) * if (light) LIGHTER else 1f).toInt()
        }

        /** The movements one check asks for. */
        private const val PROMPTS = 2
        private const val USUAL_BITS = 1_500_000f
        private const val LIGHTER = 2f / 3f

        /** An encoder does not hold its rate to the bit. */
        private const val ROOM = 0.75f
        const val COUNT_FROM = 3
        const val COUNT_MS = 1_000L

        /** The film goes on a moment after the last movement, so its end is not cut off. */
        const val TAIL_MS = 700L

        /** What a camera may take to start and to close its file, on top of the film. */
        const val PATIENCE_MS = 6_000L

        /** A refusal faster than this is not a person's: the question was never on the screen. */
        const val NOT_SHOWN_MS = 350L
        private val DAY: Duration = Duration.ofHours(24)
    }
}

/** The movements of a check that was begun, and until when (this phone's time) their film may be sent. */
internal data class HeldTicket(val checkId: Id, val prompts: List<VerificationPrompt>, val until: Long) {
    /** Whether there is still time to film and send. */
    fun lives(clock: Clock): Boolean = clock.nowMillis() < until - ENOUGH_MS

    companion object {
        private val ENOUGH_MS = Duration.ofMinutes(1).toMillis()
        private val SOONEST = Duration.ofMinutes(1)
        private val LATEST = Duration.ofMinutes(70)
        private val USUAL = Duration.ofMinutes(55)

        /**
         * The server's hour told by this phone's clock. A phone whose clock
         * is wrong would find a new ticket already over, or good for days:
         * then it is taken to live for a little less than its hour.
         */
        fun of(ticket: VerificationTicket, clock: Clock): HeldTicket {
            val now = clock.now()
            val left = Duration.between(now, ticket.expiresAt)
            val lives = if (left > SOONEST && left < LATEST) left else USUAL
            return HeldTicket(ticket.checkId, ticket.prompts, now.plus(lives).toEpochMilli())
        }
    }
}

/** What of the page outlives its process. Nothing of it says who the person is. */
internal class FaceNotes(private val saved: SavedStateHandle) {
    var ticket: HeldTicket?
        get() {
            val check = saved.get<String>(CHECK) ?: return null
            val prompts = saved.get<ArrayList<String>>(PROMPTS).orEmpty().map { wire -> VerificationPrompt.entries.firstOrNull { it.wire == wire } ?: VerificationPrompt.Unknown }
            return HeldTicket(check, prompts, saved.get<Long>(UNTIL) ?: 0L)
        }
        set(value) {
            saved[CHECK] = value?.checkId
            saved[PROMPTS] = value?.let { held -> ArrayList(held.prompts.map { it.wire }) }
            saved[UNTIL] = value?.until
        }

    /** The film's name in its folder, once there is one to send. */
    var film: String? by Saved(saved, "face.film", null)

    /** In front of the camera. */
    var filming: Boolean by Saved(saved, "face.filming", false)

    /** The last film was too heavy. */
    var light: Boolean by Saved(saved, "face.light", false)

    private companion object {
        const val CHECK = "face.check"
        const val PROMPTS = "face.prompts"
        const val UNTIL = "face.until"
    }
}

/** One value of [saved], under [name]. */
private class Saved<T>(private val saved: SavedStateHandle, private val name: String, private val none: T) {
    operator fun getValue(owner: Any?, property: kotlin.reflect.KProperty<*>): T = saved.get<T>(name) ?: none

    operator fun setValue(owner: Any?, property: kotlin.reflect.KProperty<*>, value: T) {
        saved[name] = value
    }
}
