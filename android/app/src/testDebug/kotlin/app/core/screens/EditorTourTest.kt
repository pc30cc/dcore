package app.core.screens

import android.Manifest
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Looper
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.onboarding.PhotoTile
import app.core.feature.onboarding.PhotosState
import app.core.feature.onboarding.UploadError
import app.core.feature.profile.EditProfileModel
import app.core.feature.profile.EditSheet
import app.core.feature.profile.EditSheets
import app.core.feature.profile.EditorBar
import app.core.feature.profile.EditorBody
import app.core.feature.profile.OwnPhotos
import app.core.feature.profile.PhotoMosaic
import app.core.feature.profile.ProfileVideoWork
import app.core.feature.profile.SaveOutcome
import app.core.feature.profile.VideoProblem
import app.core.feature.profile.VideoSection
import app.core.feature.profile.VideoStep
import app.core.feature.profile.VideoTrimSheet
import app.core.feature.profile.VoiceAnswers
import app.core.media.ClipResult
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.media.ProfileVideoUploader
import app.core.media.SourceVideo
import app.core.media.TrimWindow
import app.core.media.VideoClipMaker
import app.core.media.VoiceCapture
import app.core.media.VoicePromptUploads
import app.core.media.VoiceTake
import app.core.model.Catalog
import app.core.model.City
import app.core.model.DiscoveryPreferences
import app.core.model.FieldDef
import app.core.model.FieldOption
import app.core.model.Gender
import app.core.model.Id
import app.core.model.Intention
import app.core.model.Me
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.OwnPrompt
import app.core.model.OwnVideo
import app.core.model.PhotoStatus
import app.core.model.ProfileFieldValue
import app.core.model.ProfileLinks
import app.core.model.PromptDef
import app.core.model.TextState
import app.core.net.Fetched
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.net.ServerApi
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowMediaMetadataRetriever
import org.robolectric.shadows.util.DataSource
import java.io.File
import java.time.Duration
import kotlin.math.abs
import kotlin.math.sin

