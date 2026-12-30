package app.core.feature.verify

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import app.core.common.Clock
import app.core.media.BlobTransport
import app.core.model.Id
import app.core.model.Me
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.Problem
import app.core.model.UploadTarget
import app.core.model.Verification
import app.core.model.VerificationPrompt
import app.core.model.VerificationStatus
import app.core.model.VerificationTicket
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import java.io.File
import java.io.IOException

/** The server's side of the face check for the tests: where the person [stands], the movements it gives, what it refuses, and all it was asked ([log]). */
internal class FaceApi(private val clock: Clock) : ServerApi by unsupportedApi() {
    val log = mutableListOf<String>()
    var stands = Verification(VerificationStatus.None)
    var prompts = listOf(VerificationPrompt.TurnLeft, VerificationPrompt.Smile)
    var profile = ownProfile()

    /** The account as this phone stored it. */
    var stored: OwnProfile? = null

    /** Holds the answer to a start: the server has counted it, and the network is slow. */
    var slowStart: CompletableDeferred<Unit>? = null
    private val refusals = mutableMapOf<String, ArrayDeque<ApiError>>()
    private var checks = 0
    private var links = 0

    /** The next answers to [question] are these refusals, one after the other. */
    fun refuse(question: String, vararg errors: ApiError) {
        refusals.getOrPut(question) { ArrayDeque() } += errors
    }

    private fun asked(question: String, about: String? = null) {
        log += listOfNotNull(question, about).joinToString(" ")
        refusals[question]?.removeFirstOrNull()?.let { throw it }
    }

    /** What was asked of the face check itself, in order. */
    val asked: List<String> get() = log.filter { it != "me" }

    override suspend fun me(): Fetched<Me> {
        asked("me")
        return Fetched(Me(id = ME, profile = profile), changed = true)
    }

    override suspend fun cachedMe(): Me? = stored?.let { Me(id = ME, profile = it) }

    override suspend fun verification(): Verification {
        asked("read")
        return stands
    }

    override suspend fun startVerification(): VerificationTicket {
        asked("start")
        val id = "c${++checks}"
        val until = clock.now().plusSeconds(3_600)
        stands = Verification(VerificationStatus.Started, checkId = id, expiresAt = until)
        slowStart?.await()
        return VerificationTicket(id, prompts, until)
    }

    override suspend fun verificationUpload(checkId: Id, bytes: Long): UploadTarget {
        asked("link", "$checkId $bytes")
        return UploadTarget("https://uploads.test/f/$checkId/${++links}?X-Amz-Signature=s", headers = mapOf("Content-Type" to "video/mp4"), expiresAt = clock.now().plusSeconds(900))
    }

    override suspend fun submitVerification(checkId: Id): Verification {
        asked("submit", checkId)
        stands = Verification(VerificationStatus.Pending, checkId = checkId, sentAt = clock.now())
        return stands
    }

    companion object {
        const val ME = "me00000000000"

        fun ownProfile(photo: PhotoStatus? = PhotoStatus.Approved, verified: Boolean = false) = OwnProfile(
            id = ME,
            name = "Negar",
            age = 27,
            verified = verified,
            photos = listOfNotNull(photo?.let { OwnPhoto(id = "8001", position = 0, status = it) }),
        )

        fun refusal(status: Int, code: String, vararg members: Pair<String, Any?>): ApiError = ApiError.Http(status, Problem.of(status, code, *members))

        fun offline(): ApiError = ApiError.Network(IOException("unreachable"))

        /** Storage's own refusal: a status, and nothing of the API's in it. */
        fun storageRefusal(status: Int = 403): ApiError = ApiError.Http(status, Problem.parse(status, "<Error><Code>AccessDenied</Code></Error>"))
    }
}

/** Storage: what was put there, what it refuses, and a [gate] that holds an upload half way. */
internal class FaceStorage : BlobTransport {
    val puts = mutableListOf<String>()
    val failures = ArrayDeque<Exception>()
    var gate: CompletableDeferred<Unit>? = null

    override suspend fun put(target: UploadTarget, body: ByteArray, contentType: String, onProgress: (Float) -> Unit) = error("the film goes as a file")

    override suspend fun putFile(target: UploadTarget, file: File, contentType: String, onProgress: (Float) -> Unit) {
        puts += "${target.url.substringBefore('?').substringAfter("/f/")} ${file.length()} $contentType"
        failures.removeFirstOrNull()?.let { throw it }
        onProgress(0.5f)
        gate?.await()
        onProgress(1f)
    }

    override suspend fun get(url: String, maxBytes: Long): ByteArray = error("the film is never fetched")
}

/** A camera that opens after [opens] ms and leaves [bytes] bytes in the file. What it was asked to film is in [films]. */
internal class FakeCamera(private val opens: Long = 0, private val bytes: Int = 1_000, private val end: FilmEnd = FilmEnd.Whole) : FaceCamera {
    val films = mutableListOf<Long>()
    override val sight: FaceSight = FaceSight.Ready

    @Composable
    override fun Picture(modifier: Modifier) = Unit

    override suspend fun film(file: File, millis: Long, rolling: () -> Unit): FilmEnd {
        films += millis
        file.writeBytes(ByteArray(bytes))
        delay(opens)
        rolling()
        delay(millis)
        return end
    }
}
