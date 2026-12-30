package app.core.feature.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.row
import app.core.media.LocalRemoteImages
import app.core.model.MessageKind
import app.core.model.MessageMedia
import app.core.realtime.RealtimeHealth
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.io.File
import java.lang.reflect.Proxy
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** A photo of the thread full screen: it opens at a tap and closes with its button, or pulled down far enough. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class PhotoViewerTest {

    @get:Rule val compose = createComposeRule()

    private val actions = Proxy.newProxyInstance(ChatActions::class.java.classLoader, arrayOf(ChatActions::class.java)) { self, method, args ->
        when (method.name) {
            "hashCode" -> 1
            "equals" -> self === args[0]
            "toString" -> "actions"
            else -> null
        }
    } as ChatActions

    private fun open() {
        val picture = File.createTempFile("photo", ".webp")
        val message = row(1, mine = false, body = null, kind = MessageKind.Image).copy(media = MessageMedia(id = "5", mime = "image/webp", w = 1080, h = 1350, blurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj"))
        val state = ChatUiState(
            me = ME,
            conversation = conversation(),
            items = buildTranscript(listOf(message), emptyList(), conversation(), readReceipts = true, atTop = true, me = ME, zone = ChatTestData.zone),
            loading = false,
            moreOlder = false,
            connection = RealtimeHealth.CONNECTED,
        )
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ChatScreen(state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog, photoFiles = { _, _ -> picture })
                }
            }
        }
        compose.onNodeWithTag(PHOTO_BUBBLE_TAG, useUnmergedTree = true).performTouchInput { click() }
        compose.waitForIdle()
        compose.onNodeWithTag(PHOTO_VIEWER_TAG).assertIsDisplayed()
    }

    @Test
    fun itsButtonClosesIt() {
        open()
        compose.onNodeWithContentDescription("Close photo").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(PHOTO_VIEWER_TAG).assertDoesNotExist()
    }

    @Test
    fun oneTapPutsTheButtonAwayAndAnotherBringsItBack() {
        open()
        tap()
        compose.onNodeWithContentDescription("Close photo").assertDoesNotExist()
        tap()
        compose.onNodeWithContentDescription("Close photo").assertIsDisplayed()
    }

    /** One tap, and the wait after which it can no longer be the first of two. */
    private fun tap() {
        compose.onNodeWithTag(PHOTO_VIEWER_TAG).performTouchInput { click() }
        compose.mainClock.advanceTimeBy(400)
        compose.waitForIdle()
    }

    @Test
    fun pulledDownFarEnoughItGoesBackAndNotBefore() {
        open()
        pull(by = 0.06f)
        compose.onNodeWithTag(PHOTO_VIEWER_TAG).assertIsDisplayed()
        pull(by = 0.4f)
        compose.onNodeWithTag(PHOTO_VIEWER_TAG).assertDoesNotExist()
    }

    /** A slow pull down by a share of the screen's height, let go where it is. */
    private fun pull(by: Float) {
        compose.onNodeWithTag(PHOTO_VIEWER_TAG).performTouchInput {
            down(center)
            repeat(10) { moveBy(Offset(0f, height * by / 10), delayMillis = 40) }
            // It rests before the finger leaves: how far it was pulled decides, not a flick.
            advanceEventTime(300)
            move()
            up()
        }
        compose.waitForIdle()
    }
}