/**
 * One's own editor on its own, in Persian: filled in and read down to its
 * end at every size of phone and type, as a new account has it, with what
 * the team declined, its sheets for the two choices, and its photos on their
 * way up and in the hand.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class EditorTourTest : PictureTour() {

    @get:Rule(order = 2) val folder = TemporaryFolder()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var made: EditProfileModel? = null
    private var sheet by mutableStateOf<EditSheet?>(null)
    override var part = ""

    @After
    fun close() {
        made?.viewModelScope?.cancel()
        scope.cancel()
    }

    @Test @Config(qualifiers = "+fa") fun filledInLight() = walk("full-", full)
    @Test @Config(qualifiers = "+fa-night") fun filledInDark() = walk("full-", full)
    @Test @Config(qualifiers = "+fa", fontScale = 1.5f) fun filledInLargeText() = walk("full-", full)
    @Test @Config(qualifiers = "+fa-w320dp-h640dp-night") fun filledInSmallPhone() = walk("full-", full)

    @Test @Config(qualifiers = "+fa") fun newAccountLight() = walk("new-", bare)
    @Test @Config(qualifiers = "+fa-night") fun newAccountDark() = walk("new-", bare)
    @Test @Config(qualifiers = "+fa") fun declinedLight() = walk("declined-", declined)
    @Test @Config(qualifiers = "+fa-night") fun declinedDark() = walk("declined-", declined)

    private fun walk(name: String, own: OwnProfile) {
        part = name
        open(own)
        write("top")
        val page = compose.onNode(hasScrollAction())
        var last: Bitmap? = null
        for (stop in 1..MOST_STOPS) {
            page.performTouchInput { swipeUp(startY = height * 0.86f, endY = height * 0.16f, durationMillis = 900) }
            compose.waitForIdle()
            val now = screen()
            if (last?.sameAs(now) == true) break
            assertTrue("the page ends", stop < MOST_STOPS)
            save("down-$stop", now)
            last = now
        }
    }

    @Test @Config(qualifiers = "+fa") fun theTwoChoicesLight() = choices()
    @Test @Config(qualifiers = "+fa-night") fun theTwoChoicesDark() = choices()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun theTwoChoicesLargeText() = choices()

    private fun choices() {
        part = "sheet-"
        open(full)
        compose.onNodeWithText(app.getString(R.string.onboarding_goal_title)).performScrollTo().performClick()
        compose.waitForIdle()
        write("goal")
        val sheetOf = hasAnyAncestor(isDialog())
        compose.onNode(hasText(app.getString(R.string.intention_marriage)) and sheetOf).performScrollTo().performClick()
        compose.waitForIdle()
        write("goal-another")
        compose.runOnUiThread { sheet = null }
        compose.waitForIdle()
        compose.onNodeWithText(app.getString(R.string.edit_meets)).performScrollTo().performClick()
        compose.waitForIdle()
        write("meets")
    }

    @Test @Config(qualifiers = "+fa") fun everySheetLight() = sheets()
    @Test @Config(qualifiers = "+fa-night") fun everySheetDark() = sheets()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun everySheetLargeText() = sheets()

    /** Every other sheet: what is written, chosen and allowed. */
    private fun sheets() {
        part = "sheet-"
        open(full)
        val named = listOf(
            "about" to EditSheet.About,
            "job" to EditSheet.Job,
            "answer" to EditSheet.Answer(1, 1),
            "new-answer" to EditSheet.Answer(4, null),
            "height" to EditSheet.Field(1),
            "single" to EditSheet.Field(2),
            "multi" to EditSheet.Field(7),
            "origin" to EditSheet.Field(10),
            "study" to EditSheet.Field(11),
            "allow" to EditSheet.SensitiveAsk(9),
            "instagram" to EditSheet.Instagram,
            "name" to EditSheet.Name,
        )
        for ((name, open) in named) {
            compose.runOnUiThread { sheet = open }
            compose.waitForIdle()
            write(name)
            compose.runOnUiThread { sheet = null }
            compose.waitForIdle()
        }
    }

    /** A number is chosen on the ruler: it follows the finger, a throw carries it on, and it settles on a whole one that is then saved. */
    @Test @Config(qualifiers = "+fa") fun aHeightIsChosenOnTheRuler() {
        part = "ruler-"
        open(full)
        compose.runOnUiThread { sheet = EditSheet.Field(1) }
        compose.waitForIdle()
        val ruler = compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress))
        fun shown() = ruler.fetchSemanticsNode().config[SemanticsProperties.ProgressBarRangeInfo].current
        assertEquals(178f, shown())
        // To the right in Persian, where the larger numbers come from the left.
        ruler.performTouchInput { swipe(center, center + Offset(130f, 0f), durationMillis = 600) }
        compose.waitForIdle()
        val dragged = shown()
        assertTrue("it went up with the finger ($dragged)", dragged > 180f)
        write("dragged")
        ruler.performSemanticsAction(SemanticsActions.SetProgress) { it(183f) }
        compose.waitForIdle()
        assertEquals(183f, shown())
        compose.onNode(hasText(app.getString(R.string.edit_save)) and hasAnyAncestor(isDialog())).performClick()
        compose.waitUntil(5_000) { sheet == null }
        assertEquals(183, made!!.state.value.profile!!.fields.first { it.fieldId == 1 }.number)
    }

    /** A voice answer from the first word to the take that is listened to. */
    @Test @Config(qualifiers = "+fa") fun aVoiceAnswerIsRecordedLight() = recorded()
    @Test @Config(qualifiers = "+fa-night") fun aVoiceAnswerIsRecordedDark() = recorded()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun aVoiceAnswerIsRecordedLargeText() = recorded()

    private fun recorded() {
        part = "voice-"
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        open(full)
        compose.runOnUiThread { sheet = EditSheet.Voice(3, 0) }
        compose.waitForIdle()
        write("there-is-one")
        compose.runOnUiThread { sheet = EditSheet.Voice(5, null) }
        compose.waitForIdle()
        write("ready")
        compose.onNode(hasContentDescription(app.getString(R.string.edit_voice_record))).performClick()
        // Seven seconds of talking, asked for ten times in each.
        repeat(70) { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(100)) }
        compose.waitForIdle()
        write("recording")
        compose.onNode(hasContentDescription(app.getString(R.string.edit_voice_stop))).performClick()
        compose.waitForIdle()
        write("take")
        assertEquals("the take is kept to listen to", 8_000L, made!!.draft.value.take?.durationMs)
    }

    @Test @Config(qualifiers = "+fa") fun theVideosStatesLight() = videoStates()
    @Test @Config(qualifiers = "+fa-night") fun theVideosStatesDark() = videoStates()

    /** The video's card in all it can say: on its way, not through, with the team, on the page, declined. */
    private fun videoStates() {
        part = "clip-"
        fun own(status: PhotoStatus, reason: String? = null) =
            OwnVideo("8106", status, rejectReason = reason, durationMs = 12_000, posterUrl = photo("8106", 0).url.takeIf { status != PhotoStatus.Processing })
        val states = listOf(
            null to ProfileVideoWork.State(VideoStep.Uploading(0.42f)),
            null to ProfileVideoWork.State(VideoStep.Failed(VideoProblem.Offline, canRetry = true)),
            own(PhotoStatus.Processing) to ProfileVideoWork.State(),
            own(PhotoStatus.Review) to ProfileVideoWork.State(),
            own(PhotoStatus.Approved) to ProfileVideoWork.State(),
            own(PhotoStatus.Rejected, "چهره دیده نمی‌شه") to ProfileVideoWork.State(),
        )
        var shown by mutableStateOf(states.take(3))
        show(PHOTOS) {
            Column(Modifier.fillMaxSize().background(AppTheme.template.colors.bg).padding(horizontal = 20.dp)) {
                for ((video, work) in shown) {
                    VideoSection(video, SampleData.config("bazaar", "fa", 1).profileVideo, 1L, work, NoClips, playInline = false, onAdd = {}, onRetry = {}, onDiscard = {}, onDelete = { SaveOutcome.Saved })
                }
            }
        }
        write("on-its-way")
        compose.runOnUiThread { shown = states.drop(3) }
        settle()
        write("with-the-team")
        compose.runOnUiThread { shown = listOf(null to ProfileVideoWork.State(), own(PhotoStatus.Approved) to ProfileVideoWork.State(VideoStep.Uploading(0.7f))) }
        settle()
        write("a-first-and-another")
    }

    @Test @Config(qualifiers = "+fa") fun aLongVideoIsCutLight() = cut()
    @Test @Config(qualifiers = "+fa-night") fun aLongVideoIsCutDark() = cut()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun aLongVideoIsCutLargeText() = cut()

    /** A clip longer than the limit: the frame is moved along its film, and what it holds is what is kept. */
    private fun cut() {
        part = "video-"
        val clip = Uri.parse("content://clips/1")
        val video = SourceVideo(40_000, 720, 1280)
        film(clip, video)
        var kept: TrimWindow? = null
        show(PHOTOS) { VideoTrimSheet(clip, video, maxMs = 15_000, onUse = { kept = it }, onDismiss = {}) }
        settle()
        write("start")
        val frame = compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress))
        frame.performTouchInput { swipe(Offset(40f, centerY), Offset(40f + width * 0.3f, centerY), durationMillis = 400) }
        settle()
        write("moved")
        frame.performSemanticsAction(SemanticsActions.SetProgress) { it(0.4f) }
        compose.waitForIdle()
        compose.onNodeWithText(app.getString(R.string.edit_video_trim_use)).performClick()
        assertEquals(TrimWindow(10_000, 25_000), kept)
    }

    /** The pictures the phone reads out of [clip], whatever number of them a strip this wide asks for. */
    private fun film(clip: Uri, video: SourceVideo) {
        val side = (FILM_HIGH * app.resources.displayMetrics.density).toInt() * 2
        val pictures = PHOTOS.values.distinct().mapNotNull { gallery(it) }.map { Bitmap.createScaledBitmap(it, side * 3 / 4, side, true) }
        if (pictures.isEmpty()) return
        val source = DataSource.toDataSource(app, clip)
        for (count in 1..FILM_MOST) {
            for (index in 0 until count) {
                val at = video.durationMs * 1_000 * (2 * index + 1) / (2 * count)
                ShadowMediaMetadataRetriever.addScaledFrame(source, at, side, side, pictures[index * pictures.size / count])
            }
        }
    }

    /** What is read off the main thread is there. */
    private fun settle() = repeat(20) {
        Thread.sleep(25)
        compose.waitForIdle()
    }

    /** A photo held comes along with the finger, the others make room for it, and it stays where it is let go. */
    @Test @Config(qualifiers = "+fa") fun aPhotoIsMovedToTheFrontLight() = moved()
    @Test @Config(qualifiers = "+fa-night") fun aPhotoIsMovedToTheFrontDark() = moved()

    private fun moved() {
        part = "hand-"
        val moves = mutableListOf<Pair<Int, Int>>()
        val ids = listOf("8101", "8102", "8103", "8104", "8105")
        var photos by mutableStateOf(PhotosState(tiles = ids.mapIndexed { i, id -> PhotoTile.Uploaded(photo(id, i), null) }))
        show(PHOTOS) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg).padding(20.dp)) {
                PhotoMosaic(
                    photos,
                    onAdd = {},
                    onRetry = {},
                    onMove = { from, to ->
                        moves += from to to
                        photos = photos.copy(tiles = photos.tiles.toMutableList().apply { add(to, removeAt(from)) })
                    },
                    onRemove = {},
                )
            }
        }
        write("rest")
        fun centre(position: Int): Offset {
            val said = app.getString(R.string.photo_position, position, ids.size)
            val bounds = compose.onNode(hasContentDescription(said, substring = true)).fetchSemanticsNode().boundsInRoot
            return bounds.center
        }
        // The paused clock carries no change of state into the composition on its own.
        fun advance(ms: Long) {
            Snapshot.sendApplyNotifications()
            compose.mainClock.advanceTimeBy(ms)
        }
        val from = centre(4)
        val over = centre(2)
        val main = centre(1)
        val root = compose.onNode(isRoot())
        compose.mainClock.autoAdvance = false
        root.performTouchInput { down(from) }
        advance(700)
        root.performTouchInput { moveBy(Offset(0f, -12f)) }
        advance(300)
        write("held")
        root.performTouchInput { moveTo(over + Offset(20f, 40f)) }
        advance(500)
        write("over-the-second")
        root.performTouchInput { moveTo(main) }
        advance(96)
        write("on-its-way")
        advance(500)
        write("over-the-main")
        root.performTouchInput { up() }
        advance(64)
        write("let-go")
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        write("landed")
        assertEquals("one move, from its place to the first", listOf(3 to 0), moves)
        assertEquals(listOf("8104", "8101", "8102", "8103", "8105"), photos.uploaded.map { it.id })
    }

    @Test @Config(qualifiers = "+fa") fun photosOnTheirWayLight() = onTheirWay()
    @Test @Config(qualifiers = "+fa-night") fun photosOnTheirWayDark() = onTheirWay()
    @Test @Config(qualifiers = "+fa", fontScale = 1.5f) fun photosOnTheirWayLargeText() = onTheirWay()

    private fun onTheirWay() {
        part = "photos-"
        val mine = files()
        var photos by mutableStateOf(PhotosState())
        show(PHOTOS) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg).padding(20.dp)) { PhotoMosaic(photos, {}, {}, { _, _ -> }, {}) }
        }
        write("none")
        photos = PhotosState(
            tiles = listOf(
                PhotoTile.Uploaded(photo("8101", 0, PhotoStatus.Review), null),
                PhotoTile.Uploaded(photo("8102", 1), null),
                PhotoTile.Uploaded(photo("8103", 2, PhotoStatus.Rejected), null),
                PhotoTile.Uploading("l:1", 3, 0.62f, mine?.getOrNull(0)),
                PhotoTile.Failed("l:2", 4, UploadError.Failed, mine?.getOrNull(1)),
            ),
        )
        // This phone's own copies are read off the main thread.
        settle()
        write("every-kind")
        photos = PhotosState(tiles = (1..9).map { PhotoTile.Uploaded(photo("810$it", it - 1), null) })
        compose.waitForIdle()
        write("nine")
    }

    private fun files() = TourPhotos.files("people/arash-3.jpg", "people/arash-4.jpg")?.mapIndexed { i, bytes -> folder.newFile("mine-$i.jpg").apply { writeBytes(bytes) } }

    private fun open(own: OwnProfile) {
        val config = SampleData.config("bazaar", "fa", 1).copy(catalog = catalog)
        val sample = SampleApi(clock = Clock.System)
        val api = object : ServerApi by sample {
            override suspend fun me(): Fetched<Me> =
                Fetched(sample.me().value.copy(profile = own, preferences = DiscoveryPreferences(interestedIn = listOf(Gender.Man))), changed = true)
        }
        val photos = OwnPhotos(api, PhotoUploader(api, sample, Clock.System, Diag.Silent), LocalPhotoCache(folder.newFolder()), scope, Diag.Silent)
        val video = ProfileVideoWork(
            ProfileVideoUploader(api, sample, Clock.System, Diag.Silent),
            NoClips,
            scope,
            Diag.Silent,
            configVersion = { 1L },
            refreshConfig = {},
            remove = { api.deleteProfileVideo() },
        )
        val model = EditProfileModel(api, photos, Clock.System, voice = VoiceAnswers(Microphone(), NoUploads), video = video) { config }.also { made = it }
        show(PHOTOS) { CompositionLocalProvider(LocalIoDispatcher provides Dispatchers.Main) { Editor(model) } }
        compose.waitUntil(5_000) { model.state.value.profile != null }
        compose.waitForIdle()
    }

    @Composable
    private fun Editor(model: EditProfileModel) {
        val state by model.state.collectAsState()
        val profile = state.profile
        Column(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) {
            EditorBar(onBack = {}, onPreview = {})
            if (profile != null) EditorBody(model, profile, catalog, SampleData.config("bazaar", "fa", 1).profileVideo, playVideo = false) { sheet = it }
        }
        if (profile != null) EditSheets(sheet, model, profile, catalog, saving = false) { sheet = it }
    }

    private object NoClips : VideoClipMaker {
        override suspend fun probe(source: Uri): SourceVideo? = null
        override suspend fun make(source: Uri, video: SourceVideo, window: TrimWindow): ClipResult = ClipResult.Unreadable
        override suspend fun newCapture(): Pair<File, Uri>? = null
        override fun discard(file: File) = Unit
    }

    /** Hears someone who talks in phrases, a tenth of a second each time it is asked. */
    private class Microphone : VoiceCapture {
        private var asked = 0
        override var recording = false
        override fun start(onMaxReached: () -> Unit): Boolean {
            asked = 0
            recording = true
            return true
        }
        override fun stop(): VoiceTake? {
            recording = false
            return VoiceTake("take-1.m4a", "audio/mp4", 8_000)
        }
        override fun cancel() {
            recording = false
        }
        override fun elapsedMs() = 100L * asked++
        override fun level() = (abs(sin(asked * 0.23f)) * (0.55f + 0.45f * sin(asked * 1.7f))).let { it * it } * 0.6f
    }

    private object NoUploads : VoicePromptUploads {
        override suspend fun upload(take: VoiceTake): Id = error("nothing is recorded here")
        override suspend fun discard(take: VoiceTake) = Unit
        override suspend fun preview(take: VoiceTake): File? = null
    }

    private companion object {
        const val MOST_STOPS = 12

        /** One woman's page from the design's gallery. */
        val PHOTOS = mapOf(
            "8101" to "people/page-1.jpg",
            "8102" to "people/page-2.jpg",
            "8103" to "people/page-4.jpg",
            "8104" to "people/page-3.jpg",
            "8105" to "people/page-6.jpg",
            "8106" to "people/page-5.jpg",
            "8107" to "people/p-negar.jpg",
            "8108" to "people/p-kiana.jpg",
            "8109" to "people/p-hasti.jpg",
        )

        /** The strip's height in dp, and the most pictures it asks for. */
        const val FILM_HIGH = 56
        const val FILM_MOST = 14

        fun gallery(name: String): Bitmap? =
            System.getenv("GALLERY_PHOTOS")?.let { File(it, name) }?.takeIf { it.isFile }?.let { BitmapFactory.decodeFile(it.path) }

        fun photo(id: String, position: Int, status: PhotoStatus = PhotoStatus.Approved) =
            OwnPhoto(id, position, status, w = 1080, h = 1350, blurhash = "", url = "https://media.example.com/p/$id/1/640.webp")

        /** So many that the sheet is a list with a search over it. */
        val STUDIES = listOf(
            "ادبیات فارسی", "اقتصاد", "برق", "پرستاری", "پزشکی", "تاریخ", "جامعه‌شناسی", "حسابداری", "حقوق", "داروسازی", "دندان‌پزشکی", "روان‌شناسی",
            "ریاضی", "زبان انگلیسی", "شیمی", "عمران", "فیزیک", "کامپیوتر", "گرافیک", "مدیریت", "معماری", "مکانیک", "موسیقی", "نقاشی",
        )

        val catalog = Catalog(
            fields = listOf(
                FieldDef(1, "height", "قد", "number", min = 120, max = 230, unit = "cm"),
                FieldDef(2, "education", "تحصیلات", "single", options = listOf(FieldOption(21, "کارشناسی"), FieldOption(22, "کارشناسی ارشد"))),
                FieldDef(3, "smoking", "سیگار", "single", options = listOf(FieldOption(31, "نمی‌کشم"), FieldOption(32, "گاهی"))),
                FieldDef(4, "kids", "بچه", "single", options = listOf(FieldOption(41, "بچه ندارم"), FieldOption(42, "بچه دارم"))),
                FieldDef(5, "personality", "شخصیت", "single", options = listOf(FieldOption(51, "درون‌گرا"), FieldOption(52, "برون‌گرا"))),
                FieldDef(6, "birth_month", "ماه تولد", "single", options = listOf(FieldOption(61, "مهر"), FieldOption(62, "دی"))),
                FieldDef(7, "languages", "زبان‌ها", "multi", options = listOf(FieldOption(71, "فارسی"), FieldOption(72, "ترکی"), FieldOption(73, "انگلیسی"))),
                FieldDef(9, "religion", "دین", "text", isPrivate = true, sensitive = true),
                FieldDef(10, "origin", "اصالتاً اهل", "place"),
                FieldDef(11, "study", "رشته‌ی تحصیلی", "single", options = STUDIES.mapIndexed { i, name -> FieldOption(1101 + i, name) }),
            ),
            prompts = listOf(
                PromptDef(1, "بهترین سفری که رفتم…"),
                PromptDef(2, "یه روز عالی یعنی…"),
                PromptDef(3, "با صدای خودم…", category = "voice"),
                PromptDef(4, "محاله باهام موافق باشی که…"),
                PromptDef(5, "با صدای خودم بشنو…", category = "voice"),
            ),
        )

        /** Nearly everything filled in: one question and a photo are left. */
        val full = OwnProfile(
            id = "rreader2kq7xm",
            name = "نگار",
            age = 27,
            gender = Gender.Woman,
            intention = Intention.Serious,
            job = "طراح صنعتی",
            about = "روزها چیزهایی می‌سازم که مردم هر روز دستشون می‌گیرن، عصرها دنبال کتاب‌فروشی‌های قدیمی‌ام. آخر هفته‌ها هم یا کوهم یا دارم برای کوه نقشه می‌کشم.",
            city = City(112931, "تهران", "IR"),
            photos = listOf(photo("8101", 0), photo("8102", 1), photo("8103", 2), photo("8104", 3, PhotoStatus.Review), photo("8105", 4)),
            prompts = listOf(
                OwnPrompt(3, position = 0, answer = null, status = TextState.Checking, audioMs = 23_000, audioUrl = "https://media.example.com/a/8101/1.m4a"),
                OwnPrompt(1, position = 1, answer = "یه هفته کوه‌پیمایی دور ماسوله، با یه کوله", status = TextState.Approved),
            ),
            fields = listOf(
                ProfileFieldValue(1, number = 178),
                ProfileFieldValue(2, option = 22),
                ProfileFieldValue(3, option = 31),
                ProfileFieldValue(7, options = listOf(71, 73)),
                ProfileFieldValue(10, text = "c:115019", place = "شیراز"),
            ),
            links = ProfileLinks(instagram = "negar.makes"),
            completeness = 74,
        )

        /** Just signed up: two photos, and nothing said yet. */
        val bare = OwnProfile(id = "rreader2kq7xm", name = "نگار", age = 27, gender = Gender.Woman, photos = listOf(photo("8101", 0), photo("8102", 1, PhotoStatus.Review)), completeness = 20)

        /** What the team said no to, each with its reason. */
        val declined = full.copy(
            nameRejectReason = "راه تماس یا لینک",
            textState = TextState.Rejected,
            textRejectReason = "راه تماس یا لینک",
            photos = listOf(photo("8101", 0), photo("8102", 1, PhotoStatus.Rejected).copy(rejectReason = "چهره دیده نمی‌شه"), photo("8103", 2)),
            prompts = listOf(
                OwnPrompt(3, position = 0, answer = null, status = TextState.Rejected, rejectReason = "صدا واضح نیست", audioMs = 23_000, audioUrl = "https://media.example.com/a/8101/1.m4a"),
                OwnPrompt(1, position = 1, answer = "بیا تو اینستا بهت بگم", status = TextState.Rejected, rejectReason = "راه تماس یا لینک"),
                OwnPrompt(2, position = 2, answer = "صبح زود دوچرخه، عصر کتاب‌فروشی", status = TextState.Approved),
            ),
            completeness = 100,
        )
    }
}
