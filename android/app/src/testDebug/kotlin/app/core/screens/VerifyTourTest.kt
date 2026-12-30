package app.core.screens

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.feature.profile.OwnPhotoImage
import app.core.feature.profile.mainPhoto
import app.core.feature.verify.FaceActions
import app.core.feature.verify.FaceCamera
import app.core.feature.verify.FaceCheckScreen
import app.core.feature.verify.FaceCheckUi
import app.core.feature.verify.FacePlace
import app.core.feature.verify.FaceSight
import app.core.feature.verify.FaceTrouble
import app.core.feature.verify.FilmEnd
import app.core.feature.verify.MainPhoto
import app.core.feature.verify.OwnFaceCheck
import app.core.feature.verify.Shot
import app.core.feature.verify.StageTools
import app.core.model.Verification
import app.core.model.VerificationPrompt
import app.core.model.VerificationRefusal
import app.core.model.VerificationStatus
import app.core.net.SampleData
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Instant

/**
 * Every state of the face check, to be looked at: its standing pages and
 * its answers, and what happens in front of the camera, with a still
 * photo where the phone's camera and the film would be.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class VerifyTourTest : PictureTour() {
    override val part = "f"

    private val me = SampleData.ownProfile().copy(name = "نگار", age = 27)
    private val base = FaceCheckUi(photo = me.mainPhoto, name = me.name, age = me.age, mainPhoto = MainPhoto.Approved)
    private var ui by mutableStateOf(base)
    private var muted by mutableStateOf(false)
    private var sight by mutableStateOf(FaceSight.Ready)

    /** A still in place of the camera's picture. */
    private inner class StillCamera : FaceCamera {
        override val sight: FaceSight get() = this@VerifyTourTest.sight

        @Composable
        override fun Picture(modifier: Modifier) = Still(modifier)

        override suspend fun film(file: File, millis: Long, rolling: () -> Unit): FilmEnd = FilmEnd.Whole
    }

    @Composable
    private fun Still(modifier: Modifier) = OwnPhotoImage(base.photo!!, modifier)

    private fun tour(states: List<Pair<String, FaceCheckUi>>, after: Long = 900) {
        compose.mainClock.autoAdvance = false
        ui = states.first().second
        val camera = StillCamera()
        show(PEOPLE) {
            FaceCheckScreen(
                ui = ui,
                now = NOW,
                tools = StageTools(camera = { camera }, film = { _, modifier -> Still(modifier) }),
                actions = FaceActions(),
                onFilm = {},
                modifier = Modifier.fillMaxSize(),
                muted = muted,
            )
        }
        for ((name, state) in states) {
            ui = state
            muted = name == MUTED
            compose.mainClock.advanceTimeBy(after)
            compose.waitForIdle()
            write(name)
        }
    }

    private fun said(answer: Verification, change: FaceCheckUi.() -> FaceCheckUi = { this }) = base.copy(said = answer).change()

    private fun answers() = listOf(
        "why" to said(Verification(VerificationStatus.None)),
        "why-gift" to said(Verification(VerificationStatus.None, superLike = true)),
        "half" to said(Verification(VerificationStatus.Started)),
        "unseen" to said(Verification(VerificationStatus.None, expiredAt = NOW.minusSeconds(3_600))),
        "waiting-just" to said(Verification(VerificationStatus.Pending)) { copy(justSent = true) },
        "waiting" to said(Verification(VerificationStatus.Pending)),
        MUTED to said(Verification(VerificationStatus.Pending)),
        "worn" to said(Verification(VerificationStatus.Verified)),
        "no-unclear" to no(VerificationRefusal.Unclear, "صورتت توی ویدیو واضح نبود."),
        "no-person" to no(VerificationRefusal.NotSamePerson, "چهره‌ی توی ویدیو با عکس‌هات یکی نبود."),
        "no-prompts" to no(VerificationRefusal.PromptsNotFollowed, "حرکت‌هایی که خواستیم توی ویدیو نبود."),
        "no-closed" to no(VerificationRefusal.SeveralPeople, "بیشتر از یه نفر توی ویدیو بود.", NOW.plusSeconds(20 * 3_600)),
        "lapsed" to said(Verification(VerificationStatus.Lapsed, decidedAt = NOW)),
        "many" to said(Verification(VerificationStatus.None, nextStartAt = NOW.plusSeconds(3 * 3_600))),
        "no-photo" to said(Verification(VerificationStatus.None)) { copy(mainPhoto = MainPhoto.Missing) },
        "photo-waits" to said(Verification(VerificationStatus.None)) { copy(mainPhoto = MainPhoto.InReview) },
        "unread" to base.copy(trouble = FaceTrouble.Offline),
        "other" to said(Verification(VerificationStatus.Unknown)),
        "camera-asks" to base.copy(place = FacePlace.NoCamera(asks = true)),
        "camera-refused" to base.copy(place = FacePlace.NoCamera(asks = false)),
        "old-app" to base.copy(place = FacePlace.OldApp),
    )

    private fun no(reason: VerificationRefusal, words: String, until: Instant? = null) =
        said(Verification(VerificationStatus.Refused, reason = reason, reasonText = words, nextStartAt = until))

    private fun shots() = listOf(
        "frame" to filming(Shot.Framing),
        "frame-trouble" to filming(Shot.Framing).copy(trouble = FaceTrouble.CutOff),
        "asking" to filming(Shot.Asking),
        "count" to filming(Shot.Counting(3)),
        "right" to moving(VerificationPrompt.TurnRight, 0),
        "smile" to moving(VerificationPrompt.Smile, 1),
        "left" to moving(VerificationPrompt.TurnLeft, 0),
        "blink" to moving(VerificationPrompt.Blink, 1),
        "ending" to filming(Shot.Ending),
        "look" to base.copy(place = FacePlace.Looking(FILM)),
        "look-left" to base.copy(place = FacePlace.Looking(FILM, left = true)),
        "sending" to base.copy(place = FacePlace.Sending(FILM, 0.42f)),
        "held" to base.copy(place = FacePlace.Held(FILM), trouble = FaceTrouble.Offline),
    )

    private fun filming(shot: Shot) = base.copy(place = FacePlace.Filming(shot, take = 0))

    private fun moving(prompt: VerificationPrompt, index: Int) = filming(Shot.Moving(prompt, index, 2, 4_000))

    private fun yes() {
        val yes = said(Verification(VerificationStatus.Verified, decidedAt = NOW)) { copy(joy = OwnFaceCheck.Joy(superLike = true)) }
        tour(listOf("yes-early" to yes), after = 760)
        compose.mainClock.advanceTimeBy(1_600)
        write("yes")
    }

    @Test
    @Config(qualifiers = "+fa")
    fun answersLight() = tour(answers())

    @Test
    @Config(qualifiers = "+fa-night")
    fun answersDark() = tour(answers())

    @Test
    @Config(qualifiers = "+fa", fontScale = 1.5f)
    fun answersLarge() = tour(answers())

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp-xhdpi")
    fun answersSmall() = tour(answers())

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp-night-xhdpi", fontScale = 1.5f)
    fun answersSmallLarge() = tour(answers())

    @Test
    @Config(qualifiers = "+fa")
    fun shotsLight() = tour(shots())

    @Test
    @Config(qualifiers = "+fa-night")
    fun shotsDark() = tour(shots())

    @Test
    @Config(qualifiers = "+fa-night", fontScale = 1.5f)
    fun shotsLarge() = tour(shots())

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp-night-xhdpi")
    fun shotsSmall() = tour(shots())

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f)
    fun shotsSmallLarge() = tour(shots())

    @Test
    @Config(qualifiers = "+fa")
    fun yesLight() = yes()

    @Test
    @Config(qualifiers = "+fa-night")
    fun yesDark() = yes()

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f)
    fun yesSmallLarge() = yes()

    @Test
    @Config(qualifiers = "+fa")
    fun leavingLight() = leaving()

    @Test
    @Config(qualifiers = "+fa-night")
    fun leavingDark() = leaving()

    /** The question before a film that was not sent goes. */
    private fun leaving() {
        tour(listOf("not-yet" to base.copy(place = FacePlace.Looking(FILM))))
        compose.onNode(hasContentDescription(app.getString(R.string.action_back))).performSemanticsAction(SemanticsActions.OnClick)
        compose.mainClock.advanceTimeBy(900)
        write("leaving")
    }

    @Test
    @Config(qualifiers = "+fa-night")
    fun cameraDark() {
        sight = FaceSight.Taken
        tour(listOf("camera-taken" to filming(Shot.Framing)))
        sight = FaceSight.Opening
        compose.mainClock.advanceTimeBy(700)
        write("camera-opens")
        sight = FaceSight.Missing
        compose.mainClock.advanceTimeBy(700)
        write("camera-missing")
    }

    private companion object {
        val PEOPLE = mapOf("8001" to "people/p-arash.jpg")
        val NOW: Instant = Instant.parse("2026-12-30T11:00:00Z")
        val FILM = File("film.mp4")

        /** The phone keeps the app's notifications away. */
        const val MUTED = "waiting-muted"
    }
}
