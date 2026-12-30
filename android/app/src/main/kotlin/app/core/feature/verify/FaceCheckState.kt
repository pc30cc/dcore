package app.core.feature.verify

import androidx.compose.runtime.Immutable
import app.core.feature.profile.orderedPhotos
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.Verification
import app.core.model.VerificationPrompt
import app.core.model.VerificationRefusal
import app.core.model.VerificationStatus
import java.io.File
import java.time.Instant

/** Why the last thing asked for did not happen: a sentence over the button that asks again. */
enum class FaceTrouble {
    Offline,

    /** The server cannot now (`503`), or answered something this build does not know. */
    Busy,

    /** Too much in too short a time (`429 rate_limited`). */
    TooFast,

    /** The server found no file though it was sent, twice. */
    NotArrived,

    /** The film was larger than the server takes. */
    TooHeavy,

    /** The film could not be read. */
    Unreadable,

    /** The hour in which this film could be sent is over. */
    Late,

    /** The film was cut off: the app was left, the camera went to somebody else. */
    CutOff,
}

/** What happens in front of the camera. */
@Immutable
sealed interface Shot {
    /** The person finds their place in the oval, and says when. */
    data object Framing : Shot

    /** They said so; the server is asked for the movements. */
    data object Asking : Shot

    data class Counting(val left: Int) : Shot

    /** The movement [index] of [count], for [millis]. */
    data class Moving(val prompt: VerificationPrompt, val index: Int, val count: Int, val millis: Long) : Shot

    /** All of them were made; the film is being closed. */
    data object Ending : Shot
}

/** Where the person is on the page. */
@Immutable
sealed interface FacePlace {
    /** Nowhere in particular: the page says how things stand ([FaceCheckUi.page]). */
    data object Standing : FacePlace

    /** The camera's permission is missing. [asks]: the system would still put the question. */
    data class NoCamera(val asks: Boolean) : FacePlace

    /** In front of the camera. Each [take] is one film: a new number starts it. */
    data class Filming(val shot: Shot = Shot.Framing, val take: Int = 0) : FacePlace

    /** The film, to look at before it goes. [left]: the page was left with it and came back. */
    data class Looking(val film: File, val left: Boolean = false) : FacePlace

    data class Sending(val film: File, val share: Float) : FacePlace

    /** It did not get through; it waits for another tap. */
    data class Held(val film: File) : FacePlace

    /** The server said there is no approved main photo to compare with. */
    data object NoPhoto : FacePlace

    /** A movement this build cannot ask for. */
    data object OldApp : FacePlace

    /** The face check was switched off meanwhile. */
    data object Closed : FacePlace
}

/** The film that is in hand there: to look at, on its way, or waiting for another try. */
internal val FacePlace.held: File?
    get() = when (this) {
        is FacePlace.Looking -> film
        is FacePlace.Sending -> film
        is FacePlace.Held -> film
        else -> null
    }

/** How the main photo stands, which the film is compared with. */
enum class MainPhoto { Unknown, Approved, InReview, Missing }

/** The main photo's part in the face check: the server compares with the one in the first place, once it is approved. */
internal val OwnProfile.faceCheckPhoto: MainPhoto
    get() = when (orderedPhotos.firstOrNull()?.status) {
        PhotoStatus.Approved -> MainPhoto.Approved
        PhotoStatus.Processing, PhotoStatus.Review -> MainPhoto.InReview
        // A state from a newer server: it is asked, not guessed at.
        PhotoStatus.Unknown -> MainPhoto.Unknown
        PhotoStatus.Rejected, null -> MainPhoto.Missing
    }

/** The page as it is drawn. */
@Immutable
data class FaceCheckUi(
    val place: FacePlace = FacePlace.Standing,
    /** The server's last answer; null until there is one. */
    val said: Verification? = null,
    val trouble: FaceTrouble? = null,
    /** The person's own main photo, for the ring. */
    val photo: OwnPhoto? = null,
    val name: String = "",
    val age: Int? = null,
    val mainPhoto: MainPhoto = MainPhoto.Unknown,
    /** The movements were given and can still be filmed: starting asks for nothing new. */
    val underWay: Boolean = false,
    /** The day's starts are used until then, as a refused start said. */
    val until: Instant? = null,
    /** The film was sent just now. */
    val justSent: Boolean = false,
    /** A yes to celebrate now. */
    val joy: OwnFaceCheck.Joy? = null,
    /** Films lighter: the last one was more than the server takes. */
    val light: Boolean = false,
)

/** What the page says while nobody films. */
@Immutable
sealed interface FacePage {
    data object Reading : FacePage

    data class Unread(val why: FaceTrouble) : FacePage

    /** What it is, how it goes and what becomes of the film. */
    data class Why(val superLike: Boolean) : FacePage

    /** Started once and left without a film: from the start. */
    data object Half : FacePage

    /** Nobody looked in time; it did not count. */
    data class Unseen(val until: Instant?) : FacePage

    data class Waiting(val just: Boolean) : FacePage

    data class Yes(val joy: OwnFaceCheck.Joy?) : FacePage

    data class No(val reason: VerificationRefusal, val text: String?, val until: Instant?) : FacePage

    /** The main photo changed, and the badge went with it. */
    data class Lapsed(val until: Instant?) : FacePage

    data class TooMany(val until: Instant) : FacePage

    /** Nothing to compare with; [waiting]: the photo is there and the team has not said yes yet. */
    data class NoPhoto(val waiting: Boolean) : FacePage

    /** A state this build does not know: its words, if it has any, and nothing to press. */
    data class Other(val text: String?) : FacePage
}

/** What stands on the page at [now]. */
internal fun FaceCheckUi.page(now: Instant): FacePage {
    val answer = said ?: return trouble?.let(FacePage::Unread) ?: FacePage.Reading
    return when (answer.state) {
        VerificationStatus.Verified -> FacePage.Yes(joy)
        VerificationStatus.Pending -> FacePage.Waiting(justSent)
        VerificationStatus.Unknown -> FacePage.Other(answer.reasonText)
        VerificationStatus.Refused, VerificationStatus.Lapsed, VerificationStatus.None, VerificationStatus.Started -> next(answer, now)
    }
}

/** What there is to do after [answer]: a film, once it may be made and there is a photo to compare it with. */
private fun FaceCheckUi.next(answer: Verification, now: Instant): FacePage {
    val until = listOfNotNull(answer.nextStartAt, until).maxOrNull()?.takeIf { it.isAfter(now) && !underWay }
    return when {
        until == null && (mainPhoto == MainPhoto.Missing || mainPhoto == MainPhoto.InReview) -> FacePage.NoPhoto(waiting = mainPhoto == MainPhoto.InReview)
        answer.state == VerificationStatus.Refused -> FacePage.No(answer.reason ?: VerificationRefusal.Unknown, answer.reasonText, until)
        answer.state == VerificationStatus.Lapsed -> FacePage.Lapsed(until)
        answer.expiredAt != null -> FacePage.Unseen(until)
        until != null -> FacePage.TooMany(until)
        answer.state == VerificationStatus.Started -> FacePage.Half
        else -> FacePage.Why(answer.superLike)
    }
}
