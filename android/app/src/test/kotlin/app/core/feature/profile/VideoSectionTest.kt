package app.core.feature.profile

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.ClipResult
import app.core.media.LocalRemoteImages
import app.core.media.LocalUnmeteredNetwork
import app.core.model.OwnVideo
import app.core.model.PhotoStatus
import app.core.model.ProfileVideoConfig
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The editor's «ویدیو» section in each state, with what it offers and what
 * its tile tells TalkBack; Delete asks first; Persian lays it out from the
 * right, and Turkish at 1.3x fits every new text whole.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h800dp")
class VideoSectionTest {

    @get:Rule val compose = createComposeRule()

    private val on = ProfileVideoConfig(enabled = true, maxSeconds = 15)
    private val shown = "https://media.test/v/v1/720.mp4?sig=a"
    private val poster = "https://media.test/v/v1/poster.webp?sig=a"
    private var retries = 0
    private var discards = 0
    private var deletes = 0
    private val added = mutableListOf<suspend () -> ClipResult>()

    private fun show(
        video: OwnVideo? = null,
        config: ProfileVideoConfig = on,
        configV: Long = 1,
        work: ProfileVideoWork.State = ProfileVideoWork.State(),
    ) {
        compose.setContent {
            AppTheme(template = Templates.Neon) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalUnmeteredNetwork provides false) {
                    Column(Modifier.padding(horizontal = 20.dp)) {
                        VideoSection(
                            video = video,
                            config = config,
                            configV = configV,
                            work = work,
                            clips = null,
                            playInline = true,
                            onAdd = { added += it },
                            onRetry = { retries++ },
                            onDiscard = { discards++ },
                            onDelete = {
                                deletes++
                                SaveOutcome.Saved
                            },
                        )
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun tileState(): String? =
        compose.onNodeWithContentDescription("Your video").fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription)

    private fun absent(text: String) = compose.onAllNodesWithText(text).assertCountEquals(0)

    @Test
    fun withVideosOnAndNoneYetItOffersRecordAndChoose() {
        show()
        compose.onNodeWithText("Video").assertExists()
        compose.onNodeWithText("Add a short video").assertExists()
        compose.onNodeWithText("Up to 15 seconds", substring = true).assertExists()
        compose.onNodeWithText("Record").assertExists()
        compose.onNodeWithText("Choose").assertExists()
        assertEquals("Add a short video", tileState())
    }

    @Test
    fun withVideosOffAndNoneTheSectionIsNotThere() {
        show(config = ProfileVideoConfig(enabled = false))
        absent("Video")
        absent("Add a short video")
    }

    @Test
    fun aRefusalBecauseVideosAreOffSaysSoAndHidesTheAdd() {
        show(work = ProfileVideoWork.State(offAt = 1), configV = 1)
        compose.onNodeWithText("Videos can’t be added right now.").assertExists()
        absent("Record")
        absent("Choose")
    }

    /** Delete, through its confirmation; true when the delete was asked for. */
    private fun deleteThroughTheDialog(): Boolean {
        val before = deletes
        compose.onNodeWithText("Delete").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Delete your video?").assertExists()
        assertEquals("nothing deleted before the answer", before, deletes)
        compose.onAllNodesWithText("Delete").onLast().performClick()
        compose.waitForIdle()
        return deletes == before + 1
    }

    @Test
    fun whileProcessedItSaysSoAndCanStillBeReplacedOrDeleted() {
        show(video = OwnVideo("v1", PhotoStatus.Processing, durationMs = 9_000))
        compose.onNodeWithText("Getting it ready…").assertExists()
        assertEquals("Getting it ready…", tileState())
        absent("Record")
        compose.onNodeWithText("Replace").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Record").assertExists()
        compose.onNodeWithText("Choose").assertExists()
        assertTrue(deleteThroughTheDialog())
    }

    @Test
    fun inReviewItSaysWaitingForReviewAndCanStillBeReplacedOrDeleted() {
        show(video = OwnVideo("v1", PhotoStatus.Review, durationMs = 9_000, w = 720, h = 1280, posterUrl = poster, url = shown))
        compose.onNodeWithText("Waiting for review").assertExists()
        assertEquals("Waiting for review", tileState())
        compose.onNodeWithText("Replace").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Record").assertExists()
        compose.onNodeWithText("Choose").assertExists()
        assertTrue(deleteThroughTheDialog())
    }

    @Test
    fun withVideosOffAVideoInReviewCanStillBeDeletedNotReplaced() {
        show(video = OwnVideo("v1", PhotoStatus.Review, durationMs = 9_000), config = ProfileVideoConfig(enabled = false))
        compose.onNodeWithText("Waiting for review").assertExists()
        absent("Replace")
        assertTrue(deleteThroughTheDialog())
    }

    @Test
    fun approvedPlaysInTheTileAndOffersReplaceAndDelete() {
        show(video = OwnVideo("v1", PhotoStatus.Approved, durationMs = 9_000, w = 720, h = 1280, posterUrl = poster, url = shown))
        compose.onNodeWithText("On your profile").assertExists()
        assertEquals("On your profile", tileState())
        // Not on an unmetered network here: the poster with its play button.
        compose.onNodeWithContentDescription("Play video").assertExists()
        absent("Record")
        compose.onNodeWithText("Replace").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Record").assertExists()
        compose.onNodeWithText("Choose").assertExists()
        compose.onNodeWithText("Delete").assertExists()
    }

    @Test
    fun rejectedSaysWhyAndOffersReplaceAndDelete() {
        show(video = OwnVideo("v1", PhotoStatus.Rejected, rejectReason = "The video shows someone else."))
        compose.onNodeWithText("Not approved: The video shows someone else.").assertExists()
        compose.onNodeWithText("Replace").assertExists()
        compose.onNodeWithText("Delete").assertExists()
    }

    @Test
    fun rejectedWithoutAReasonSaysItPlainly() {
        show(video = OwnVideo("v1", PhotoStatus.Rejected))
        compose.onNodeWithText("Not approved. Replace it to try again.").assertExists()
    }

    @Test
    fun deleteAsksFirst() {
        show(video = OwnVideo("v1", PhotoStatus.Approved, posterUrl = poster, url = shown))
        compose.onNodeWithText("Delete").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Delete your video?").assertExists()
        assertEquals(0, deletes)
        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        assertEquals(0, deletes)

        compose.onNodeWithText("Delete").performClick()
        compose.waitForIdle()
        compose.onAllNodesWithText("Delete").onLast().performClick()
        compose.waitForIdle()
        assertEquals(1, deletes)
    }

    @Test
    fun whileSendingItShowsTheShareAndOffersNoAdd() {
        show(work = ProfileVideoWork.State(VideoStep.Uploading(0.42f)))
        compose.onNodeWithText("Uploading… 42%").assertExists()
        assertEquals("Uploading… 42%", tileState())
        absent("Record")
    }

    @Test
    fun aFailureThatKeptTheClipOffersTryAgainAndDiscard() {
        show(work = ProfileVideoWork.State(VideoStep.Failed(VideoProblem.Offline, canRetry = true)))
        compose.onNodeWithText("Your video didn’t upload. Check your connection.").assertExists()
        compose.onNodeWithText("Try again").performClick()
        compose.onNodeWithText("Discard").performClick()
        compose.waitForIdle()
        assertEquals(1, retries)
        assertEquals(1, discards)
    }

    @Test
    fun whileANewClipIsOnItsWayTheVideoThereCanStillBeDeleted() {
        val review = OwnVideo("v1", PhotoStatus.Review, durationMs = 9_000)
        show(video = review, work = ProfileVideoWork.State(VideoStep.Uploading(0.3f)))
        compose.onNodeWithText("Uploading… 30%").assertExists()
        absent("Replace")
        assertTrue(deleteThroughTheDialog())
    }

    @Test
    fun aFailureThatKeptTheClipStillOffersDeletingTheVideoThere() {
        show(video = OwnVideo("v1", PhotoStatus.Approved, posterUrl = poster, url = shown), work = ProfileVideoWork.State(VideoStep.Failed(VideoProblem.Failed, canRetry = true)))
        compose.onNodeWithText("Try again").assertExists()
        compose.onNodeWithText("Discard").assertExists()
        assertTrue(deleteThroughTheDialog())
    }

    @Test
    fun whileADeleteIsOnItsWayReplaceIsNotOfferedAndDeleteWaits() {
        show(video = OwnVideo("v1", PhotoStatus.Review, durationMs = 9_000), work = ProfileVideoWork.State(deleting = true))
        absent("Replace")
        compose.onNodeWithText("Delete").assertIsNotEnabled()
    }

    @Test
    fun theDailyLimitIsSaidWithoutATryAgain() {
        show(work = ProfileVideoWork.State(VideoStep.Failed(VideoProblem.DailyLimit, canRetry = false)))
        compose.onNodeWithText("You’ve sent a few videos today. Try again tomorrow.").assertExists()
        absent("Try again")
    }

    @Test
    fun aClipTheServerRefusedIsSaidWithoutATryAgain() {
        show(work = ProfileVideoWork.State(VideoStep.Failed(VideoProblem.Refused, canRetry = false)))
        compose.onNodeWithText("This video can’t be used. Try another one.").assertExists()
        absent("Try again")
    }

    @Test
    fun aClipThatCannotGoUpIsSaidUnderTheSection() {
        show(work = ProfileVideoWork.State(VideoStep.Failed(VideoProblem.TooLarge, canRetry = false)))
        compose.onNodeWithText("This video is too large. Choose a shorter or smaller one.").assertExists()
        compose.onNodeWithText("Record").assertExists()
    }

    @Test
    fun replaceAndDeleteAreOfferedInEveryState() {
        // In every state of the server's, processing and review included.
        assertEquals(listOf(OwnVideoAction.Replace, OwnVideoAction.Delete), ownVideoActions(canAdd = true))
        // Videos off: a video already there can still be deleted, not replaced.
        assertEquals(listOf(OwnVideoAction.Delete), ownVideoActions(canAdd = false))
        // Shown while on, while there is a video, and while something is on its way.
        val off = ProfileVideoConfig(enabled = false)
        assertFalse(videoSectionUi(off, 1, null, ProfileVideoWork.State()).shown)
        assertTrue(videoSectionUi(off, 1, OwnVideo("v1", PhotoStatus.Approved), ProfileVideoWork.State()).shown)
        assertFalse(videoSectionUi(off, 1, OwnVideo("v1", PhotoStatus.Approved), ProfileVideoWork.State()).canAdd)
    }

    @Test
    @Config(qualifiers = "fa-w360dp-h800dp")
    fun inPersianTheSectionReadsFromTheRight() {
        show()
        compose.onNodeWithText("ویدیو").assertExists()
        compose.onNodeWithText("تا ۱۵ ثانیه", substring = true).assertExists()
        val tile = compose.onNodeWithContentDescription("ویدیوی تو").fetchSemanticsNode().boundsInRoot
        val words = compose.onNodeWithText("یه ویدیوی کوتاه بذار").fetchSemanticsNode().boundsInRoot
        assertTrue("the tile is at the right, the text beside it: $tile / $words", tile.left > words.right)
        val record = compose.onNodeWithText("ضبط").fetchSemanticsNode().boundsInRoot
        assertTrue("what to do about it is under both: $tile / $record", tile.bottom <= record.top)
        compose.onNodeWithText("انتخاب").assertExists()
    }

    private fun layoutOf(text: String): TextLayoutResult {
        val out = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action?.invoke(out)
        return out.single()
    }

    /** Every character drawn: no line cut short, none past the height it was given. */
    private fun whole(text: String) {
        val layout = layoutOf(text)
        assertFalse("$text is clipped", layout.didOverflowHeight)
        for (line in 0 until layout.lineCount) assertFalse("$text is cut", layout.isLineEllipsized(line))
        assertEquals("$text is drawn to its end", text.length, layout.getLineEnd(layout.lineCount - 1))
    }

    @Test
    @Config(qualifiers = "tr-w360dp-h800dp", fontScale = 1.3f)
    fun inTurkishAtLargeTextEveryNewTextFitsWhole() {
        show()
        listOf("Video", "Kısa video ekle", "Video çek", "Seç").forEach(::whole)
        whole(compose.onNodeWithText("En fazla 15 saniye", substring = true).fetchSemanticsNode().config[SemanticsProperties.Text].first().text)
    }

    @Test
    @Config(qualifiers = "tr-w360dp-h800dp", fontScale = 1.3f)
    fun inTurkishAtLargeTextTheDecidedStatesFitWhole() {
        show(video = OwnVideo("v1", PhotoStatus.Rejected))
        listOf("Onaylanmadı. Yeniden denemek için değiştir.", "Değiştir", "Sil").forEach(::whole)
    }

    @Test
    @Config(qualifiers = "tr-w360dp-h800dp", fontScale = 1.3f)
    fun inTurkishAtLargeTextAFailureFitsWhole() {
        show(work = ProfileVideoWork.State(VideoStep.Failed(VideoProblem.Offline, canRetry = true)))
        listOf("Videon yüklenemedi. Bağlantını kontrol et.", "Tekrar dene", "Vazgeç").forEach(::whole)
    }

    @Test
    @Config(qualifiers = "tr-w360dp-h800dp", fontScale = 1.3f)
    fun inTurkishAtLargeTextTheDailyLimitFitsWhole() {
        show(work = ProfileVideoWork.State(VideoStep.Failed(VideoProblem.DailyLimit, canRetry = false)))
        whole("Bugün birkaç video yükledin. Yarın tekrar dene.")
    }
}
