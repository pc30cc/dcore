package app.core.feature.profile

import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.R
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.feature.onboarding.FieldAnswer
import app.core.media.LocalPhotoCache
import app.core.media.MediaFiles
import app.core.media.PhotoUploader
import app.core.media.ProfileVoiceUploads
import app.core.media.VoiceCapture
import app.core.media.VoicePromptUploads
import app.core.media.VoiceTake
import app.core.model.ConsentKind
import app.core.model.ConsentRecord
import app.core.model.DiscoveryPreferences
import app.core.model.Id
import app.core.model.Me
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.PreferencesPatch
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.ProfilePatch
import app.core.model.TextState
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.net.SampleApi
import app.core.net.ServerApi
import app.core.net.SampleData
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

/**
 * The profile editor saves each part on its own through `PATCH /v1/me/profile`
 * (questions in their positions, fields, the job, the about text) and keeps
 * the profile as the server answers it.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EditProfileModelTest {

    @get:Rule val folder = TemporaryFolder()

    private val clock = FakeClock()
    private val dispatcher = StandardTestDispatcher()
    private val config = SampleData.config("bazaar", "en", 1)

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private fun TestScope.ownPhotos(api: SampleApi) =
        OwnPhotos(api, PhotoUploader(api, api, clock, Diag.Silent), LocalPhotoCache(folder.newFolder()), backgroundScope, Diag.Silent, io = dispatcher)

    private fun TestScope.model(api: SampleApi = SampleApi(clock = clock), photos: OwnPhotos = ownPhotos(api)): EditProfileModel {
        val model = EditProfileModel(api, photos, clock) { config }
        runCurrent()
        return model
    }

    @Test
    fun theEditorReadsTheAccountsOwnProfile() = runTest(dispatcher) {
        val model = model()
        val profile = model.state.value.profile
        assertEquals("Sam", profile?.name)
        assertEquals(listOf(1, 4), model.prompts().map { it.promptId })
        // The photos come from the same answer.
        assertEquals(profile?.photos?.size, model.photos.state.value.uploaded.size)
        // Sensitive fields are not offered here (they need a consent this screen does not ask for).
        assertEquals(listOf(1, 5, 2, 3, 8, 9), model.fields().map { it.id })
        model.viewModelScope.cancel()
    }

    /** The sample server with what the two choices send, in the order it is sent. */
    private inner class ChoicesApi(private val sample: SampleApi) : ServerApi by sample {
        val sent = mutableListOf<String>()
        var offline = false

        /** Holds the next save until it is completed. */
        var gate: CompletableDeferred<Unit>? = null

        /** Holds what an account read has already read, as a slow answer does. */
        var late: CompletableDeferred<Unit>? = null

        /** Their first photo is still being made ready, for which the editor keeps asking. */
        var photoOnItsWay = false

        override suspend fun me(): Fetched<Me> {
            val read = sample.me()
            late?.await()
            val own = read.value.profile?.takeIf { photoOnItsWay }?.let { it.copy(photos = it.photos.mapIndexed { i, photo -> if (i == 0) photo.copy(status = PhotoStatus.Processing) else photo }) }
            return Fetched(if (own != null) read.value.copy(profile = own) else read.value, changed = true)
        }

        override suspend fun updateProfile(patch: ProfilePatch): OwnProfile {
            sent += "goal ${patch.intention?.wire}"
            return sample.updateProfile(patch)
        }

        override suspend fun setConsent(kind: ConsentKind, version: Int, accepted: Boolean): List<ConsentRecord> {
            sent += "consent ${kind.wire} $accepted"
            if (offline) throw ApiError.Network(IOException("no network"))
            return sample.setConsent(kind, version, accepted)
        }

        override suspend fun updatePreferences(patch: PreferencesPatch): DiscoveryPreferences {
            sent += "meets ${patch.interestedIn?.joinToString("+") { it.wire }}"
            gate?.await()
            return sample.updatePreferences(patch)
        }
    }

    private fun TestScope.choosing(api: ChoicesApi, sample: SampleApi, onMeetsChanged: () -> Unit = {}): EditProfileModel {
        val model = EditProfileModel(api, ownPhotos(sample), clock, onMeetsChanged = onMeetsChanged) { config }
        runCurrent()
        return model
    }

    @Test
    fun whatTheyLookForIsReadAndSavedLikeTheOtherAnswers() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        val api = ChoicesApi(sample)
        val model = choosing(api, sample)
        val before = model.state.value.profile?.intention
        val other = GOALS.map { it.first }.first { it != before }
        assertEquals(SaveOutcome.Saved, model.saveIntention(other))
        assertEquals(other, model.state.value.profile?.intention)
        // The answer it already has is not sent again.
        assertEquals(SaveOutcome.Saved, model.saveIntention(other))
        assertEquals(listOf("goal ${other.wire}"), api.sent)
        model.viewModelScope.cancel()
    }

    @Test
    fun whomTheyMeetIsReadFromTheAccountAndSavedWithItsConsentFirst() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        val api = ChoicesApi(sample)
        var deckAgain = 0
        val model = choosing(api, sample) { deckAgain++ }
        val read = model.state.value.meets
        assertEquals(sample.me().value.preferences?.interestedIn?.toSet(), read)
        val other = Meets.entries.first { it.genders != read }.genders
        assertEquals(SaveOutcome.Saved, model.saveMeets(other))
        assertEquals(other, model.state.value.meets)
        assertEquals(listOf("consent gender_matching true", "meets ${other.sortedBy { it.ordinal }.joinToString("+") { it.wire }}"), api.sent)
        assertEquals("the deck starts again once", 1, deckAgain)
        // The answer it already has is not sent again, and no answer is none.
        assertEquals(SaveOutcome.Saved, model.saveMeets(other))
        assertEquals(SaveOutcome.NotSent, model.saveMeets(emptySet()))
        assertEquals(2, api.sent.size)
        assertEquals(1, deckAgain)
        model.viewModelScope.cancel()
    }

    @Test
    fun whomTheyMeetStaysAsItWasWhenItDidNotGetThere() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        val api = ChoicesApi(sample).apply { offline = true }
        var deckAgain = 0
        val model = choosing(api, sample) { deckAgain++ }
        val read = model.state.value.meets
        val other = Meets.entries.first { it.genders != read }.genders
        assertTrue(model.saveMeets(other) is SaveOutcome.Failed)
        assertEquals(read, model.state.value.meets)
        assertEquals(0, deckAgain)
        assertFalse(model.state.value.saving)
        model.viewModelScope.cancel()
    }

    @Test
    fun aSecondChoiceWaitsForTheFirstAndAnOlderReadDoesNotUndoIt() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        val api = ChoicesApi(sample)
        val model = choosing(api, sample)
        val read = model.state.value.meets
        val other = Meets.entries.first { it.genders != read }.genders
        val gate = CompletableDeferred<Unit>()
        api.gate = gate
        val save = async { model.saveMeets(other) }
        runCurrent()
        assertTrue(model.state.value.saving)
        assertEquals(SaveOutcome.NotSent, model.saveMeets(Meets.entries.last { it.genders != other }.genders))
        // The account as it was before the save: read while the save is out, answered after it.
        val late = CompletableDeferred<Unit>()
        api.late = late
        model.refresh()
        runCurrent()
        gate.complete(Unit)
        assertEquals(SaveOutcome.Saved, save.await())
        late.complete(Unit)
        runCurrent()
        assertEquals(other, model.state.value.meets)
        api.late = null
        model.refresh()
        runCurrent()
        assertEquals("a read that sets out after it is the account's own word", other, model.state.value.meets)
        model.viewModelScope.cancel()
    }

    @Test
    fun whomTheyMeetIsReadTooWhileAPhotoIsWaitedFor() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        val model = choosing(ChoicesApi(sample).apply { photoOnItsWay = true }, sample)
        val other = Meets.entries.first { it.genders != model.state.value.meets }.genders
        // Chosen on another phone: the server says only once that the account is new.
        sample.updatePreferences(PreferencesPatch(interestedIn = other.toList()))
        advanceTimeBy(2_001)
        runCurrent()
        assertEquals(other, model.state.value.meets)
        model.viewModelScope.cancel()
    }

    @Test
    fun aNewAnswerTakesTheFirstFreePosition() = runTest(dispatcher) {
        val model = model()
        assertEquals(SaveOutcome.Saved, model.savePrompt(5, "  Pineapple belongs on pizza  "))
        val prompts = model.prompts()
        assertEquals(listOf(1, 4, 5), prompts.map { it.promptId })
        assertEquals(2, prompts.last().position)
        assertEquals("Pineapple belongs on pizza", prompts.last().answer)
        model.viewModelScope.cancel()
    }

    @Test
    fun anAnswerIsEditedInPlaceChangedAndRemoved() = runTest(dispatcher) {
        val model = model()
        val first = model.prompts().first()
        model.savePrompt(first.promptId, "A sleeper train to the sea", replacing = first)
        assertEquals("A sleeper train to the sea", model.prompts().first().answer)
        assertEquals(0, model.prompts().first().position)

        // Another question in the second place.
        val second = model.prompts()[1]
        model.savePrompt(6, "My laugh", replacing = second)
        assertEquals(listOf(1, 6), model.prompts().map { it.promptId })
        assertEquals(1, model.prompts()[1].position)

        model.removePrompt(model.prompts()[1])
        assertEquals(listOf(1), model.prompts().map { it.promptId })
        model.viewModelScope.cancel()
    }

    @Test
    fun noMoreQuestionsThanTheCataloguesLimit() = runTest(dispatcher) {
        val model = model()
        model.savePrompt(5, "One")
        assertEquals(SaveOutcome.Failed(R.string.settings_save_failed), model.savePrompt(6, "Two"))
        assertEquals(3, model.prompts().size)
        model.viewModelScope.cancel()
    }

    @Test
    fun fieldsTheJobAndTheAboutTextAreSavedOneByOne() = runTest(dispatcher) {
        val model = model()
        val height = model.fields().first { it.id == 1 }
        val smoking = model.fields().first { it.id == 2 }
        model.saveField(height, FieldAnswer(number = 180))
        assertEquals(180, model.state.value.profile?.fields?.first { it.fieldId == 1 }?.number)
        // An empty answer removes the field.
        model.saveField(smoking, FieldAnswer())
        assertNull(model.state.value.profile?.fields?.firstOrNull { it.fieldId == 2 })
        model.saveJob(" Architect ")
        assertEquals("Architect", model.state.value.profile?.job)
        model.saveAbout(" Maps and coffee. ")
        assertEquals("Maps and coffee.", model.state.value.profile?.about)
        model.viewModelScope.cancel()
    }

    @Test
    fun aRefusedTextSaysWhyAndKeepsTheProfile() = runTest(dispatcher) {
        val model = model()
        val before = model.state.value.profile?.about
        // The sheet stays open with what was written and this line under it.
        assertEquals(SaveOutcome.Failed(R.string.onboarding_error_text_refused), model.saveAbout("a refusedword here"))
        assertEquals(before, model.state.value.profile?.about)
        assertFalse(model.state.value.saving)
        model.viewModelScope.cancel()
    }

    @Test
    fun aSecondSaveWhileTheFirstIsOutIsNotSent() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        // A server that takes a moment to answer.
        val slow = object : ServerApi by sample {
            override suspend fun updateProfile(patch: ProfilePatch): OwnProfile {
                delay(1_000)
                return sample.updateProfile(patch)
            }
        }
        val model = EditProfileModel(slow, ownPhotos(sample), clock) { config }
        runCurrent()
        val first = async { model.saveJob("Architect") }
        runCurrent()
        // The first is on its way (the sheet's button waits): a second tap sends nothing.
        assertTrue(model.state.value.saving)
        assertEquals(SaveOutcome.NotSent, model.saveJob("Builder"))
        assertEquals(SaveOutcome.Saved, first.await())
        assertEquals("Architect", model.state.value.profile?.job)
        assertFalse(model.state.value.saving)
        model.viewModelScope.cancel()
    }

    @Test
    fun anIncompleteJobTitleSaysSoAndOtherRefusalsKeepTheirWords() = runTest(dispatcher) {
        val sample = SampleApi(clock = clock)
        var refusal: ApiError? = null
        val api = object : ServerApi by sample {
            override suspend fun updateProfile(patch: ProfilePatch): OwnProfile {
                refusal?.let { throw it }
                return sample.updateProfile(patch)
            }
        }
        val model = EditProfileModel(api, ownPhotos(sample), clock) { config }
        runCurrent()
        val held = model.state.value.profile?.job
        // The server's answer, as it sends it.
        val incomplete = ApiError.Http(
            422,
            Problem.parse(
                422,
                """{"type":"about:blank","title":"Unprocessable","status":422,"code":"field_invalid","detail":"Write the whole job title.",""" +
                    """"reason":"job_incomplete","errors":[{"in":"body","pointer":"/jobTitle","code":"job_incomplete","message":"Write the whole job title."}]}""",
            ),
        )
        refusal = incomplete
        assertEquals(SaveOutcome.Failed(R.string.edit_job_incomplete), model.saveJob("Mr"))
        assertEquals(held, model.state.value.profile?.job)
        assertFalse(model.state.value.saving)
        // A field_invalid without that reason reads as before.
        refusal = ApiError.Http(422, Problem.of(422, ProblemCodes.FIELD_INVALID))
        assertEquals(SaveOutcome.Failed(R.string.settings_save_failed), model.saveJob("Mr"))
        // The reason is the job sheet's: the name keeps its own words.
        refusal = incomplete
        assertEquals(SaveOutcome.Failed(R.string.onboarding_name_invalid), model.saveName("Mr"))
        refusal = null
        assertEquals(SaveOutcome.Saved, model.saveJob("Architect"))
        assertEquals("Architect", model.state.value.profile?.job)
        model.viewModelScope.cancel()
    }

    @Test
    fun anAnswerOlderThanTheProfileHeldIsIgnored() = runTest(dispatcher) {
        val model = model()
        model.saveJob("Architect")
        val held = model.state.value.profile!!
        // A slower answer that left the server before the last one.
        model.adopt(held.copy(v = held.v - 1, job = "Old job"))
        assertEquals("Architect", model.state.value.profile?.job)
        model.adopt(held.copy(v = held.v + 1, job = "Newer job"))
        assertEquals("Newer job", model.state.value.profile?.job)
        model.viewModelScope.cancel()
    }

    @Test
    fun aSpokenAnswerHoldsItsPositionAndCounts() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        // Written answers at 0 and 1 (the sample's), a spoken one at 2.
        api.stageVoiceAnswer(promptId = 9, position = 2)
        val model = model(api)
        assertEquals(2, model.prompts().size)
        assertEquals(3, model.answered().size)
        // No free position is left: the spoken answer is not written over.
        assertEquals(SaveOutcome.Failed(R.string.settings_save_failed), model.savePrompt(5, "One more"))
        assertTrue(api.me().value.profile!!.prompts.any { it.position == 2 && it.audioMs != null })
        model.viewModelScope.cancel()
    }

    @Test
    fun anUploadStartedInTheEditorFinishesAfterTheEditorCloses() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val photos = ownPhotos(api)
        val store = ViewModelStore()
        val model = ViewModelProvider.create(store, viewModelFactory { initializer { EditProfileModel(api, photos, clock) { config } } })[EditProfileModel::class]
        runCurrent()
        val before = api.me().value.profile!!.photos.size
        // A picture framed and on its way, then back (or a notification opening a thread) closes the editor.
        assertTrue(model.photos.add(ByteArray(2_048) { (it % 251).toByte() }))
        store.clear()
        // The sample's uplink takes a few steps of virtual time (the app scope's work is not "idle" work to wait for).
        advanceTimeBy(UPLOAD_MS)
        runCurrent()
        assertEquals(before + 1, api.me().value.profile!!.photos.size)
        // The next editor shows it from the server.
        val again = model(api, photos)
        assertEquals(before + 1, again.photos.state.value.uploaded.size)
        again.viewModelScope.cancel()
    }

    @Test
    fun framingThatOutlivesTheEditorStillAddsThePhoto() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val photos = ownPhotos(api)
        val model = model(api, photos)
        val before = api.me().value.profile!!.photos.size
        // The screen's own scope asks; the screen goes while the picture is being prepared.
        val screen = launch { model.addPhoto { delay(1_000); ByteArray(2_048) { (it % 251).toByte() } } }
        runCurrent()
        screen.cancel()
        model.viewModelScope.cancel()
        advanceTimeBy(UPLOAD_MS)
        runCurrent()
        assertEquals(before + 1, api.me().value.profile!!.photos.size)
    }

    /** The microphone, as a fake: a take of [lengthMs] written to the outbox when it stops. */
    private class FakeCapture(private val files: MediaFiles) : VoiceCapture {
        override var recording = false
        var opens = true
        var lengthMs = 4_200L
        var cancelled = 0
        var maxReached: (() -> Unit)? = null

        override fun start(onMaxReached: () -> Unit): Boolean {
            if (!opens) return false
            recording = true
            maxReached = onMaxReached
            return true
        }

        override fun stop(): VoiceTake? {
            recording = false
            if (lengthMs < VoicePromptUploads.MIN_MS) return null
            val file = files.newRecording("m4a")
            file.writeBytes(ByteArray(2_048) { (it % 251).toByte() })
            return VoiceTake(file.name, "audio/mp4", lengthMs)
        }

        override fun cancel() {
            recording = false
            cancelled++
        }

        override fun elapsedMs(): Long = lengthMs

        override fun level(): Float = 0.5f
    }

    private fun TestScope.voiceModel(api: SampleApi, capture: VoiceCapture, uploads: VoicePromptUploads): EditProfileModel {
        val model = EditProfileModel(api, ownPhotos(api), clock, VoiceAnswers(capture, uploads)) { config }
        runCurrent()
        return model
    }

    @Test
    fun aVoiceAnswerIsRecordedListenedToAndSavedForAModerator() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val files = MediaFiles(folder.newFolder(), folder.newFolder())
        val capture = FakeCapture(files)
        val model = voiceModel(api, capture, ProfileVoiceUploads(api, api, files))
        assertTrue(model.recordsVoice)
        assertTrue(model.voicePrompts().isEmpty())

        assertTrue(model.startVoice())
        advanceTimeBy(250)
        runCurrent()
        assertTrue(model.draft.value.recording)
        assertEquals(4_200L, model.draft.value.elapsedMs)
        assertEquals(0.5f, model.draft.value.level, 0f)
        assertFalse("one recording at a time", model.startVoice())

        model.stopVoice()
        val take = model.draft.value.take!!
        assertFalse(model.draft.value.recording)
        assertEquals(files.outboxFile(take.local), model.takeFile())

        // Written answers at 0 and 1 (the sample's): the spoken one takes 2.
        assertEquals(SaveOutcome.Saved, model.saveVoicePrompt(promptId = 3))
        val saved = api.me().value.profile!!.prompts.single { it.position == 2 }
        assertEquals(3, saved.promptId)
        assertEquals(4_200, saved.audioMs)
        assertNull(saved.answer)
        assertEquals("others hear it once a moderator approved it", TextState.Checking, saved.status)
        assertEquals(listOf(saved), model.voicePrompts())
        assertEquals("the take is done with", VoiceDraft(), model.draft.value)
        assertNull("its file is gone from the phone", files.outboxFile(take.local))
        assertTrue(api.requestLog.contains("me.prompts.voice"))
        model.viewModelScope.cancel()
    }

    @Test
    fun aNewRecordingTakesTheOldOnesPlace() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val files = MediaFiles(folder.newFolder(), folder.newFolder())
        val capture = FakeCapture(files)
        val model = voiceModel(api, capture, ProfileVoiceUploads(api, api, files))
        model.startVoice()
        model.stopVoice()
        assertEquals(SaveOutcome.Saved, model.saveVoicePrompt(3))
        val first = model.voicePrompts().single()

        capture.lengthMs = 9_000
        model.startVoice()
        model.stopVoice()
        assertEquals(SaveOutcome.Saved, model.saveVoicePrompt(3, replacing = first))
        val second = model.voicePrompts().single()
        assertEquals(first.position, second.position)
        assertEquals(9_000, second.audioMs)
        assertNotEquals(first.audioUrl, second.audioUrl)
        assertEquals(3, model.answered().size)
        model.viewModelScope.cancel()
    }

    @Test
    fun aTakeTooShortABusyMicrophoneAndAClosedSheetLeaveNothing() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val files = MediaFiles(folder.newFolder(), folder.newFolder())
        val capture = FakeCapture(files)
        val model = voiceModel(api, capture, ProfileVoiceUploads(api, api, files))

        capture.lengthMs = 600
        model.startVoice()
        model.stopVoice()
        assertTrue(model.draft.value.tooShort)
        assertNull(model.draft.value.take)
        assertEquals(SaveOutcome.NotSent, model.saveVoicePrompt(3))

        capture.opens = false
        assertFalse(model.startVoice())
        assertTrue(model.draft.value.micBusy)

        capture.opens = true
        model.startVoice()
        model.discardVoice()
        assertEquals(1, capture.cancelled)
        assertEquals(VoiceDraft(), model.draft.value)

        // The limit reached stops the recording and keeps the take.
        capture.lengthMs = VoicePromptUploads.MAX_MS
        model.startVoice()
        capture.maxReached!!.invoke()
        runCurrent()
        assertNotNull(model.draft.value.take)
        assertEquals(VoicePromptUploads.MAX_MS, model.draft.value.take!!.durationMs)
        model.discardVoice()
        assertNull(model.draft.value.take)
        assertTrue(api.me().value.profile!!.prompts.none { it.audioMs != null })
        model.viewModelScope.cancel()
    }

    @Test
    fun anUploadThatFailsKeepsTheTakeAndSaysWhy() = runTest(dispatcher) {
        val api = SampleApi(clock = clock)
        val files = MediaFiles(folder.newFolder(), folder.newFolder())
        val capture = FakeCapture(files)
        val offline = object : VoicePromptUploads {
            override suspend fun upload(take: VoiceTake): Id = throw ApiError.Network(IOException("down"))

            override suspend fun discard(take: VoiceTake) = Unit

            override suspend fun preview(take: VoiceTake): File? = null
        }
        val model = voiceModel(api, capture, offline)
        model.startVoice()
        model.stopVoice()
        assertEquals(SaveOutcome.Failed(R.string.error_offline), model.saveVoicePrompt(3))
        assertNotNull("the take stays to try again", model.draft.value.take)
        assertFalse(model.state.value.saving)
        model.viewModelScope.cancel()
    }

    @Test
    fun anEditorWithoutAMicrophoneRecordsNothing() = runTest(dispatcher) {
        val model = model()
        assertFalse(model.recordsVoice)
        assertFalse(model.startVoice())
        assertEquals(SaveOutcome.Failed(R.string.settings_save_failed), model.saveVoicePrompt(3))
        model.viewModelScope.cancel()
    }

    private companion object {
        /** Long enough for the framing (1 s here) and the sample's uplink. */
        const val UPLOAD_MS = 5_000L
    }
}
