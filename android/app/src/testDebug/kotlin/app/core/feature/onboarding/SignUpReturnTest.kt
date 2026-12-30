package app.core.feature.onboarding

import androidx.lifecycle.viewModelScope
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.feature.auth.AuthGate
import app.core.feature.auth.Root
import app.core.feature.legal.LegalAcceptance
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.model.AccountStatus
import app.core.model.DeviceInfo
import app.core.model.Gender
import app.core.model.Intention
import app.core.model.Id
import app.core.model.LegalVersions
import app.core.model.Me
import app.core.model.OnboardingCodes
import app.core.model.OtpStartRequest
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoMime
import app.core.model.PhotoProcessing
import app.core.model.PhotoStatus
import app.core.model.PhotoUploadTicket
import app.core.model.ProfilePatch
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.net.ServerApi
import app.core.storage.MemorySecretStore
import app.core.store.ExternalSignIn
import app.core.store.SmsCodeReceiver
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException
import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.coroutines.CoroutineContext

/**
 * Leaving sign-up in the middle and coming back: the app is closed (the model
 * and all it held are gone), opened again on the same phone, and the person
 * finds the step they were at with everything they had typed or chosen. The
 * same with a step from another part of the app in the way.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SignUpReturnTest {

    @get:Rule val folder = TemporaryFolder()

    private val clock = FakeClock()
    private val dispatcher = StandardTestDispatcher()
    private val config = SampleData.config("bazaar", "en", 1)
    private val models = mutableListOf<OnboardingViewModel>()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    /** One phone with one new account on it: what outlives the app being closed. */
    private inner class Phone(scope: TestScope) {
        val api = SampleApi(clock = clock, signedIn = false)
        val gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, scope.backgroundScope, Diag.Silent)
        val legal = LegalAcceptance(MemorySecretStore(), clock)
        val store = MemorySecretStore()
        var drafts = SignUpDrafts(store)
        val pictures = LocalPhotoCache(folder.newFolder())
        var askable = false

        /** Where the files are read: the test's own time, unless it holds them back. */
        var files: CoroutineDispatcher = dispatcher

        init {
            runBlocking {
                legal.accept(LegalVersions())
                val challenge = api.startOtp(OtpStartRequest("+989127654321", "en"))
                api.verifyOtp(challenge.challengeId, SampleData.CODE, DeviceInfo("Test", "16", "1.0", "en"))
            }
            gate.start()
            scope.runCurrent()
        }

        fun draft(): String? = runBlocking { store.readSecret("signup.draft") }
    }

    private fun signUp(body: suspend TestScope.(Phone) -> Unit) = runTest(dispatcher) {
        try {
            body(Phone(this))
        } finally {
            models.forEach { it.viewModelScope.cancel() }
        }
    }

    /** The app opened (again) on [phone]: whatever an earlier model held is gone with it. */
    private fun TestScope.open(phone: Phone, api: ServerApi = phone.api, guests: List<GuestStop> = emptyList()): OnboardingViewModel {
        models.forEach { it.viewModelScope.cancel() }
        val model = OnboardingViewModel(
            api = api, gate = phone.gate, legal = phone.legal, clock = clock, diag = Diag.Silent,
            drafts = SignUpDrafts(phone.store).also { phone.drafts = it },
            config = { config },
            uploader = PhotoUploader(api, phone.api, clock, Diag.Silent),
            photoCache = phone.pictures,
            notificationsAskable = { phone.askable },
            zone = { ZoneOffset.UTC },
            guests = guests,
            io = phone.files,
        )
        models += model
        runCurrent()
        return model
    }

    /** The app taken away a moment after the last touch, and opened again. */
    private fun TestScope.closeAndOpen(phone: Phone, guests: List<GuestStop> = emptyList()): OnboardingViewModel {
        models.last().keepNow()
        runCurrent()
        return open(phone, guests = guests)
    }

    private fun TestScope.advance(ms: Long) {
        clock.advance(ms)
        testScheduler.advanceTimeBy(ms)
        runCurrent()
    }

    private fun bytes() = ByteArray(2_048) { (it % 251).toByte() }

    private fun OnboardingViewModel.now() = state.value

    // MARK: - Every step

    @Test
    fun `at every step the person finds what they had typed or chosen`() = signUp { phone ->
        phone.askable = true
        var model = open(phone)

        model.nameChanged("Sar")
        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Name, model.now().step)
        assertEquals("Sar", model.now().name)
        model.nameChanged("Sara")
        model.submitName()
        runCurrent()

        val birth = LocalDate.of(1995, 4, 2)
        model.birthDateChanged(birth)
        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.BirthDate, model.now().step)
        assertEquals(birth, model.now().birthDate)
        model.submitBirthDate()

        // The birth date is not on the server yet, and still the next step stands.
        model.genderChanged(Gender.Woman)
        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Gender, model.now().step)
        assertEquals(birth to Gender.Woman, model.now().birthDate to model.now().gender)
        model.submitBasics()
        runCurrent()

        model.interestChosen(setOf(Gender.Man))
        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.InterestedIn, model.now().step)
        assertEquals(setOf(Gender.Man), model.now().interestedIn)
        model.submitInterests()
        runCurrent()

        model.intentionChanged(Intention.Serious)
        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Intention, model.now().step)
        assertEquals(Intention.Serious, model.now().intention)
        model.submitIntention()
        runCurrent()

        repeat(2) { model.photos.add(bytes()) }
        advance(2_000)
        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Photos, model.now().step)
        assertEquals(2, model.photos.state.value.uploaded.size)
        model.submitPhotos()
        runCurrent()

        model.promptAdded(1)
        model.promptAnswered(1, "Hiking at da")
        model.promptAdded(2)
        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Prompts, model.now().step)
        assertEquals("the question picked and not answered yet too", listOf(PromptAnswer(1, "Hiking at da"), PromptAnswer(2, "")), model.now().prompts)
        model.submitPrompts()
        runCurrent()

        model.fieldChanged(1, FieldAnswer(number = 170))
        model.fieldChanged(3, FieldAnswer(options = setOf(31, 32)))
        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Fields, model.now().step)
        assertEquals(mapOf(1 to FieldAnswer(number = 170), 3 to FieldAnswer(options = setOf(31, 32))), model.now().fields)
        model.submitFields()
        runCurrent()

        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Location, model.now().step)
        model.cityPicked(SampleData.city(112931))
        runCurrent()

        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Notifications, model.now().step)
        model.submitNotifications()
        runCurrent()

        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Guidelines, model.now().step)
        assertEquals("the area was kept", 112931, (model.now().location as LocationPhase.Set).city?.id)
        model.acceptGuidelines()
        runCurrent()
        assertEquals(AccountStatus.Active, model.now().done?.status)
        assertNull("nothing of it stays on the phone", phone.draft())
    }

    @Test
    fun `opened without a network and come back to, sign-up shows what the account holds and does not take it for emptied`() = signUp { phone ->
        var model = open(phone)
        reachPhotos(model)
        repeat(2) { model.photos.add(bytes()) }
        advance(2_000)
        model.submitPhotos()
        runCurrent()
        model.promptAdded(1)
        model.promptAnswered(1, "Hiking at dawn")
        model.submitPrompts()
        runCurrent()
        model.fieldChanged(1, FieldAnswer(number = 170))
        model.submitFields()
        advance(400)
        assertEquals(OnboardingStep.Location, model.now().step)

        val api = object : ServerApi by phone.api {
            var cut = true
            override suspend fun me(): Fetched<Me> = if (cut) throw ApiError.Network(IOException("no network")) else phone.api.me()
        }
        model = open(phone, api = api)
        assertEquals(StepError.Offline, model.now().loadError)
        // The person switches the network on in the phone's settings and comes back: nobody has tapped "try again".
        api.cut = false
        model.refresh(quiet = true)
        runCurrent()
        assertNull(model.now().loadError)
        assertEquals(OnboardingStep.Location, model.now().step)
        val held = setOf(Gender.Man) to (listOf(PromptAnswer(1, "Hiking at dawn")) to mapOf(1 to FieldAnswer(number = 170)))
        assertEquals(held, model.now().interestedIn to (model.now().prompts to model.now().fields))
        // Nor is it remembered here as answers the person took back.
        advance(400)
        model = closeAndOpen(phone)
        assertEquals(held, model.now().interestedIn to (model.now().prompts to model.now().fields))
    }

    @Test
    fun `an answer being changed is found as it was left, at the step it was left at`() = signUp { phone ->
        var model = open(phone)
        model.nameChanged("Sara")
        model.submitName()
        runCurrent()
        assertTrue(model.back())
        model.nameChanged("Sarah")
        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Name, model.now().step)
        assertEquals("Sarah", model.now().name)
        assertEquals("the server still holds the sent one", "Sara", phone.api.me().value.profile?.name)
    }

    @Test
    fun `what was typed is kept a moment later without the app being left`() = signUp { phone ->
        val model = open(phone)
        model.nameChanged("Sara")
        runCurrent()
        assertFalse(phone.draft().orEmpty().contains("Sara"))
        advance(400)
        // No farewell: the phone ran out of battery.
        assertEquals("Sara", open(phone).now().name)
        assertEquals("Sara", model.now().name)
    }

    @Test
    fun `a picture still on its way up is sent after the app was closed`() = signUp { phone ->
        var model = open(phone)
        reachPhotos(model)
        repeat(2) { model.photos.add(bytes()) }
        runCurrent()
        assertTrue(model.photos.state.value.uploading)
        model = closeAndOpen(phone)
        assertEquals(OnboardingStep.Photos, model.now().step)
        assertEquals("both are in the grid again", 2, model.photos.state.value.tiles.size)
        assertTrue(model.photos.state.value.uploading)
        // One more gets a place and a copy of its own.
        assertTrue(model.photos.add(bytes()))
        advance(3_000)
        assertEquals(3, model.photos.state.value.uploaded.size)
        // Nothing is left to send another time.
        model = closeAndOpen(phone)
        assertEquals(3, model.photos.state.value.tiles.size)
        assertFalse(model.photos.state.value.uploading)
    }

    @Test
    fun `the pictures left here are read off the main thread, and stand in the grid meanwhile`() = signUp { phone ->
        var model = open(phone)
        reachPhotos(model)
        repeat(2) { model.photos.add(bytes()) }
        runCurrent()
        val left = model.photos.waiting().map { it.key }
        // The next run's storage is slow: its reads wait here.
        val reads = ArrayDeque<Runnable>()
        phone.files = object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) {
                reads += block
            }
        }
        model = closeAndOpen(phone)
        assertEquals("both wait to be read", 2, reads.size)
        assertEquals("and are in the grid", left, model.photos.state.value.tiles.map { it.key })
        assertTrue(model.photos.state.value.uploading)
        // Closed once more before a single byte was read: they are still remembered.
        advance(400)
        model.keepNow()
        runCurrent()
        assertTrue(phone.draft().orEmpty().let { draft -> left.all { it in draft } })
        // One of the copies is gone by the time it is its turn (the phone needed the room): the other one is sent.
        phone.pictures.removeTemp(left.first())
        while (reads.isNotEmpty()) reads.removeFirst().run()
        runCurrent()
        while (reads.isNotEmpty()) reads.removeFirst().run()
        advance(3_000)
        // It is up; the copy under its new name is storage's work again.
        while (reads.isNotEmpty()) reads.removeFirst().run()
        runCurrent()
        assertEquals(1, model.photos.state.value.uploaded.size)
        assertEquals(1, model.photos.state.value.tiles.size)
    }

    @Test
    fun `a picture that arrived though its answer was lost is not sent twice`() = signUp { phone ->
        val cut = object : ServerApi by phone.api {
            override suspend fun completePhotoUpload(photoId: Id): PhotoProcessing {
                phone.api.completePhotoUpload(photoId)
                awaitCancellation()
            }
        }
        var model = open(phone, api = cut)
        reachPhotos(model)
        model.photos.add(bytes())
        advance(2_000)
        assertTrue("no answer yet", model.photos.state.value.uploading)
        model = closeAndOpen(phone)
        assertEquals(1, model.photos.state.value.uploaded.size)
        assertEquals(1, model.photos.state.value.tiles.size)
    }

    @Test
    fun `another account on this phone starts with its own answers`() = signUp { phone ->
        val model = open(phone)
        model.nameChanged("Sara")
        advance(400)
        assertNotNull(phone.draft())
        val somebodyElse = object : ServerApi by phone.api {
            override suspend fun me(): Fetched<Me> = phone.api.me().let { it.copy(value = it.value.copy(id = "nsomebodyelse")) }
        }
        val other = open(phone, api = somebodyElse)
        assertEquals("", other.now().name)
        assertEquals(OnboardingStep.Name, other.now().step)
    }

    @Test
    fun `leaving sign-up leaves nothing on the phone`() = signUp { phone ->
        val model = open(phone)
        model.nameChanged("Sara")
        advance(400)
        assertNotNull(phone.draft())
        model.signOut()
        runCurrent()
        assertEquals(Root.SignIn, phone.gate.root.value)
        // Nor does what was typed last come back with a write that was still waiting.
        model.keepNow()
        advance(1_000)
        assertNull(phone.draft())
    }

    @Test
    fun `once the app has forgotten it, a page on its way out does not write it again`() = signUp { phone ->
        val model = open(phone)
        model.nameChanged("Sara")
        advance(400)
        assertNotNull(phone.draft())
        // The session ended on the server: the app forgets what was typed, while the page still melts away.
        phone.drafts.forget()
        model.nameChanged("Sarah")
        advance(400)
        model.keepNow()
        advance(1_000)
        assertNull(phone.draft())
        // Signed in again, it is kept as before.
        open(phone).nameChanged("Sara")
        advance(400)
        assertNotNull(phone.draft())
    }

    @Test
    fun `a picture that never got up leaves no copy once sign-up is finished`() = signUp { phone ->
        val api = object : ServerApi by phone.api {
            var refuse = false
            override suspend fun startPhotoUpload(position: Int, mime: PhotoMime, bytes: Long): PhotoUploadTicket =
                if (refuse) throw ApiError.Network(IOException("no network")) else phone.api.startPhotoUpload(position, mime, bytes)
        }
        val model = open(phone, api = api)
        reachPhotos(model)
        repeat(2) { model.photos.add(bytes()) }
        advance(2_000)
        api.refuse = true
        model.photos.add(bytes())
        advance(30_000)
        val failed = model.photos.state.value.tiles.filterIsInstance<PhotoTile.Failed>().single()
        assertNotNull("its copy is what a second try sends", phone.pictures.temp(failed.key))
        model.submitPhotos()
        runCurrent()
        reachTheEnd(model)
        model.acceptGuidelines()
        runCurrent()
        assertEquals(AccountStatus.Active, model.now().done?.status)
        assertNull(phone.pictures.temp(failed.key))
    }

    @Test
    fun `a picture left here for which the grid has no place any more leaves no copy`() = signUp { phone ->
        var model = open(phone)
        reachPhotos(model)
        model.photos.add(bytes())
        runCurrent()
        val key = model.photos.waiting().single().key
        model.keepNow()
        runCurrent()
        models.last().viewModelScope.cancel()
        // Another phone filled the grid meanwhile.
        val full = object : ServerApi by phone.api {
            override suspend fun me(): Fetched<Me> = phone.api.me().let { read ->
                val profile = checkNotNull(read.value.profile)
                read.copy(value = read.value.copy(profile = profile.copy(photos = List(9) { OwnPhoto("${700 + it}", it, PhotoStatus.Approved) })))
            }
        }
        model = open(phone, api = full)
        assertEquals(9, model.photos.state.value.tiles.size)
        assertNull(phone.pictures.temp(key))
    }

    @Test
    fun `a birth date the server refuses for good leaves nothing on the phone`() = signUp { phone ->
        val model = open(phone)
        model.nameChanged("Sara")
        model.submitName()
        runCurrent()
        model.birthDateChanged(LocalDate.ofInstant(clock.now(), ZoneOffset.UTC).minusYears(15))
        model.submitBirthDate()
        model.genderChanged(Gender.Woman)
        model.submitBasics()
        advance(1_000)
        assertEquals(Root.SignIn, phone.gate.root.value)
        assertNull(phone.draft())
    }

    // MARK: - A step from another part of the app

    private val aheadOfPhotos = GuestStop("ahead", before = OnboardingStep.Photos)
    private val atTheEnd = GuestStop("end")

    private fun TestScope.reachIntention(model: OnboardingViewModel) {
        model.nameChanged("Sara")
        model.submitName()
        runCurrent()
        model.birthDateChanged(LocalDate.of(1995, 4, 2))
        model.submitBirthDate()
        model.genderChanged(Gender.Woman)
        model.submitBasics()
        runCurrent()
        model.interestChosen(setOf(Gender.Man))
        model.submitInterests()
        runCurrent()
        model.intentionChanged(Intention.Serious)
        assertEquals(OnboardingStep.Intention, model.now().step)
    }

    private fun TestScope.reachPhotos(model: OnboardingViewModel) {
        reachIntention(model)
        model.submitIntention()
        runCurrent()
    }

    private fun TestScope.reachGuidelines(model: OnboardingViewModel) {
        repeat(2) { model.photos.add(bytes()) }
        advance(2_000)
        model.submitPhotos()
        runCurrent()
        reachTheEnd(model)
    }

    /** From the answers on, with nothing said that may be left out. */
    private fun TestScope.reachTheEnd(model: OnboardingViewModel) {
        model.submitPrompts(skip = true)
        runCurrent()
        model.submitFields(skip = true)
        runCurrent()
        model.cityPicked(SampleData.city(112931))
        runCurrent()
        assertEquals(OnboardingStep.Guidelines, model.now().step)
    }

    @Test
    fun `one more step counts, goes back, and comes back after the app was closed`() = signUp { phone ->
        val guests = listOf(aheadOfPhotos)
        val without = open(phone).now().count
        var model = open(phone, guests = guests)
        assertEquals("the line knows of it from the start", without + 1, model.now().count)
        reachIntention(model)
        val before = model.now().position
        model.submitIntention()
        runCurrent()
        assertEquals(aheadOfPhotos, model.now().step)
        assertEquals(before + 1, model.now().position)
        assertTrue(model.now().canGoBack)

        assertTrue(model.back())
        assertEquals(OnboardingStep.Intention, model.now().step)
        model.submitIntention()
        runCurrent()
        assertEquals(aheadOfPhotos, model.now().step)

        model = closeAndOpen(phone, guests)
        assertEquals(aheadOfPhotos, model.now().step)
        assertEquals(before + 1, model.now().position)

        model.guestDone("ahead")
        assertEquals(OnboardingStep.Photos, model.now().step)
        assertEquals(before + 2, model.now().position)
        // Asked once: neither the way back nor a new start leads to it again.
        assertTrue(model.back())
        assertEquals(OnboardingStep.Intention, model.now().step)
        model.submitIntention()
        runCurrent()
        assertEquals(OnboardingStep.Photos, model.now().step)
        model = closeAndOpen(phone, guests)
        assertEquals(OnboardingStep.Photos, model.now().step)
        assertEquals(before + 2, model.now().position)
    }

    @Test
    fun `one after the last step is asked before sign-up is finished`() = signUp { phone ->
        val guests = listOf(atTheEnd)
        var model = open(phone, guests = guests)
        reachPhotos(model)
        reachGuidelines(model)
        model.acceptGuidelines()
        runCurrent()
        assertEquals(atTheEnd, model.now().step)
        assertEquals(model.now().count, model.now().position)
        assertNull(model.now().done)
        assertEquals(AccountStatus.Onboarding, phone.api.me().value.status)

        // The last step tells the server only with the finish: this phone remembers it was passed.
        model = closeAndOpen(phone, guests)
        assertEquals(atTheEnd, model.now().step)
        model.guestDone("end")
        assertTrue(model.now().finishing)
        runCurrent()
        assertEquals(AccountStatus.Active, model.now().done?.status)
    }

    @Test
    fun `a finish that gets lost after it says so on the last step, whose button finishes`() = signUp { phone ->
        val lost = object : ServerApi by phone.api {
            var lose = false
            override suspend fun updateProfile(patch: ProfilePatch): OwnProfile {
                if (lose && patch.onboardingStep == OnboardingCodes.DONE) throw ApiError.Network(IOException("lost"))
                return phone.api.updateProfile(patch)
            }
        }
        val model = open(phone, api = lost, guests = listOf(atTheEnd))
        reachPhotos(model)
        reachGuidelines(model)
        model.acceptGuidelines()
        runCurrent()
        lost.lose = true
        model.guestDone("end")
        runCurrent()
        assertEquals(OnboardingStep.Guidelines, model.now().step)
        assertEquals(StepError.Offline, model.now().error)
        assertFalse(model.now().finishing)
        lost.lose = false
        model.acceptGuidelines()
        runCurrent()
        assertEquals(AccountStatus.Active, model.now().done?.status)
    }

    @Test
    fun `one switched off while it is in front lets the person go on, and the line is one shorter`() = signUp { phone ->
        val model = open(phone, guests = listOf(aheadOfPhotos, atTheEnd))
        reachPhotos(model)
        assertEquals(aheadOfPhotos, model.now().step)
        val count = model.now().count
        model.guestsAre(listOf(atTheEnd))
        assertEquals(OnboardingStep.Photos, model.now().step)
        assertEquals(count - 1, model.now().count)
        // Switched off elsewhere on the way, only the line hears of it.
        model.guestsAre(emptyList())
        assertEquals(OnboardingStep.Photos, model.now().step)
        assertEquals(count - 2, model.now().count)
        // A late answer from the page that is going changes nothing.
        model.guestDone("ahead")
        assertEquals(OnboardingStep.Photos, model.now().step)
    }

    @Test
    fun `the last one switched off while it is in front finishes sign-up, and says so when that fails`() = signUp { phone ->
        val lost = object : ServerApi by phone.api {
            var lose = true
            override suspend fun updateProfile(patch: ProfilePatch): OwnProfile {
                if (lose && patch.onboardingStep == OnboardingCodes.DONE) throw ApiError.Network(IOException("lost"))
                return phone.api.updateProfile(patch)
            }
        }
        val model = open(phone, api = lost, guests = listOf(atTheEnd))
        reachPhotos(model)
        reachGuidelines(model)
        model.acceptGuidelines()
        runCurrent()
        assertEquals(atTheEnd, model.now().step)
        model.guestsAre(emptyList())
        // Its page has nothing to draw any more: the frame itself shows that sign-up is being finished.
        assertTrue(model.now().finishing)
        assertNull(model.now().step)
        runCurrent()
        assertEquals("a page with a button to go on by", OnboardingStep.Guidelines, model.now().step)
        assertEquals(StepError.Offline, model.now().error)
        lost.lose = false
        model.acceptGuidelines()
        runCurrent()
        assertEquals(AccountStatus.Active, model.now().done?.status)
    }

    @Test
    fun `one switched off while the app was closed is passed over`() = signUp { phone ->
        var model = open(phone, guests = listOf(aheadOfPhotos))
        reachPhotos(model)
        assertEquals(aheadOfPhotos, model.now().step)
        model = closeAndOpen(phone, guests = emptyList())
        assertEquals(OnboardingStep.Photos, model.now().step)
    }
}
