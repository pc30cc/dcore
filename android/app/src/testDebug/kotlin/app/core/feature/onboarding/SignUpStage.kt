package app.core.feature.onboarding

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.auth.AuthGate
import app.core.feature.legal.LegalAcceptance
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.model.AccountStatus
import app.core.model.AuthUser
import app.core.model.DeviceInfo
import app.core.model.Gender
import app.core.model.Intention
import app.core.model.LegalVersions
import app.core.model.OtpStartRequest
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.storage.MemorySecretStore
import app.core.store.ExternalSignIn
import app.core.store.SmsCodeReceiver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.LocalDate

/**
 * Sign-up on the sample backend for a test that draws its pages without
 * walking to them: the view model of a new account, and the state a page is
 * drawn from with everything before it filled in.
 */
internal class SignUpStage(pictures: File, language: String = "fa") {
    val api = SampleApi(clock = Clock.System, signedIn = false)
    private val config = SampleData.config("bazaar", language, 1)

    val model: OnboardingViewModel = run {
        val legal = LegalAcceptance(MemorySecretStore(), Clock.System)
        runBlocking {
            legal.accept(LegalVersions())
            val challenge = api.startOtp(OtpStartRequest("+989127654321", language))
            api.verifyOtp(challenge.challengeId, SampleData.CODE, DeviceInfo("Test", "16", "1.0", language))
        }
        OnboardingViewModel(
            api = api,
            gate = AuthGate(api, ExternalSignIn.None, SmsCodeReceiver.None, CoroutineScope(SupervisorJob() + Dispatchers.Main), Diag.Silent),
            legal = legal, clock = Clock.System, diag = Diag.Silent,
            drafts = SignUpDrafts(MemorySecretStore()),
            config = { config },
            uploader = PhotoUploader(api, api, Clock.System, Diag.Silent),
            photoCache = LocalPhotoCache(pictures),
            notificationsAskable = { true },
        )
    }

    /** The page of [step], [position] of [COUNT], as somebody has it who has answered everything up to and on it. */
    fun at(step: SignUpStop?, position: Int = 1): OnboardingUiState = OnboardingUiState(
        loading = false,
        step = step,
        position = position,
        count = COUNT,
        canGoBack = position > 1,
        name = "آرش",
        birthDate = LocalDate.of(1998, 4, 3),
        gender = Gender.Man,
        interestedIn = setOf(Gender.Woman),
        intention = Intention.Serious,
        prompts = listOf(PromptAnswer(2, "صبح زود کوه، بعدش یک چای داغ")),
        fields = mapOf(1 to FieldAnswer(number = 178), 2 to FieldAnswer(option = 21)),
        config = config,
    )

    /** Signed up, and in the city the first card says. */
    fun done(name: String = "آرش"): OnboardingUiState = at(null, COUNT).copy(
        name = name,
        location = LocationPhase.Set(SampleData.city(112931), "IR"),
        done = AuthUser("u", AccountStatus.Active, 0),
    )

    /** Two pictures on their way up, and then up. */
    fun addPhotos() {
        for ((top, bottom) in listOf(0xFF8EC5FC to 0xFF6B7FD7, 0xFFFFD3A5 to 0xFFFD6585)) model.photos.add(picture(top.toInt(), bottom.toInt()))
    }

    /** A sky and a hill: nobody. */
    private fun picture(top: Int, bottom: Int): ByteArray {
        val bitmap = Bitmap.createBitmap(1080, 1350, Bitmap.Config.ARGB_8888)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        Canvas(bitmap).run {
            paint.shader = LinearGradient(0f, 0f, 0f, 1350f, top, bottom, Shader.TileMode.CLAMP)
            drawRect(0f, 0f, 1080f, 1350f, paint)
            paint.shader = null
            paint.color = 0xFF2E5E6B.toInt()
            drawCircle(300f, 1650f, 760f, paint)
            paint.color = 0xFFFFF4D6.toInt()
            drawCircle(780f, 330f, 120f, paint)
        }
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
    }

    companion object {
        const val COUNT = 12
    }
}
