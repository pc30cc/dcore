package app.core.feature.onboarding

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.brand.Market
import app.core.common.Clock
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.auth.AuthGate
import app.core.feature.auth.GateNotice
import app.core.feature.auth.Root
import app.core.feature.legal.LegalAcceptance
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.model.AccountLocation
import app.core.model.AccountStatus
import app.core.model.AuthUser
import app.core.model.City
import app.core.model.Config
import app.core.model.ConsentKind
import app.core.model.EXPLICIT_CONSENT_VERSION
import app.core.model.FieldDef
import app.core.model.Gender
import app.core.model.Intention
import app.core.model.LegalVersions
import app.core.model.LocationSource
import app.core.model.LocationUpdate
import app.core.model.Me
import app.core.model.NotificationPrefsPatch
import app.core.model.OnboardingCodes
import app.core.model.OwnProfile
import app.core.model.PreferencesPatch
import app.core.model.ProblemCodes
import app.core.model.ProfilePatch
import app.core.model.PromptEdit
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.components.keepTyped
import java.time.LocalDate
import java.time.Period
import java.time.ZoneId
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable

/** What went wrong with a step, in the terms the step shows. */
sealed interface StepError {
    data object Offline : StepError
    data object TextRefused : StepError

    /** Refused for contact details (a number, an e-mail, a link or a handle). */
    data object ContactRefused : StepError
    data object Invalid : StepError
    data class RateLimited(val seconds: Long?) : StepError

    /** The server says something required is still missing. */
    data object Incomplete : StepError

    /** Sign-up is not open in the person's country (where their location puts them). */
    data object CountryClosed : StepError
    data object Failed : StepError
}

/** A prompt the person picked and what they wrote. */
@Serializable
data class PromptAnswer(val promptId: Int, val answer: String)

/** An answer to a catalogue field: one of the four, by the field's kind. */
@Serializable
data class FieldAnswer(val option: Int? = null, val options: Set<Int> = emptySet(), val number: Int? = null, val text: String = "") {
    fun isEmpty(): Boolean = option == null && options.isEmpty() && number == null && text.isBlank()
}

/** Where the location step is. */
sealed interface LocationPhase {
    data object Idle : LocationPhase
    data object Locating : LocationPhase

    /** The phone could not tell (no provider, no fix in time): the city list is the way. */
    data object Unavailable : LocationPhase

    /** The phone is outside the one country the app is for (somebody abroad): the list of its cities is the way. */
    data object Outside : LocationPhase
    data object Saving : LocationPhase
    data class Set(val city: City?, val country: String?) : LocationPhase
}

data class OnboardingUiState(
    val loading: Boolean = true,
    /** The account could not be read: [StepError.Offline] or [StepError.Failed], with a retry. */
    val loadError: StepError? = null,
    /** The step in front; null while the account is read, and while sign-up is finished after a guest's step. */
    val step: SignUpStop? = null,
    val position: Int = 0,
    val count: Int = 0,
    val canGoBack: Boolean = false,
    val busy: Boolean = false,
    val error: StepError? = null,
    /** Sign-up is being finished (the last step's answer is in). */
    val finishing: Boolean = false,
    /** Sign-up is finished on the server: the done screen, until the person moves on ([OnboardingViewModel.leave]). */
    val done: AuthUser? = null,

    val name: String = "",
    val birthDate: LocalDate? = null,
    val gender: Gender? = null,
    val interestedIn: Set<Gender> = emptySet(),
    val intention: Intention? = null,
    val prompts: List<PromptAnswer> = emptyList(),
    val fields: Map<Int, FieldAnswer> = emptyMap(),
    val location: LocationPhase = LocationPhase.Idle,
    val cityQuery: String = "",
    val cityResults: List<City> = emptyList(),
    val citySearching: Boolean = false,

    val config: Config? = null,
    val legalVersions: LegalVersions = LegalVersions(),
) {
    /** Age on the birth date as entered, today. */
    fun age(today: LocalDate): Int? = birthDate?.let { Period.between(it, today).years }
}

/**
 * Sign-up, step by step, carried on from wherever the server's account says
 * (another phone included): [OnboardingPlan] picks the step from `GET /v1/me`,
 * and every step writes its answer together with the step reached
 * (`onboardingStep`). What is typed or chosen and not sent yet is kept on
 * this phone with the step it belongs to ([SignUpDrafts]), so somebody who
 * leaves in the middle finds it as they left it. The last step finishes
 * sign-up; the server then moves the account to `active` (or
 * `pending_review`), and [AuthGate] moves the app.
 */
