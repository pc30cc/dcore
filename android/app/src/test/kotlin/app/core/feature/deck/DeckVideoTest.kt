package app.core.feature.deck

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.feature.card.VideoLayout
import app.core.media.LocalRemoteImages
import app.core.media.LocalUnmeteredNetwork
import app.core.model.CardVideo
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DeckStyle
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The deck's top card with a video: the video is its second page, TalkBack
 * hears "Video, N seconds" there with play and sound among the card's
 * actions, a card covered by the full profile does not play, and the
 * speaker stays clear of the deck's header.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class DeckVideoTest {

    @get:Rule val compose = createComposeRule()

    private val video = CardVideo(
        url = "https://media.test/v/1287390234923420017/720.mp4?X-Amz-Signature=a",
        posterUrl = "https://media.test/v/1287390234923420017/poster.webp?X-Amz-Signature=a",
        w = 720,
        h = 1280,
        durationMs = 9_000,
    )

    private fun show(neon: Boolean, unmetered: Boolean, covered: Boolean = false, storyTop: Dp = DeckLayout.storyInset, infoBottom: Dp = 0.dp) {
        compose.setContent {
            AppTheme(template = if (neon) Templates.Neon else Templates.White.run { copy(switches = switches.copy(deck = DeckStyle.Card)) }) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalUnmeteredNetwork provides unmetered) {
                    Box(Modifier.fillMaxSize()) {
                        CardStack(
                            cards = listOf(ScreenTestData.negar.copy(video = video), ScreenTestData.elif),
                            returning = null,
                            number = { it.toString() },
                            controller = DeckController(),
                            onSwiped = { _, _ -> },
                            onOpenDetails = {},
                            onReturnShown = {},
                            covered = covered,
                            infoBottom = infoBottom,
                            storyTop = storyTop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private val top get() = compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.CustomActions) and SemanticsMatcher.keyIsDefined(SemanticsProperties.StateDescription))

    private fun position(): String? = top.fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription)

    private fun action(label: String) {
        val actions = top.fetchSemanticsNode().config[SemanticsActions.CustomActions]
        actions.single { it.label == label }.action()
        compose.waitForIdle()
    }

    private fun labels(): List<String> = top.fetchSemanticsNode().config[SemanticsActions.CustomActions].map { it.label }

    private fun secondPageSaysTheVideo(neon: Boolean) {
        show(neon, unmetered = false)
        assertEquals("Photo 1 of 4", position())
        assertTrue("Play video" !in labels())
        action("Next photo")
        assertEquals("Video, 9 seconds", position())
        assertTrue(labels().containsAll(listOf("Play video", "Turn sound on")))
        compose.onNodeWithContentDescription("Play video").assertExists()
        compose.onNodeWithContentDescription("Turn sound on").assertExists()
        action("Next photo")
        assertEquals("Photo 2 of 4", position())
        compose.onAllNodesWithContentDescription("Turn sound on").assertCountEquals(0)
    }

    @Test fun neonSecondPageSaysTheVideo() = secondPageSaysTheVideo(neon = true)

    @Test fun whiteSecondPageSaysTheVideo() = secondPageSaysTheVideo(neon = false)

    @Test
    fun theCardsPlayActionPlaysAndThenPauses() {
        show(neon = true, unmetered = false)
        action("Next photo")
        action("Play video")
        compose.onAllNodesWithContentDescription("Play video").assertCountEquals(0)
        assertTrue("Pause video" in labels())
        action("Pause video")
        compose.onNodeWithContentDescription("Play video").assertExists()
    }

    @Test
    fun theSpeakerIsForThisCardOnly() {
        show(neon = true, unmetered = true)
        action("Next photo")
        compose.onNodeWithContentDescription("Turn sound on").performClick()
        compose.waitForIdle()
        assertTrue("Turn sound off" in labels())
    }

    @Test
    fun aCardUnderTheFullProfileDoesNotPlay() {
        show(neon = true, unmetered = true, covered = true)
        action("Next photo")
        assertTrue("Play video" in labels())
    }

    @Test
    fun pagingCountsTheVideoAndStopsAtTheLastPhoto() {
        show(neon = true, unmetered = false)
        // Four photos and the video: the fourth photo is four steps in, and the last page.
        repeat(4) { action("Next photo") }
        assertEquals("Photo 4 of 4", position())
        action("Next photo")
        assertEquals("Photo 4 of 4", position())
        repeat(3) { action("Previous photo") }
        assertEquals("Video, 9 seconds", position())
    }

    @Test
    fun onAPhotoEdgeToEdgeTheSpeakerIsClearOfTheHeaderAndAboveTheName() {
        // As the deck lays it out under the design's 32 dp status bar.
        val infoBottom = 160.dp
        show(neon = true, unmetered = false, storyTop = DeckLayout.statusBar + DeckLayout.storyBelowStatus, infoBottom = infoBottom)
        action("Next photo")
        val speaker = compose.onNodeWithContentDescription("Turn sound on").getUnclippedBoundsInRoot()
        val root = compose.onRoot().getUnclippedBoundsInRoot()
        val headerBottom = DeckLayout.statusBar + DeckLayout.headerTopBleed + DeckLayout.header
        assertTrue("under the header (${speaker.top} >= $headerBottom)", speaker.top >= headerBottom)
        assertTrue("above the name block", speaker.bottom <= root.bottom - infoBottom - DeckLayout.infoTarget)
        assertTrue("at the end", root.right - speaker.right <= VideoLayout.edge + 1.dp)
    }

    @Test
    fun onACardPhotoTheSpeakerStaysAtTheTopEnd() {
        show(neon = false, unmetered = false)
        action("Next photo")
        val speaker = compose.onNodeWithContentDescription("Turn sound on").getUnclippedBoundsInRoot()
        val root = compose.onRoot().getUnclippedBoundsInRoot()
        assertTrue("near the top (${speaker.top})", speaker.top - root.top <= DeckLayout.storyInset + VideoLayout.belowStories + 1.dp)
    }
}
