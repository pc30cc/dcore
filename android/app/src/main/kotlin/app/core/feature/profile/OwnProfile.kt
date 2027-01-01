package app.core.feature.profile

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.R
import app.core.LocalAppGraph
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.onboarding.LocalPreview
import app.core.feature.onboarding.StepError
import app.core.media.PhotoImage
import app.core.model.CardVideo
import app.core.model.Catalog
import app.core.model.Id
import app.core.model.Me
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.OwnVideo
import app.core.model.Photo
import app.core.model.PhotoStatus
import app.core.model.ProfileCard
import app.core.model.ProfilePrompt
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The account as one's own profile draws it: `GET /v1/me` (revalidated with its ETag, so a repeat read is cheap). */
data class OwnProfileUi(
    val loading: Boolean = true,
    val me: Me? = null,
    val error: StepError? = null,
)

/**
 * Reads the account for one's own profile and the photo that leads to it;
 * [refresh] whenever it comes into view. [cached] is what this phone last
 * read, shown until the answer comes.
 */
class OwnProfileModel(private val api: ServerApi, private val cached: suspend () -> Me? = { null }) : ViewModel() {
    private val _state = MutableStateFlow(OwnProfileUi())
    val state: StateFlow<OwnProfileUi> = _state.asStateFlow()
    private var reading: Job? = null

    fun refresh() {
        if (reading?.isActive == true) return
        _state.update { it.copy(loading = it.me == null, error = null) }
        reading = viewModelScope.launch {
            if (_state.value.me == null) cached()?.let { me -> _state.update { it.copy(loading = false, me = me) } }
            runCatchingUnlessCancelled { api.me().value }
                .onSuccess { me -> _state.update { it.copy(loading = false, me = me, error = null) } }
                .onFailure { e -> _state.update { it.copy(loading = false, error = if (e is ApiError.Network) StepError.Offline else StepError.Failed) } }
        }
    }
}

/** The account's photos in their order. */
internal val OwnProfile.orderedPhotos: List<OwnPhoto> get() = photos.sortedBy { it.position }

/** The photo that leads the profile: the first one with a picture to draw (refused ones never lead). */
internal val OwnProfile.mainPhoto: OwnPhoto? get() = orderedPhotos.firstOrNull { it.status != PhotoStatus.Rejected }

/** Why nobody is shown this account yet: too few of its photos are approved. */
enum class PhotoWait {
    /** The team is looking at them; nothing to do. */
    Looking,
    /** Too few are left after a refusal: another one is needed. */
    NeedsPhoto,
}

/** Null once [PHOTOS_SHOWN] photos are approved: from then on people see the profile. Judged by the photos alone. */
internal fun List<OwnPhoto>.photoWait(): PhotoWait? {
    val approved = count { it.status == PhotoStatus.Approved }
    val coming = count { it.status == PhotoStatus.Review || it.status == PhotoStatus.Processing }
    return when {
        approved >= PHOTOS_SHOWN -> null
        approved + coming >= PHOTOS_SHOWN -> PhotoWait.Looking
        else -> PhotoWait.NeedsPhoto
    }
}

/** The line that says so where one is enough: the preview and the end of the deck. */
internal fun PhotoWait.line(): Int = when (this) {
    PhotoWait.Looking -> R.string.photos_wait_line
    PhotoWait.NeedsPhoto -> R.string.photos_need_line
}

/** As many approved photos as the server asks for before it shows somebody. */
private const val PHOTOS_SHOWN = 2

/**
 * The profile as other people see it ([app.core.feature.card.ProfileDetails]
 * draws it for «پیش‌نمایش»): the photos but refused ones (one the team has
 * not looked at yet is on its way there: drawn from [waiting], the copy this
 * phone uploaded, until the server has its own), the answered prompts in
 * their order but those to a question no longer offered (once a catalogue is
 * read: the server leaves them off the card), the fields that are not kept
 * private, and the video once approved.
 */
internal fun OwnProfile.asSeenByOthers(catalog: Catalog, waiting: (Id) -> String? = { null }): ProfileCard {
    val private = catalog.fields.filter { it.isPrivate }.map { it.id }.toSet()
    val offered = catalog.prompts.map { it.id }.toSet()
    return ProfileCard(
        id = id,
        v = v,
        name = name,
        age = age,
        gender = gender,
        verified = verified,
        intention = intention,
        job = job,
        about = about,
        city = city,
        traveling = traveling,
        photos = orderedPhotos
            .filter { it.status != PhotoStatus.Rejected }
            .mapNotNull { photo ->
                val link = photo.url?.takeIf { it.isNotBlank() } ?: waiting(photo.id)
                link?.let { Photo(photo.id, photo.w, photo.h, photo.blurhash, it) }
            },
        prompts = prompts
            .sortedBy { it.position ?: Int.MAX_VALUE }
            .filter { !it.answer.isNullOrBlank() || it.audioUrl != null }
            .filter { offered.isEmpty() || it.promptId in offered }
            .map { ProfilePrompt(it.promptId, it.answer, it.audioMs, it.audioUrl) },
        fields = fields.filter { it.fieldId !in private },
        video = video?.asSeenByOthers(),
    )
}

/** The account's video as a card carries it: only once approved, with a link to play. */
internal fun OwnVideo.asSeenByOthers(): CardVideo? {
    val link = url?.takeIf { it.isNotBlank() } ?: return null
    if (status != PhotoStatus.Approved) return null
    return CardVideo(url = link, posterUrl = posterUrl.orEmpty(), w = w ?: 0, h = h ?: 0, durationMs = durationMs ?: 0, blurhash = blurhash)
}

/**
 * One of the account's own photos: the server's copy once it has one, else
 * the copy this phone uploaded (a photo still being processed has no URL).
 */
@Composable
internal fun OwnPhotoImage(photo: OwnPhoto, modifier: Modifier = Modifier, alignment: Alignment = Alignment.Center) {
    val url = photo.url
    if (!url.isNullOrBlank()) {
        PhotoImage(Photo(photo.id, photo.w, photo.h, photo.blurhash, url), contentDescription = null, modifier = modifier, alignment = alignment)
    } else {
        val cache = LocalAppGraph.current.photoCache
        val file = remember(photo.id) { cache.file(photo.id) }
        LocalPreview(file, modifier)
    }
}