class OnboardingViewModel(
    private val api: ServerApi,
    private val gate: AuthGate,
    private val legal: LegalAcceptance,
    private val clock: Clock,
    private val diag: Diag,
    private val drafts: SignUpDrafts,
    private val config: () -> Config?,
    uploader: PhotoUploader,
    photoCache: LocalPhotoCache,
    /** Android 13+ and the notification permission not granted yet. */
    private val notificationsAskable: () -> Boolean,
    private val zone: () -> ZoneId = { ZoneId.systemDefault() },
    /** Reads `GET /v1/config` again (a field the panel made required since the copy in [config] was read). */
    private val refreshConfig: suspend () -> Unit = {},
    /** The steps from other parts of the app that are on ([guestsAre] tells of a change). */
    private var guests: List<GuestStop> = emptyList(),
    /** Where the pictures' copies on this phone are read and removed. */
    io: CoroutineContext = Dispatchers.IO,
    private val market: Market = Market.ofBuild,
) : ViewModel() {

    private val _state = MutableStateFlow(OnboardingUiState())
    val state: StateFlow<OnboardingUiState> = _state.asStateFlow()

    val photos = PhotosController(
        api = api,
        uploader = uploader,
        cache = photoCache,
        scope = viewModelScope,
        diag = diag,
        onProfile = ::profileChanged,
        onChanged = { changedHere() },
        io = io,
    )

    private var me: Me? = null
    private var storedStep = 0
    private var privacyAccepted = false
    private var guestsPassed = emptySet<String>()

    /** What was left on this phone has been taken up: from then on this model is the one that knows. */
    private var draftTaken = false
    private var poll: Job? = null
    private var citySearch: Job? = null

    // Declared before `init`: initialisers run in order, and a later `= null` would drop the job load() starts.
    /** The account read on its way: the opening load, a resume, an upload's follow-up, a poll turn. */
    private var reading: Job? = null

    /** An upload or a delete finished while [reading] was out: its answer may predate that, so it reads once more. */
    private var readAgain = false

    /** Writes the draft while there is something to keep ([keepDraft]). */
    private val keeper: Job

    init {
        keeper = keepDraft()
        load()
    }

    fun today(): LocalDate = clock.now().atZone(zone()).toLocalDate()

    // MARK: - Loading and the plan

    fun load() {
        _state.update { it.copy(loading = me == null, loadError = null) }
        // Whatever made this load necessary came after a read already out: that one is dropped.
        reading?.cancel()
        readAccount(initial = true, quiet = false)
    }

    /** Reads the account again (back in front, a change on another phone); a read already out answers for it. */
    fun refresh(quiet: Boolean = false) {
        // Finished: the done screen stays until the person moves on.
        if (_state.value.done != null) return
        if (reading?.isActive == true) return
        readAccount(initial = false, quiet = quiet)
    }

    /**
     * After an upload or a delete: a read already out was sent before it, so
     * one more follows that one. A photo now waiting for the server is watched
     * from here too, whether or not those reads get through.
     */
    private fun changedHere() {
        if (_state.value.done != null) return
        if (reading?.isActive == true) readAgain = true else readAccount(initial = false, quiet = true)
        watchProcessing()
    }

    /**
     * The one GET /v1/me of this screen at a time. [initial] adopts the answer
     * as the start of the plan and shows the retry on failure; otherwise only a
     * changed answer is adopted. A write noted in [readAgain] meanwhile is read
     * once more before the job ends, also when the read out failed: each
     * write gets a read sent after it, and only a write starts another turn.
     */
    private fun readAccount(initial: Boolean, quiet: Boolean): Job {
        val job = viewModelScope.launch(start = CoroutineStart.LAZY) {
            if (initial) {
                val versions = config()?.legal?.versions ?: LegalVersions()
                privacyAccepted = runCatchingUnlessCancelled { legal.acceptedCurrent(versions) }.getOrNull() != null
            }
            // The opening read's role passes to the next turn until one gets through.
            var first = initial
            do {
                readAgain = false
                val read = runCatchingUnlessCancelled { api.me() }
                val opening = first
                // The first answer there is starts the plan, also when the opening read found no network and a resume brings it.
                val adoptAsFirst = opening || me == null
                read.onSuccess { fetched ->
                    // What a step says stays until the person does something about it; only «no network» is over with any answer.
                    _state.update { if (it.error == StepError.Offline) it.copy(error = null) else it }
                    if (adoptAsFirst || fetched.changed) adopt(fetched.value, initial = adoptAsFirst, takeDraft(fetched.value))
                }.onFailure { e ->
                    if (opening) {
                        _state.update { it.copy(loading = false, loadError = if (e is ApiError.Network) StepError.Offline else StepError.Failed) }
                    } else if (!quiet) {
                        diag.info(AREA, "refresh failed: ${e.javaClass.simpleName}")
                    }
                }
                if (read.isSuccess) first = false
            } while (readAgain && _state.value.done == null)
        }
        // Named before it runs: on Main.immediate the body would otherwise run up to its first suspension first.
        reading = job
        job.start()
        return job
    }

    private fun facts(): OnboardingFacts {
        val account = me ?: return emptyFacts()
        return OnboardingFacts.from(account.copy(onboardingStep = maxOf(account.onboardingStep, storedStep)), config(), privacyAccepted, notificationsAskable())
            .copy(guests = guests, guestsPassed = guestsPassed)
    }

    private fun emptyFacts() = OnboardingFacts(0, "", false, Gender.Unknown, emptyList(), null, 0, 2, false, false, true, privacyAccepted, notificationsAskable(), false, false)

    /** What [account] left here unsent, the first time only. */
    private suspend fun takeDraft(account: Me): SignUpDraft? {
        if (draftTaken) return null
        draftTaken = true
        return runCatchingUnlessCancelled { drafts.of(account.id) }.getOrNull()
    }

    private suspend fun adopt(fresh: Me, initial: Boolean, draft: SignUpDraft?) {
        // Finished: the done screen stays until the person moves on (a late read never moves the app under it).
        if (_state.value.done != null) return
        me = fresh
        storedStep = maxOf(storedStep, fresh.onboardingStep, draft?.passed ?: 0)
        guestsPassed = guestsPassed + draft?.guestsPassed.orEmpty()
        if (fresh.status != AccountStatus.Onboarding && fresh.status != AccountStatus.Unknown) {
            // Finished elsewhere, or the account's state changed: the gate moves the app.
            forgetDraft()
            gate.accountChanged(AuthUser(fresh.id, fresh.status, fresh.onboardingStep))
            return
        }
        val cfg = config()
        val limits = cfg?.limits
        photos.limits(min = limits?.photosMin ?: 2, max = limits?.photosMax ?: 9)
        photos.sync(fresh.profile?.photos.orEmpty())
        draft?.photos?.let(photos::carryOn)
        val profile = fresh.profile
        _state.update { s ->
            s.copy(
                loading = false,
                loadError = null,
                config = cfg,
                legalVersions = cfg?.legal?.versions ?: LegalVersions(),
                // Drafts start from the server's answers, once; typing is never overwritten by a refresh.
                name = if (initial || s.name.isEmpty()) profile?.name.orEmpty() else s.name,
                birthDate = profile?.birthDate ?: s.birthDate,
                gender = profile?.gender?.takeIf { it != Gender.Unknown } ?: s.gender,
                interestedIn = if (initial) fresh.interests() else s.interestedIn,
                intention = if (initial) profile?.intention?.takeIf { it != Intention.Unknown } else s.intention ?: profile?.intention,
                prompts = if (initial) profile.promptAnswers() else s.prompts,
                fields = if (initial) profile.fieldAnswers() else s.fields,
                location = when {
                    s.location is LocationPhase.Set || fresh.location?.city != null -> LocationPhase.Set(fresh.location?.city, fresh.location?.country)
                    else -> s.location
                },
            ).with(draft)
        }
        if (initial || _state.value.step == null) goTo(draft?.let(::leftAt) ?: OnboardingPlan.resume(facts()))
        else placeProgress(_state.value.step)
        watchProcessing()
    }

    private fun goTo(step: SignUpStop?) {
        // Everything is there: the finish was not recorded (an app closed at the last moment), or a guest was the last to ask.
        if (step == null) finish() else placeProgress(step)
    }

    private fun placeProgress(step: SignUpStop?) {
        step ?: return
        val f = facts()
        val (position, count) = OnboardingPlan.progress(step, f)
        _state.update {
            it.copy(step = step, position = position, count = count, canGoBack = OnboardingPlan.previous(step, f) != null, error = it.error.takeIf { _ -> it.step == step })
        }
    }

    fun back(): Boolean {
        val step = _state.value.step ?: return false
        if (_state.value.busy) return true
        val previous = OnboardingPlan.previous(step, facts()) ?: return false
        goTo(previous)
        return true
    }

    private fun advance(from: OnboardingStep) {
        storedStep = maxOf(storedStep, from.passedCode)
        goTo(OnboardingPlan.next(from, facts()))
    }

    // MARK: - What was left on this phone

    /** The person's own last word over the server's answers; what is set once is the server's when it has it. */
    private fun OnboardingUiState.with(draft: SignUpDraft?): OnboardingUiState = if (draft == null) this else copy(
        name = draft.name ?: name,
        birthDate = birthDate ?: draft.birthDate?.let { runCatching { LocalDate.parse(it) }.getOrNull() },
        gender = gender ?: draft.gender?.takeIf { it != Gender.Unknown },
        interestedIn = draft.interestedIn?.minus(Gender.Unknown) ?: interestedIn,
        intention = draft.intention?.takeIf { it != Intention.Unknown } ?: intention,
        prompts = draft.prompts ?: prompts,
        fields = draft.fields ?: fields,
    )

    /** The step the person left from, where they can carry on right there; null leaves it to the plan. */
    private fun leftAt(draft: SignUpDraft): SignUpStop? {
        val stop = guests.firstOrNull { it.id == draft.guest } ?: OnboardingStep.entries.firstOrNull { it.name == draft.step } ?: return null
        // The birth date waits here for the gender: the two go to the server together.
        val kept = if (_state.value.birthDate != null) setOf(OnboardingStep.BirthDate) else emptySet()
        return stop.takeIf { OnboardingPlan.canStandAt(it, facts(), kept) }
    }

    /** What the server has not heard of [state], with the step in front. */
    private fun draftOf(state: OnboardingUiState, account: Me): SignUpDraft {
        val profile = account.profile
        return SignUpDraft(
            account = account.id,
            step = (state.step as? OnboardingStep)?.name,
            guest = (state.step as? GuestStop)?.id,
            passed = storedStep,
            guestsPassed = guestsPassed,
            name = state.name.takeIf { it != profile?.name.orEmpty() },
            birthDate = state.birthDate?.takeIf { profile?.birthDate == null }?.toString(),
            gender = state.gender?.takeIf { (profile?.gender ?: Gender.Unknown) == Gender.Unknown },
            interestedIn = state.interestedIn.takeIf { it != account.interests() },
            intention = state.intention?.takeIf { it != profile?.intention },
            prompts = state.prompts.takeIf { it != profile.promptAnswers() },
            fields = state.fields.takeIf { it != profile.fieldAnswers() },
            photos = photos.waiting(),
        )
    }

    /** Keeps the draft from here on, a moment behind the typing; gone once sign-up is finished. */
    private fun keepDraft() = viewModelScope.launch {
        val drafted = combine(state, photos.state) { s, _ -> me?.takeIf { !s.loading }?.let { draftOf(s, it) } to (s.done != null) }
        drafted.distinctUntilChanged().collectLatest { (draft, done) ->
            if (done) {
                forgetEverything()
            } else if (draft != null) {
                delay(DRAFT_WAIT_MS)
                runCatchingUnlessCancelled { drafts.keep(draft) }
            }
        }
    }

    /** The app is leaving the screen, maybe for good: what was typed a moment ago is kept now. */
    fun keepNow() {
        val s = _state.value
        val account = me?.takeIf { keeper.isActive && !s.loading && s.done == null } ?: return
        viewModelScope.launch { runCatchingUnlessCancelled { drafts.keep(draftOf(s, account)) } }
    }

    /** Sign-up is over for this account: nothing of it stays here, also when the screen (and this model) goes at once. */
    private suspend fun forgetDraft() {
        keeper.cancel()
        withContext(NonCancellable) { forgetEverything() }
    }

    /** What was typed, and the copies of pictures that were still to be sent. */
    private suspend fun forgetEverything() {
        runCatchingUnlessCancelled { drafts.forget() }
        photos.forgetCopies()
    }

    // MARK: - Steps from other parts of the app

    /** The guests' steps that are on now: one switched off while it is in front lets the person go on. */
    fun guestsAre(now: List<GuestStop>) {
        if (now == guests) return
        guests = now
        val front = _state.value.step ?: return
        if (front is GuestStop && front !in now) leaveGuest(front) else placeProgress(front)
    }

    /** The guest in front has its answer, or was passed over: it does not ask again, and the way goes on. */
    fun guestDone(id: String) {
        val guest = _state.value.step as? GuestStop ?: return
        if (guest.id != id) return
        guestsPassed = guestsPassed + id
        leaveGuest(guest)
    }

    /** On from [guest]. After the last step its page has nothing more to say: sign-up finishes behind the way itself. */
    private fun leaveGuest(guest: GuestStop) {
        val next = OnboardingPlan.next(guest, facts())
        if (next == null) _state.update { it.copy(step = null) }
        goTo(next)
    }

    /** The guest that asks once every step of sign-up's own is done, or null. */
    private fun lastGuest(): GuestStop? = facts().let { f -> f.guests.firstOrNull { it.before == null && !OnboardingPlan.isDone(it, f) } }

    /** Runs [block] for a step with the busy flag and the error mapping; [then] on success. */
    private fun submit(block: suspend () -> Unit, then: () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            val result = runCatchingUnlessCancelled { block() }
            _state.update { it.copy(busy = false) }
            result.onSuccess { then() }.onFailure { e -> failed(e) }
        }
    }

    private suspend fun failed(e: Throwable) {
        val error = when {
            e is ApiError.Network -> StepError.Offline
            e is ApiError.Http && e.code == ProblemCodes.UNDER_AGE -> {
                forgetDraft()
                gate.ended(GateNotice.AccountClosed)
                return
            }
            e is ApiError.Http && e.problem.refusesContact -> StepError.ContactRefused
            e is ApiError.Http && e.code == ProblemCodes.TEXT_REFUSED -> StepError.TextRefused
            e is ApiError.Http && e.code == ProblemCodes.COUNTRY_NOT_SUPPORTED -> StepError.CountryClosed
            e is ApiError.Http && e.code == ProblemCodes.RATE_LIMITED -> StepError.RateLimited(e.problem.retryAfterSeconds)
            e is ApiError.Http && (e.code == ProblemCodes.ALREADY_SET || e.code == ProblemCodes.CONSENT_REQUIRED) -> {
                // Another phone moved on, or the texts changed: read the account again and resume from there.
                if (e.code == ProblemCodes.CONSENT_REQUIRED) privacyAccepted = false
                me = null
                load()
                return
            }
            e is ApiError.Http && (e.code == ProblemCodes.FIELD_INVALID || e.code == ProblemCodes.VALIDATION_FAILED || e.status == 422) -> StepError.Invalid
            e is ApiError.Unauthorized -> return
            else -> StepError.Failed
        }
        _state.update { it.copy(error = error) }
    }

    fun dismissError() = _state.update { it.copy(error = null) }

    private fun profileChanged(profile: OwnProfile) {
        me = me?.copy(profile = profile)
        photos.sync(profile.photos)
    }

    private suspend fun writeStep(code: Int, patch: ProfilePatch = ProfilePatch()) {
        val profile = api.updateProfile(patch.copy(onboardingStep = maxOf(storedStep, code)))
        profileChanged(profile)
        storedStep = maxOf(storedStep, code)
    }

    // MARK: - Privacy (a sign-up carried on from another phone)

    fun acceptPrivacy() {
        val versions = _state.value.legalVersions
        submit({
            legal.accept(versions)
            // After the basics the server holds the record: a raised version is accepted there.
            if (me?.profile?.birthDate != null) {
                api.setConsent(ConsentKind.Terms, versions.terms, accepted = true)
                api.setConsent(ConsentKind.Privacy, versions.privacy, accepted = true)
                me = me?.copy(consentsDue = me?.consentsDue.orEmpty() - ConsentKind.Terms - ConsentKind.Privacy)
            }
        }) {
            privacyAccepted = true
            goTo(OnboardingPlan.next(OnboardingStep.Privacy, facts()))
        }
    }

    // MARK: - Name

    fun nameChanged(value: String) = _state.update { it.copy(name = keepTyped(value, it.name, NAME_MAX), error = null) }

    /** A first name: letters (any script), spaces, hyphens and apostrophes, no digits or contact details. */
    fun nameValid(name: String = _state.value.name): Boolean {
        val trimmed = name.trim()
        return trimmed.length in 1..NAME_ACCEPTED && trimmed.none { it.isDigit() || it == '@' || it == '/' || it == ':' } && trimmed.any { it.isLetter() }
    }

    fun submitName() {
        val name = _state.value.name.trim().replace(Regex("\\s+"), " ")
        if (!nameValid(name)) return
        submit({ writeStep(OnboardingStep.Name.passedCode, ProfilePatch(displayName = name)) }) { advance(OnboardingStep.Name) }
    }

    // MARK: - Birth date and gender (the basics, sent once)

    fun birthDateChanged(date: LocalDate?) = _state.update { it.copy(birthDate = date, error = null) }

    /** The birth date is kept here until the gender is picked: the basics go together, once. */
    fun submitBirthDate() {
        if (_state.value.birthDate == null) return
        advance(OnboardingStep.BirthDate)
    }

    fun genderChanged(gender: Gender) = _state.update { it.copy(gender = gender, error = null) }

    fun submitBasics() {
        val s = _state.value
        val birth = s.birthDate ?: return goTo(OnboardingStep.BirthDate)
        val gender = s.gender ?: return
        submit({
            val consents = legal.acceptedCurrent(s.legalVersions) ?: legal.accepted()
                ?: throw ApiError.Http(403, app.core.model.Problem.of(403, ProblemCodes.CONSENT_REQUIRED))
            val profile = api.setBasics(birth, gender, consents)
            profileChanged(profile)
            // The notice went along: from here on its acceptance is the server's record.
            me = me?.copy(consentsDue = me?.consentsDue.orEmpty() - ConsentKind.Terms - ConsentKind.Privacy)
            writeStep(OnboardingStep.Gender.passedCode)
        }) { advance(OnboardingStep.Gender) }
    }

    // MARK: - Interested in

    fun interestChosen(genders: Set<Gender>) = _state.update { it.copy(interestedIn = genders, error = null) }

    fun submitInterests() {
        val chosen = _state.value.interestedIn.toList()
        if (chosen.isEmpty()) return
        submit({
            // Matching on gender is an explicit consent of its own; the person gives it by continuing here.
            api.setConsent(ConsentKind.GenderMatching, EXPLICIT_CONSENT_VERSION, accepted = true)
            val prefs = api.updatePreferences(PreferencesPatch(interestedIn = chosen))
            me = me?.copy(preferences = prefs)
            writeStep(OnboardingStep.InterestedIn.passedCode)
        }) { advance(OnboardingStep.InterestedIn) }
    }

    // MARK: - Intention

    fun intentionChanged(intention: Intention) = _state.update { it.copy(intention = intention, error = null) }

    fun submitIntention() {
        val intention = _state.value.intention ?: return
        submit({ writeStep(OnboardingStep.Intention.passedCode, ProfilePatch(intention = intention)) }) { advance(OnboardingStep.Intention) }
    }

    // MARK: - Photos

    fun submitPhotos() {
        if (!photos.state.value.enough) return
        submit({ writeStep(OnboardingStep.Photos.passedCode) }) { advance(OnboardingStep.Photos) }
    }

    /** While the server decides on a photo, ask again with a growing wait (2 s up to 15 s), for at most 3 minutes. */
    private fun watchProcessing() {
        if (!photos.state.value.processing) {
            poll?.cancel()
            poll = null
            return
        }
        if (poll?.isActive == true) return
        poll = viewModelScope.launch {
            var wait = POLL_FIRST_MS
            val until = clock.nowMillis() + POLL_FOR_MS
            while (photos.state.value.processing && clock.nowMillis() < until) {
                delay(wait)
                // A read already out (a resume) answers for this turn.
                (reading?.takeIf { it.isActive } ?: readAccount(initial = false, quiet = true)).join()
                wait = (wait * 3 / 2).coerceAtMost(POLL_MAX_MS)
            }
        }
    }

    // MARK: - Prompts

    fun promptAdded(promptId: Int) = _state.update {
        val max = it.config?.limits?.promptsMax ?: 3
        if (it.prompts.size >= max || it.prompts.any { p -> p.promptId == promptId }) it
        else it.copy(prompts = it.prompts + PromptAnswer(promptId, ""))
    }

    fun promptAnswered(promptId: Int, answer: String) = _state.update {
        it.copy(prompts = it.prompts.map { p -> if (p.promptId == promptId) p.copy(answer = keepTyped(answer, p.answer, PROMPT_MAX)) else p }, error = null)
    }

    fun promptRemoved(promptId: Int) = _state.update { it.copy(prompts = it.prompts.filterNot { p -> p.promptId == promptId }) }

    /** «عوض کن»: [promptId]'s place (and its answer) goes to the question [to]. */
    fun promptReplaced(promptId: Int, to: Int) = _state.update {
        if (promptId == to || it.prompts.any { p -> p.promptId == to }) it
        else it.copy(prompts = it.prompts.map { p -> if (p.promptId == promptId) p.copy(promptId = to) else p })
    }

    fun submitPrompts(skip: Boolean = false) {
        val answered = if (skip) emptyList() else _state.value.prompts.filter { it.answer.isNotBlank() }
        val previous = me?.profile?.prompts.orEmpty()
        val edits = answered.mapIndexed { index, p -> PromptEdit(index, p.promptId, p.answer.trim()) } +
            // Positions the person emptied: named with the prompt that was there, answer null.
            previous.filter { (it.position ?: -1) >= answered.size }.distinctBy { it.position }.map { PromptEdit(it.position!!, it.promptId, null) }
        submit({
            writeStep(OnboardingStep.Prompts.passedCode, if (skip || edits.isEmpty()) ProfilePatch() else ProfilePatch(prompts = edits))
        }) { advance(OnboardingStep.Prompts) }
    }

    // MARK: - Fields

    fun fieldChanged(fieldId: Int, answer: FieldAnswer) = _state.update { it.copy(fields = it.fields + (fieldId to answer), error = null) }

    /** Catalogue fields sign-up offers, required ones first. */
    fun offeredFields(): List<FieldDef> = config()?.catalog?.fields.orEmpty().filter { it.offeredInOnboarding() }.sortedByDescending { it.required }

    /** Every required field answered, and no multiple choice past its limit. */
    fun fieldsComplete(): Boolean {
        val answers = _state.value.fields
        val fields = offeredFields()
        return fields.filter { it.required }.all { answers[it.id]?.isEmpty() == false } &&
            fields.all { f -> answers[f.id]?.let(f::withinLimit) ?: true }
    }

    fun submitFields(skip: Boolean = false) {
        if (!skip && !fieldsComplete()) return
        val defs = offeredFields().associateBy { it.id }
        // What the server already holds is not sent again (an answer holding an option no longer on offer stays).
        val stored = me?.profile.fieldAnswers()
        val edits = if (skip) emptyList() else _state.value.fields.filterKeys { it in defs }
            .filter { (id, a) -> stored[id] != a && !(a.isEmpty() && id !in stored) }
            .mapNotNull { (id, a) -> defs.getValue(id).editFor(a) }
        submit({ writeStep(OnboardingStep.Fields.passedCode, if (edits.isEmpty()) ProfilePatch() else ProfilePatch(fields = edits)) }) {
            advance(OnboardingStep.Fields)
        }
    }

    // MARK: - Location

    fun locating() = _state.update { it.copy(location = LocationPhase.Locating, error = null) }

    fun locationUnavailable() = _state.update { it.copy(location = LocationPhase.Unavailable) }

    /**
     * The phone's position from [find], asked by the step on screen and run
     * in its scope. Cancelled with it before an answer (back, or the activity
     * recreated), the step gives its button back: this model outlives the
     * screen, and nothing else would take [LocationPhase.Locating] away.
     */
    suspend fun locate(find: suspend () -> CoarseFix?) {
        locating()
        val fix = try {
            find()
        } catch (e: CancellationException) {
            _state.update { if (it.location == LocationPhase.Locating) it.copy(location = LocationPhase.Idle) else it }
            throw e
        }
        if (fix == null) locationUnavailable() else located(fix.lat, fix.lng, fix.accuracyM, fix.fromGps)
    }

    /** A position from the phone (coarse): the server keeps only its cell and answers with the city. */
    fun located(lat: Double, lng: Double, accuracyM: Int?, fromGps: Boolean) =
        saveLocation(LocationUpdate(lat = lat, lng = lng, accuracyM = accuracyM, source = if (fromGps) LocationSource.Gps else LocationSource.Network))

    fun cityPicked(city: City) = saveLocation(LocationUpdate(source = LocationSource.City, cityId = city.id))

    private fun saveLocation(update: LocationUpdate) {
        if (_state.value.busy) return
        val before = _state.value.location
        _state.update { it.copy(location = LocationPhase.Saving, busy = true, error = null) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.updateLocation(update) }
                .onSuccess { result ->
                    me = me?.copy(location = (me?.location ?: AccountLocation()).copy(city = result.city, country = result.country))
                    _state.update {
                        it.copy(busy = false, location = LocationPhase.Set(result.city, result.country), cityQuery = "", cityResults = emptyList())
                    }
                    // The area is the whole step: on to the next one.
                    submitLocation()
                }
                .onFailure { e ->
                    // A refusal puts the step back where it was (a device fix that failed: the city list). A fix the
                    // server placed in a country closed to sign-up was found: the step says so, no city list opens.
                    // An app for one country says nothing of countries: its own cities are offered instead.
                    val closed = e is ApiError.Http && e.code == ProblemCodes.COUNTRY_NOT_SUPPORTED
                    val back = when {
                        before != LocationPhase.Locating -> before
                        !closed -> LocationPhase.Unavailable
                        market.only != null -> LocationPhase.Outside
                        else -> LocationPhase.Idle
                    }
                    _state.update { it.copy(busy = false, location = back) }
                    if (back != LocationPhase.Outside) failed(e)
                }
        }
    }

    fun cityQueryChanged(query: String) {
        _state.update { it.copy(cityQuery = query) }
        citySearch?.cancel()
        val q = query.trim()
        if (q.length < 2) {
            _state.update { it.copy(cityResults = emptyList(), citySearching = false) }
            return
        }
        citySearch = viewModelScope.launch {
            delay(CITY_DEBOUNCE_MS)
            _state.update { it.copy(citySearching = true) }
            val found = runCatchingUnlessCancelled { api.cities(q) }
            // What the last search said (no network) goes with the answer to this one.
            val error = found.exceptionOrNull()?.let { if (it is ApiError.Network) StepError.Offline else StepError.Failed }
            _state.update { it.copy(cityResults = found.getOrDefault(emptyList()).take(CITY_RESULTS), citySearching = false, error = error) }
        }
    }

    fun submitLocation() {
        if (_state.value.location !is LocationPhase.Set) return
        submit({ writeStep(OnboardingStep.Location.passedCode) }) { advance(OnboardingStep.Location) }
    }

    // MARK: - Notifications

    /** Asked (granted or not) or skipped: either way the step is passed. */
    fun submitNotifications() {
        submit({ writeStep(OnboardingStep.Notifications.passedCode) }) { advance(OnboardingStep.Notifications) }
    }

    /**
     * «روشن کن» with the two switches: what is switched off is saved on the
     * account first (both kinds of each pair), then [then] asks the phone.
     */
    fun turnOnNotifications(matches: Boolean, messages: Boolean, then: () -> Unit) {
        if (matches && messages) {
            then()
            return
        }
        submit({
            api.updateNotifications(NotificationPrefsPatch(matches = matches, likes = matches, messages = messages, calls = messages))
        }) { then() }
    }

    // MARK: - Guidelines and the finish

    fun acceptGuidelines() {
        val version = _state.value.legalVersions.guidelines
        submit({
            api.setConsent(ConsentKind.Guidelines, version, accepted = true)
            me = me?.copy(consentsDue = me?.consentsDue.orEmpty() - ConsentKind.Guidelines)
        }) {
            storedStep = maxOf(storedStep, OnboardingStep.Guidelines.passedCode)
            lastGuest()?.let(::goTo) ?: finish()
        }
    }

    /** `onboardingStep = DONE`: the server checks the account and moves it out of sign-up. */
    private fun finish() {
        if (_state.value.finishing) return
        _state.update { it.copy(finishing = true, busy = true, error = null) }
        viewModelScope.launch {
            val result = runCatchingUnlessCancelled {
                api.updateProfile(ProfilePatch(onboardingStep = OnboardingCodes.DONE))
                api.me().value
            }
            _state.update { it.copy(busy = false) }
            result.onSuccess { fresh ->
                me = fresh
                if (fresh.status == AccountStatus.Onboarding) {
                    // Accepted, yet not finished: show what the plan still finds missing.
                    photos.sync(fresh.profile?.photos.orEmpty())
                    goTo(OnboardingPlan.resume(facts()) ?: OnboardingStep.Guidelines)
                    _state.update { it.copy(finishing = false, error = StepError.Incomplete) }
                } else {
                    // Nothing more to wait for here: a photo still in review is the app's to follow from now on.
                    poll?.cancel()
                    poll = null
                    _state.update { it.copy(done = AuthUser(fresh.id, fresh.status, fresh.onboardingStep)) }
                }
            }.onFailure { e ->
                _state.update { it.copy(finishing = false) }
                if (e is ApiError.Http && e.status == 422) {
                    // Something required is not on the server (or a field the panel made required since the
                    // configuration here was read): read both again and go there.
                    runCatchingUnlessCancelled { refreshConfig() }
                    runCatchingUnlessCancelled { api.me().value }.onSuccess { me = it; photos.sync(it.profile?.photos.orEmpty()) }
                    goTo(OnboardingPlan.resume(facts()) ?: OnboardingStep.Guidelines)
                    _state.update { it.copy(error = StepError.Incomplete) }
                } else {
                    // The last page says what went wrong, and its button tries again.
                    if (_state.value.step == null) goTo(OnboardingStep.Guidelines)
                    failed(e)
                }
            }
        }
    }

    /**
     * From the done screen into the app: the account's own place, which is
     * the first deck ([toDeck] says so to the navigation), or the review
     * screen while the profile waits for one.
     */
    fun leave(toDeck: () -> Unit = {}) {
        val user = _state.value.done ?: return
        if (Root.of(user) == Root.Main) toDeck()
        gate.signedIn(user)
    }

    /** Sign-up left from its first step (back, then «خروج»). */
    fun signOut() {
        viewModelScope.launch {
            forgetDraft()
            gate.signOut()
        }
    }

    companion object {
        /** What a new name or answer may be typed up to (the design's counters). */
        const val NAME_MAX = 20
        const val PROMPT_MAX = 150
        /** A name the server accepts (`displayName` max 40): one kept from an older, longer limit still goes through. */
        const val NAME_ACCEPTED = 40
        private const val AREA = "Onboarding"
        private const val DRAFT_WAIT_MS = 300L
        private const val POLL_FIRST_MS = 2_000L
        private const val POLL_MAX_MS = 15_000L
        private const val POLL_FOR_MS = 180_000L
        private const val CITY_DEBOUNCE_MS = 300L
        private const val CITY_RESULTS = 20
    }
}

/** Who the account says it wants to meet. */
private fun Me.interests(): Set<Gender> = preferences?.interestedIn.orEmpty().filter { it != Gender.Unknown }.toSet()

/** The answers the server holds, as the answers' step shows them. */
private fun OwnProfile?.promptAnswers(): List<PromptAnswer> =
    this?.prompts.orEmpty().filter { !it.answer.isNullOrBlank() }.sortedBy { it.position ?: 0 }.map { PromptAnswer(it.promptId, it.answer.orEmpty()) }

/** The catalogue fields the server holds an answer for. */
private fun OwnProfile?.fieldAnswers(): Map<Int, FieldAnswer> =
    this?.fields.orEmpty().associate { it.fieldId to FieldAnswer(it.option, it.options.orEmpty().toSet(), it.number, it.text.orEmpty()) }
