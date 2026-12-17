package app.core.feature.card

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.LayoutDirection
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioRendererEventListener
import androidx.media3.exoplayer.video.VideoRendererEventListener
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.media.LocalUnmeteredNetwork
import app.core.media.videoAudioRenderers
import app.core.model.CardVideo
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The card's video in the full profile's pager: second, after the first
 * photo; what TalkBack hears and can do on it; when it plays on its own
 * (the poster with a play button otherwise); and a pause the player makes
 * on its own showing as paused.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class CardVideoTest {

    @get:Rule val compose = createComposeRule()

    private val video = CardVideo(
        url = "https://media.test/v/1287390234923420017/720.mp4?X-Amz-Signature=a",
        posterUrl = "https://media.test/v/1287390234923420017/poster.webp?X-Amz-Signature=a",
        w = 720,
        h = 1280,
        durationMs = 12_400,
        blurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
    )
    private val withVideo = ScreenTestData.negar.copy(video = video)

    @Test
    fun theVideoIsSecondAfterTheFirstPhoto() {
        val photos = ScreenTestData.negar.photos
        val media = cardMedia(photos, video)
        assertEquals(5, media.size)
        assertEquals(CardMedia.Picture(0, photos[0]), media[0])
        assertEquals(CardMedia.Clip(video), media[1])
        assertEquals(listOf(1, 2, 3), media.drop(2).map { (it as CardMedia.Picture).index })
    }

    @Test
    fun withoutAVideoThePagerIsThePhotosAlone() {
        val photos = ScreenTestData.negar.photos
        assertEquals(photos.mapIndexed { i, p -> CardMedia.Picture(i, p) }, cardMedia(photos, null))
        assertEquals(photos.size, ScreenTestData.negar.media().size)
        // A link-less video is no video.
        assertEquals(photos.size, cardMedia(photos, video.copy(url = "")).size)
        // A video without photos stands alone.
        assertEquals(listOf(CardMedia.Clip(video)), cardMedia(emptyList(), video))
    }

    @Test
    fun theLengthIsSaidInWholeSeconds() {
        assertEquals(12, videoSeconds(12_400))
        assertEquals(13, videoSeconds(12_500))
        assertEquals(1, videoSeconds(200))
        assertNull(videoSeconds(0))
    }

    private fun show(unmetered: Boolean, reduced: Boolean = false, direction: LayoutDirection = LayoutDirection.Ltr) {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.NEON)) {
                CompositionLocalProvider(
                    LocalRemoteImages provides false,
                    LocalUnmeteredNetwork provides unmetered,
                    LocalReducedMotion provides reduced,
                    LocalLayoutDirection provides direction,
                ) {
                    Box(Modifier.fillMaxSize()) {
                        ProfileDetails(
                            withVideo,
                            ScreenTestData.catalog,
                            DetailsSource.Deck,
                            onDismiss = {},
                            onPass = {},
                            onLike = {},
                            onSuperlike = null,
                            onLikeItem = {},
                        )
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private val pager get() = compose.onNodeWithContentDescription("\u2068Negar\u2069’s photos")

    private fun position(): String? = pager.fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription)

    private fun actions(): List<String> = pager.fetchSemanticsNode().config.getOrNull(SemanticsActions.CustomActions).orEmpty().map { it.label }

    private fun next(direction: LayoutDirection = LayoutDirection.Ltr) {
        val forward = direction == LayoutDirection.Ltr
        pager.performTouchInput { click(Offset(if (forward) width * 0.9f else width * 0.1f, height * 0.5f)) }
        compose.waitForIdle()
    }

    @Test
    fun talkBackHearsTheVideoAndItsLengthWithPlayAndSound() {
        show(unmetered = false)
        assertEquals("Photo 1 of 4", position())
        assertTrue("no video controls on a photo", "Turn sound on" !in actions())
        compose.onAllNodesWithContentDescription("Turn sound on").assertCountEquals(0)

        next()
        assertEquals("Video, 12 seconds", position())
        assertTrue(actions().containsAll(listOf("Next photo", "Previous photo", "Play video", "Turn sound on")))
        assertTrue("a video is not liked as a photo", "Like this photo" !in actions())

        next()
        assertEquals("Photo 2 of 4", position())
    }

    @Test
    fun onAMeteredNetworkThePosterShowsWithAPlayButtonAndATapPlays() {
        show(unmetered = false)
        next()
        compose.onNodeWithContentDescription("Play video").assertExists().performClick()
        compose.waitForIdle()
        compose.onAllNodesWithContentDescription("Play video").assertCountEquals(0)
        assertTrue(actions().contains("Pause video"))
    }

    @Test
    fun onAnUnmeteredNetworkWithAnimationsOnItPlaysOnItsOwn() {
        show(unmetered = true)
        next()
        compose.onAllNodesWithContentDescription("Play video").assertCountEquals(0)
        assertTrue(actions().contains("Pause video"))
    }

    @Test
    fun withAnimationsOffThePosterShowsEvenOnAnUnmeteredNetwork() {
        show(unmetered = true, reduced = true)
        next()
        compose.onNodeWithContentDescription("Play video").assertExists()
    }

    @Test
    fun theSpeakerTurnsSoundOnForThisCardAndSaysSo() {
        show(unmetered = true)
        next()
        compose.onNodeWithContentDescription("Turn sound on").assertExists().performClick()
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Turn sound off").assertExists()
        assertTrue(actions().contains("Turn sound off"))
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun inPersianTheVideoIsSaidInPersianDigitsAndTheEndSidePagesForward() {
        show(unmetered = false, direction = LayoutDirection.Rtl)
        // The pager: the node that names Negar and says where it stands.
        val persianPager = compose.onNode(
            hasContentDescription("\u2068Negar\u2069", substring = true) and SemanticsMatcher.keyIsDefined(SemanticsProperties.StateDescription),
        )
        assertEquals("عکس ۱ از ۴", persianPager.fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription))
        persianPager.performTouchInput { click(Offset(width * 0.1f, height * 0.5f)) }
        compose.waitForIdle()
        assertEquals("ویدیو، ۱۲ ثانیه", persianPager.fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription))
        compose.onNodeWithContentDescription("پخش ویدیو").assertExists()
        compose.onNodeWithContentDescription("روشن کردن صدا").assertExists()
    }

    @Test
    @androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
    fun thePlayersRenderVideoAndSoundOnly() {
        val renderers = videoAudioRenderers(ApplicationProvider.getApplicationContext()).createRenderers(
            android.os.Handler(android.os.Looper.getMainLooper()),
            object : VideoRendererEventListener {},
            object : AudioRendererEventListener {},
            { },
            { },
        )
        assertEquals(listOf(C.TRACK_TYPE_VIDEO, C.TRACK_TYPE_AUDIO), renderers.map { it.trackType })
        renderers.forEach { it.release() }
    }

    @Test
    @androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
    fun aPauseThePlayerMakesOnItsOwnShowsAsPaused() {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val player = ExoPlayer.Builder(context, videoAudioRenderers(context)).build()
        val other = ExoPlayer.Builder(context, videoAudioRenderers(context)).build()
        try {
            val state = CardVideoState(video).apply {
                play()
                toggleSound()
                exoPlayer = player
            }
            val listener = cardPlaybackListener(state, player)
            // A pause the person asked for goes through the state already.
            listener.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
            assertTrue(state.plays(visible = true, autoplay = false))
            // Its player moved on to another video: not this card's business.
            cardPlaybackListener(state, other).onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS)
            assertTrue(state.plays(visible = true, autoplay = false))
            // Headphones out.
            listener.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY)
            assertTrue(state.paused)
            assertFalse(state.plays(visible = true, autoplay = true))
            // Another app took the sound.
            state.play()
            listener.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS)
            assertTrue(state.paused)
        } finally {
            player.release()
            other.release()
        }
    }
}
