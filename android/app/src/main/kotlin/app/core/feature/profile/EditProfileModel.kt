package app.core.feature.profile

import androidx.annotation.StringRes
import androidx.annotation.VisibleForTesting
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.R
import app.core.common.Clock
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.onboarding.FIELD_KINDS
import app.core.feature.onboarding.FieldAnswer
import app.core.feature.onboarding.editFor
import app.core.feature.onboarding.PhotosController
import app.core.feature.onboarding.StepError
import app.core.feature.onboarding.offeredInOnboarding
import app.core.media.VoiceCapture
import app.core.media.VoicePromptUploads
import app.core.media.VoiceTake
import app.core.model.Config
import app.core.model.ConsentKind
import app.core.model.ConsentRecord
import app.core.model.DiscoveryPreferences
import app.core.model.EXPLICIT_CONSENT_VERSION
import app.core.model.FieldDef
import app.core.model.Gender
import app.core.model.Intention
import app.core.model.Me
import app.core.model.OwnPrompt
import app.core.model.OwnProfile
import app.core.model.OwnVideo
import app.core.model.PhotoStatus
import app.core.model.PreferencesPatch
import app.core.model.ProblemCodes
import app.core.model.ProfileLinks
import app.core.model.ProfileLinksConfig
import app.core.model.ProfilePatch
import app.core.model.PromptAudio
import app.core.model.PromptEdit
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the profile editor draws. */
data class EditProfileUi(
    val loading: Boolean = true,
    val profile: OwnProfile? = null,
    val loadError: StepError? = null,
    /** Whom they want to meet: the deck's own rule, no part of the page others see. Empty until read. */
    val meets: Set<Gender> = emptySet(),
    /** A text, a field, a choice or a question on its way to the server. */
    val saving: Boolean = false,
    /**
     * Whether the sensitive-fields consent is in effect (`GET /v1/me/consents`);
     * null until read. Without it a sensitive field asks for it first.
     */
    val sensitiveConsent: Boolean? = null,
)

/**
 * A voice answer being made in its sheet: recording (its length so far and
 * what the microphone [heard], a level for each time it was asked), or a
 * [take] to listen to and save. [tooShort]: the last recording was too short
 * and was thrown away.
 */
data class VoiceDraft(
    val recording: Boolean = false,
    val elapsedMs: Long = 0,
    val heard: List<Float> = emptyList(),
    val take: VoiceTake? = null,
    val tooShort: Boolean = false,
    /** The microphone did not open (in use by a call). */
    val micBusy: Boolean = false,
) {
    /** How loud it is now, 0 to 1. */
    val level: Float get() = heard.lastOrNull() ?: 0f
}

/** The microphone and the way up for voice answers; null where the editor offers none. */
class VoiceAnswers(val capture: VoiceCapture, val uploads: VoicePromptUploads)

/** How a save went: the sheet closes on [Saved], says [Failed.text] and keeps what was written otherwise. */
sealed interface SaveOutcome {
    data object Saved : SaveOutcome

    data class Failed(@param:StringRes val text: Int) : SaveOutcome

    /** Nothing was sent: another save is still out, or there is nothing to save. */
    data object NotSent : SaveOutcome
}

/**
 * The profile editor's work, through the account's own routes: the photos
 * ([photos]: add, remove, reorder, the server's states while it decides;
 * kept by the app in [ownPhotos], so what is on its way finishes after the
 * editor closes), what they look for, the questions, the catalogue's fields,
 * the job and the about text (each `PATCH /v1/me/profile` with only what
 * changed; the answer is the profile as it now is), and whom they want to
 * meet (`PATCH /v1/me/preferences`; [onMeetsChanged] once it is another
 * answer than before: the deck starts again with it). A save answers how it
 * went ([SaveOutcome]: the sheet closes only once saved, and says why and
 * keeps the text otherwise); the profile stays as the server has it. An
 * answer older than the profile already held is ignored. The short video
 * goes up through [video] (app-scoped like the photos); a completed one is
 * drawn at once and read again until the server has decided.
 */
