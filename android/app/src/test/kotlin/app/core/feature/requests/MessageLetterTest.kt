package app.core.feature.requests

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.media.LocalRemoteImages
import app.core.model.PeerSummary
import app.core.model.SentRequest
import app.core.sync.RequestSendResult
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** The message sheet over a profile: sent, it becomes a letter, says so and leaves; refused, it stays. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class MessageLetterTest {

    @get:Rule val compose = createComposeRule()

    private val sent = mutableListOf<String>()
    private var starts = 0
    private var closes = 0

    private fun show(answer: RequestSendResult) {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    MessageLetter(
                        ScreenTestData.negar,
                        backdrop = null,
                        onClosed = { closes++ },
                        onSent = { starts++ },
                        maxLength = 500,
                        send = { text, _ -> sent += text; answer },
                    )
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithText("Write your message").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).performTextInput("Hi!")
    }

    @Test
    fun aSentMessageFliesOffSaysSoAndLeaves() {
        show(RequestSendResult.Sent(SentRequest("1", PeerSummary(id = ScreenTestData.negar.id, name = "Negar"), "Hi!", at = java.time.Instant.EPOCH)))
        compose.mainClock.autoAdvance = false
        compose.onNodeWithText("Send").performClick()
        compose.mainClock.advanceTimeBy(700)
        assertEquals(listOf("Hi!"), sent)
        assertEquals(1, starts)
        compose.onNodeWithText("Send").assertDoesNotExist()
        compose.mainClock.advanceTimeBy(1_200)
        compose.onNodeWithText("Your message was sent").assertIsDisplayed()
        assertEquals(0, closes)
        compose.mainClock.advanceTimeBy(4_000)
        assertEquals(1, closes)
    }

    @Test
    fun aRefusedMessageKeepsTheSheetAndItsText() {
        show(RequestSendResult.Failed(offline = false))
        compose.onNodeWithText("Send").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Hi!").assertIsDisplayed()
        assertEquals(0, starts)
        assertEquals(0, closes)
    }
}