class EditProfileModel(
    private val api: ServerApi,
    private val ownPhotos: OwnPhotos,
    private val clock: Clock,
    private val voice: VoiceAnswers? = null,
    val video: ProfileVideoWork? = null,
    private val onMeetsChanged: () -> Unit = {},
    private val config: () -> Config?,
) : ViewModel() {
    private val _state = MutableStateFlow(EditProfileUi())
    val state: StateFlow<EditProfileUi> = _state.asStateFlow()

    private val _draft = MutableStateFlow(VoiceDraft())

    /** The voice answer being recorded or listened to before it is saved. */
    val draft: StateFlow<VoiceDraft> = _draft.asStateFlow()
    private var draftTicker: Job? = null

    val photos: PhotosController = ownPhotos.controller
    private var poll: Job? = null

    /** How often whom they meet was saved here: an account read that set out before the last one is behind it. */
    private var meetsSaves = 0

    init {
        config()?.limits?.let { photos.limits(it.photosMin, it.photosMax) }
        viewModelScope.launch { ownPhotos.profiles.collect { adopt(it) } }
        viewModelScope.launch { ownPhotos.changed.collect { refresh() } }
        video?.let { work ->
            viewModelScope.launch { work.done.collect(::adoptVideo) }
            viewModelScope.launch { work.removed.collect { dropVideo() } }
        }
        load()
    }

    private fun clearVideo() {
        _state.value.profile?.let { held -> _state.update { it.copy(profile = held.copy(video = null)) } }
    }

    private fun dropVideo() {
        clearVideo()
        refresh()
    }

    /**
     * The editor is in front again: while a photo or the video is still being
     * made ready, the account is read now and the polling starts over (it
     * stops on its own after a few minutes).
     */
    fun resumed() {
        if (!processing()) return
        refresh()
        watchProcessing()
    }

    /** The video the server just took: drawn at once (processing), then read again. */
    private fun adoptVideo(sent: OwnVideo) {
        val held = _state.value.profile ?: return refresh()
        _state.update { it.copy(profile = held.copy(video = sent)) }
        watchProcessing()
        refresh()
    }

    /**
     * `DELETE /v1/me/video`: the video is gone from the profile. It runs in
     * the app's scope ([ProfileVideoWork.delete]): closing the editor while
     * it is on its way does not cancel it.
     */
    suspend fun deleteVideo(): SaveOutcome {
        if (_state.value.saving) return SaveOutcome.NotSent
        _state.update { it.copy(saving = true) }
        return try {
            val work = video
            val sent = work?.delete() ?: runCatchingUnlessCancelled { api.deleteProfileVideo() }
            sent.fold(
                onSuccess = {
                    // With the work, its removal also comes back through [ProfileVideoWork.removed], which reads the account again.
                    if (work == null) dropVideo() else clearVideo()
                    SaveOutcome.Saved
                },
                onFailure = { e -> SaveOutcome.Failed(failureText(e)) },
            )
        } finally {
            _state.update { it.copy(saving = false) }
        }
    }

    /** Prepares a framed picture and adds it, where closing the editor cannot cancel it. */
    suspend fun addPhoto(prepare: suspend () -> ByteArray?): Boolean = ownPhotos.addPrepared(prepare)

    fun load() {
        _state.update { it.copy(loading = it.profile == null, loadError = null) }
        viewModelScope.launch {
            val saves = meetsSaves
            runCatchingUnlessCancelled { api.me().value }
                .onSuccess { me ->
                    adoptMeets(me, saves)
                    me.profile?.let(::adopt) ?: _state.update { it.copy(loading = false, loadError = StepError.Failed) }
                }
                .onFailure { e -> _state.update { it.copy(loading = false, loadError = if (e is ApiError.Network) StepError.Offline else StepError.Failed) } }
        }
        if (sensitiveFields().isNotEmpty()) readConsent()
    }

    private fun readConsent() {
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.consents() }.onSuccess { records -> _state.update { it.copy(sensitiveConsent = records.sensitiveInEffect()) } }
        }
    }

    /** Reads the account again (a photo processed, a change on another phone), and the consent while it is unknown. */
    fun refresh() {
        viewModelScope.launch { readAgain() }
        if (_state.value.sensitiveConsent == null && sensitiveFields().isNotEmpty()) readConsent()
    }

    /** The account as the server has it now, all of it: the server says only once that something is new. */
    private suspend fun readAgain() {
        val saves = meetsSaves
        val fetched = runCatchingUnlessCancelled { api.me() }.getOrNull() ?: return
        if (!fetched.changed && _state.value.profile != null) return
        adoptMeets(fetched.value, saves)
        fetched.value.profile?.let(::adopt)
    }

    /** The fields the editor offers in "About me": the catalogue's, as sign-up offers them, and a country. */
    fun fields(): List<FieldDef> = config()?.catalog?.fields.orEmpty().filter { it.offeredInEditor() }

    /** The special categories (religion, ...), in a group of their own: answered only with the sensitive-fields consent. */
    fun sensitiveFields(): List<FieldDef> = config()?.catalog?.fields.orEmpty().filter { it.offeredAsSensitive() }

    /** Either list's field [id], for its sheet. */
    fun field(id: Int): FieldDef? = fields().firstOrNull { it.id == id } ?: sensitiveFields().firstOrNull { it.id == id }

    /** `PUT /v1/me/consents/sensitive_fields`: the person allows sensitive answers. */
    suspend fun allowSensitive(): SaveOutcome = consent(true)

    /** Withdraws the consent: the server deletes the sensitive answers, and the profile is read again. */
    suspend fun withdrawSensitive(): SaveOutcome = consent(false)

    private suspend fun consent(accepted: Boolean): SaveOutcome = sendOnce({ api.setConsent(ConsentKind.SensitiveFields, EXPLICIT_CONSENT_VERSION, accepted) }) { records ->
        _state.update { it.copy(sensitiveConsent = records.sensitiveInEffect()) }
        if (!accepted) runCatchingUnlessCancelled { api.me().value }.getOrNull()?.profile?.let(::adopt)
    }

    /** What they look for: the first thing on their page. */
    suspend fun saveIntention(intention: Intention): SaveOutcome =
        if (intention == _state.value.profile?.intention) SaveOutcome.Saved else save(ProfilePatch(intention = intention))

    /**
     * Whom they want to meet, as sign-up saves it: matching on gender is a
     * consent of its own, and the person gives it by choosing here.
     */
    suspend fun saveMeets(genders: Set<Gender>): SaveOutcome {
        if (genders.isEmpty()) return SaveOutcome.NotSent
        val before = _state.value.meets
        if (genders == before) return SaveOutcome.Saved
        return sendOnce({
            api.setConsent(ConsentKind.GenderMatching, EXPLICIT_CONSENT_VERSION, accepted = true)
            api.updatePreferences(PreferencesPatch(interestedIn = genders.sortedBy { it.ordinal }))
        }) { saved ->
            meetsSaves++
            _state.update { it.copy(meets = saved.meets()) }
            onMeetsChanged()
        }
    }

    private fun adoptMeets(me: Me, saves: Int) {
        val read = me.preferences?.meets() ?: return
        if (saves == meetsSaves) _state.update { it.copy(meets = read) }
    }

    /** The questions answered in writing, in their order (the ones the editor lists). */
    fun prompts(): List<OwnPrompt> = answered().filter { !it.answer.isNullOrBlank() }

    /** The questions answered with a recording, in their order. */
    fun voicePrompts(): List<OwnPrompt> = answered().filter { it.answer.isNullOrBlank() }

    /** Whether this phone can record a voice answer here. */
    val recordsVoice: Boolean get() = voice != null

    /** Every answered question, written or spoken: what counts toward the limit and holds a position. */
    fun answered(): List<OwnPrompt> = _state.value.profile?.prompts.orEmpty()
        .filter { !it.answer.isNullOrBlank() || it.audioMs != null || it.audioUrl != null }
        .sortedBy { it.position ?: Int.MAX_VALUE }

    fun promptsMax(): Int = config()?.limits?.promptsMax ?: DEFAULT_PROMPTS

    fun aboutMax(): Int = config()?.limits?.aboutMax ?: DEFAULT_ABOUT

    /**
     * Writes [answer] to [promptId]: in place of [replacing] (the question at
     * that position, changed or edited), else at the first free position (a
     * spoken answer holds its position too).
     */
    suspend fun savePrompt(promptId: Int, answer: String, replacing: OwnPrompt? = null): SaveOutcome {
        val text = answer.trim()
        if (text.isEmpty()) return SaveOutcome.NotSent
        val taken = answered().mapNotNull { it.position }.toSet()
        val position = replacing?.position ?: (0 until promptsMax()).firstOrNull { it !in taken } ?: return SaveOutcome.Failed(R.string.settings_save_failed)
        return save(ProfilePatch(prompts = listOf(PromptEdit(position, promptId, text))))
    }

    /** Starts recording a voice answer (a take not saved is thrown away); false when the microphone did not open. */
    fun startVoice(): Boolean {
        val tools = voice ?: return false
        if (tools.capture.recording || _state.value.saving) return false
        dropTake()
        val started = tools.capture.start(onMaxReached = { viewModelScope.launch { stopVoice() } })
        if (!started) {
            _draft.value = VoiceDraft(micBusy = true)
            return false
        }
        _draft.value = VoiceDraft(recording = true)
        draftTicker = viewModelScope.launch {
            while (true) {
                val level = tools.capture.level()
                _draft.update { if (it.recording) it.copy(elapsedMs = tools.capture.elapsedMs(), heard = it.heard + level) else it }
                delay(RECORD_TICK_MS)
            }
        }
        return true
    }

    /** Stops recording and keeps the take to listen to and save (one too short is thrown away and said). */
    fun stopVoice() {
        val tools = voice ?: return
        if (!tools.capture.recording) return
        stopTicker()
        val take = tools.capture.stop()
        _draft.value = if (take != null) VoiceDraft(take = take, heard = _draft.value.heard) else VoiceDraft(tooShort = true)
    }

    /** Throws away what is being recorded or was recorded (the sheet closed, or recording again). */
    fun discardVoice() {
        voice?.capture?.let { if (it.recording) it.cancel() }
        stopTicker()
        dropTake()
        _draft.value = VoiceDraft()
    }

    /** The take on this phone, to listen to before saving. */
    suspend fun takeFile(): java.io.File? {
        val take = _draft.value.take ?: return null
        return voice?.uploads?.preview(take)
    }

    /**
     * Saves the take as the answer to [promptId]: uploaded, then set in
     * place of [replacing] (the voice answer at that position), else at the
     * first free position. It waits for a moderator before others hear it.
     */
    suspend fun saveVoicePrompt(promptId: Int, replacing: OwnPrompt? = null): SaveOutcome {
        val tools = voice ?: return SaveOutcome.Failed(R.string.settings_save_failed)
        val take = _draft.value.take ?: return SaveOutcome.NotSent
        if (_state.value.saving) return SaveOutcome.NotSent
        val taken = answered().mapNotNull { it.position }.toSet()
        val position = replacing?.position ?: (0 until promptsMax()).firstOrNull { it !in taken } ?: return SaveOutcome.Failed(R.string.settings_save_failed)
        _state.update { it.copy(saving = true) }
        val uploaded = try {
            runCatchingUnlessCancelled { tools.uploads.upload(take) }
        } finally {
            _state.update { it.copy(saving = false) }
        }
        val mediaId = uploaded.getOrElse { e -> return SaveOutcome.Failed(failureText(e)) }
        val outcome = save(ProfilePatch(prompts = listOf(PromptEdit(position, promptId, null, PromptAudio(mediaId)))))
        if (outcome == SaveOutcome.Saved && _draft.value.take == take) {
            _draft.value = VoiceDraft()
            runCatchingUnlessCancelled { tools.uploads.discard(take) }
        }
        return outcome
    }

    private fun dropTake() {
        val take = _draft.value.take ?: return
        val uploads = voice?.uploads ?: return
        _draft.update { it.copy(take = null) }
        viewModelScope.launch { runCatchingUnlessCancelled { uploads.discard(take) } }
    }

    private fun stopTicker() {
        draftTicker?.cancel()
        draftTicker = null
    }

    /** A recording still running stops with the editor; a take not saved is left to the outbox's sweep (an hour on). */
    override fun onCleared() {
        voice?.capture?.let { if (it.recording) it.cancel() }
        super.onCleared()
    }

    suspend fun removePrompt(prompt: OwnPrompt): SaveOutcome {
        val position = prompt.position ?: return SaveOutcome.Failed(R.string.settings_save_failed)
        return save(ProfilePatch(prompts = listOf(PromptEdit(position, prompt.promptId, null))))
    }

    /**
     * One catalogue field; an empty [answer] removes it. Options no longer on
     * offer are not sent back; an answer that holds nothing else stays as it
     * is (nothing to send).
     */
    suspend fun saveField(field: FieldDef, answer: FieldAnswer): SaveOutcome {
        val edit = field.editFor(answer) ?: return SaveOutcome.Saved
        val outcome = save(ProfilePatch(fields = listOf(edit)))
        // Refused for want of the consent (withdrawn on another phone): it is read again, and the field asks for it.
        if (field.sensitive && outcome is SaveOutcome.Failed) readConsent()
        return outcome
    }

    /** The job title; one the server finds incomplete (`field_invalid`, reason [JOB_INCOMPLETE]) says so. */
    suspend fun saveJob(text: String): SaveOutcome =
        save(ProfilePatch(jobTitle = text.trim()), reasons = mapOf(JOB_INCOMPLETE to R.string.edit_job_incomplete))

    /** A name of one's own after the team replaced one ([OwnProfile.nameRejectReason]). */
    suspend fun saveName(text: String): SaveOutcome = save(ProfilePatch(displayName = text.trim()), invalid = R.string.onboarding_name_invalid)

    suspend fun saveAbout(text: String): SaveOutcome = save(ProfilePatch(about = text.trim()))

    /** Which links the panel has on (none from a server without them). */
    fun links(): ProfileLinksConfig = config()?.profileLinks ?: ProfileLinksConfig()

    /** The Instagram handle as typed (`@name` or an address too); blank removes it. */
    suspend fun saveInstagram(text: String): SaveOutcome =
        save(ProfilePatch(links = ProfileLinks.patch(instagram = text)), invalid = R.string.edit_link_instagram_invalid)

    /** A Spotify link as pasted; blank removes it. */
    suspend fun saveSpotify(text: String): SaveOutcome =
        save(ProfilePatch(links = ProfileLinks.patch(spotify = text)), invalid = R.string.edit_link_spotify_invalid)

    /**
     * One save at a time: a second one while the first is out is not sent (the sheet's button waits).
     * [invalid]: what a refused value (`field_invalid`) reads as, when the sheet has its own words for it;
     * [reasons]: what a `field_invalid` with one of these `reason`s reads as, before [invalid].
     */
    private suspend fun save(patch: ProfilePatch, @StringRes invalid: Int? = null, reasons: Map<String, Int> = emptyMap()): SaveOutcome =
        sendOnce({ api.updateProfile(patch) }, invalid, reasons) { adopt(it) }

    private suspend fun <T> sendOnce(
        send: suspend () -> T,
        @StringRes invalid: Int? = null,
        reasons: Map<String, Int> = emptyMap(),
        onSaved: suspend (T) -> Unit,
    ): SaveOutcome {
        if (_state.value.saving) return SaveOutcome.NotSent
        _state.update { it.copy(saving = true) }
        return try {
            runCatchingUnlessCancelled { send() }.fold(
                onSuccess = {
                    onSaved(it)
                    SaveOutcome.Saved
                },
                onFailure = { e -> SaveOutcome.Failed(failureText(e, invalid, reasons)) },
            )
        } finally {
            _state.update { it.copy(saving = false) }
        }
    }

    @VisibleForTesting
    internal fun adopt(profile: OwnProfile) {
        val held = _state.value.profile
        // An answer that left the server before the one already drawn: the newer one stays.
        if (held != null && profile.v < held.v) return
        _state.update { it.copy(loading = false, loadError = null, profile = profile) }
        photos.sync(profile.photos)
        watchProcessing()
    }

    /** A photo, or the video, the server is still making ready. */
    private fun processing(): Boolean = photos.state.value.processing || _state.value.profile?.video?.status == PhotoStatus.Processing

    /** While the server decides on a photo or the video, ask again with a growing wait (2 s up to 15 s), for at most 3 minutes. */
    private fun watchProcessing() {
        if (!processing()) {
            poll?.cancel()
            poll = null
            return
        }
        if (poll?.isActive == true) return
        poll = viewModelScope.launch {
            var wait = POLL_FIRST_MS
            val until = clock.nowMillis() + POLL_FOR_MS
            while (processing() && clock.nowMillis() < until) {
                delay(wait)
                readAgain()
                wait = (wait * 3 / 2).coerceAtMost(POLL_MAX_MS)
            }
        }
    }

    @StringRes
    private fun failureText(e: Throwable, @StringRes invalid: Int? = null, reasons: Map<String, Int> = emptyMap()): Int {
        val refused = (e as? ApiError.Http)?.takeIf { it.code == ProblemCodes.FIELD_INVALID }
        val forReason = refused?.problem?.reason?.let(reasons::get)
        return when {
            e is ApiError.Network -> R.string.error_offline
            (e as? ApiError.Http)?.problem?.refusesContact == true -> R.string.onboarding_error_text_contact
            (e as? ApiError.Http)?.code == ProblemCodes.TEXT_REFUSED -> R.string.onboarding_error_text_refused
            forReason != null -> forReason
            invalid != null && refused != null -> invalid
            else -> R.string.settings_save_failed
        }
    }

    companion object {
        const val PROMPT_MAX = 150
        private const val RECORD_TICK_MS = 100L
        const val JOB_MAX = 80
        /** `field_invalid`'s `reason` for a job title that is only a form of address, too short or unfinished. */
        const val JOB_INCOMPLETE = "job_incomplete"
        private const val DEFAULT_PROMPTS = 3
        private const val DEFAULT_ABOUT = 500
        private const val POLL_FIRST_MS = 2_000L
        private const val POLL_MAX_MS = 15_000L
        private const val POLL_FOR_MS = 180_000L
    }
}

/** The catalogue fields the editor offers: sign-up's, and those never asked at sign-up ([CHOSEN_LATER]). */
internal fun FieldDef.offeredInEditor(): Boolean = offeredInOnboarding() || (kind in CHOSEN_LATER && !sensitive && label.isNotBlank())

/** A special category the editor can take an answer to, once the person allows it. */
internal fun FieldDef.offeredAsSensitive(): Boolean = sensitive && (kind in FIELD_KINDS || kind in CHOSEN_LATER) && label.isNotBlank()

/** Kinds that are chosen from a long list, in the editor only: a country, a province or a city. */
private val CHOSEN_LATER = setOf("country", "place")

/** Whom the deck looks for, of what this app offers. */
private fun DiscoveryPreferences.meets(): Set<Gender> = interestedIn.filter { it == Gender.Woman || it == Gender.Man }.toSet()

private fun List<ConsentRecord>.sensitiveInEffect(): Boolean = any { it.kind == ConsentKind.SensitiveFields && it.withdrawnAt == null }
