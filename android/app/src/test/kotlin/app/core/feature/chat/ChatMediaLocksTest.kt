package app.core.feature.chat

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.row
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallLauncher
import app.core.feature.paywall.PaywallRequest
import app.core.media.LocalRemoteImages
import app.core.model.ChatMedia
import app.core.model.ChatMediaKind
import app.core.model.GifConfig
import app.core.model.GifItem
import app.core.model.ReportReason
import app.core.realtime.RealtimeHealth
import app.core.sync.ChatMessage
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The photo and the GIF of the composer's "+", and its microphone, when the
 * plan does not give them: each stays where it was with a small lock, TalkBack hears that
 * it is not in the plan, and a tap opens the plans at its own entry without
 * a picker, a permission prompt or a recording. A service that is off hides
 * its button whatever the plan says. A refusal's notice names the kind.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ChatMediaLocksTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private class Recorder : ChatActions {
        val calls = mutableListOf<String>()
        val noticesShown = mutableListOf<Long>()
        override fun back() { calls += "back" }
        override fun send(text: String): Boolean { calls += "send:$text"; return true }
        override fun typed() {}
        override fun retry(message: ChatMessage) { calls += "retry" }
        override fun delete(message: ChatMessage) { calls += "delete" }
        override fun sendAnyway(message: ChatMessage) { calls += "sendAnyway" }
        override fun react(message: ChatMessage, emoji: String, current: String?) { calls += "react" }
        override fun unsend(message: ChatMessage) { calls += "unsend" }
        override fun copied() { calls += "copied" }
        override fun nearTop(shownRows: Int) {}
        override fun retryOlder() {}
        override fun reload() {}
        override fun openProfile() { calls += "profile" }
        override fun closeProfile() {}
        override fun setMuted(muted: Boolean) {}
        override fun unmatch() {}
        override fun block() {}
        override fun report(reason: ReportReason, details: String?, block: Boolean, message: ChatMessage?) {}
        override fun reportPhoto(photoId: String, reason: ReportReason, details: String?, block: Boolean) {}
        override fun noticeShown(id: Long) { noticesShown += id }
        override fun startRecording(): Boolean { calls += "startRecording"; return true }
        override fun microphoneRefused() { calls += "microphoneRefused" }
        override fun sendPhoto(uri: String, viewOnce: Boolean) { calls += "sendPhoto" }
        override fun sendGif(item: GifItem) { calls += "sendGif" }
        override fun notInPlan(kind: ChatMediaKind) { calls += "notInPlan:${kind.wire}" }
    }

    private val actions = Recorder()
    private val opened = mutableListOf<PaywallRequest>()

    private val base = ChatUiState(
        me = ME,
        conversation = conversation(),
        items = buildTranscript(listOf(row(1, mine = false, body = "Hey")), emptyList(), conversation(), readReceipts = true, atTop = true, me = ME, zone = ChatTestData.zone),
        loading = false,
        moreOlder = false,
        connection = RealtimeHealth.CONNECTED,
    )

    private var state by mutableStateOf(base)

    private fun show(media: ChatMedia, canRecord: Boolean = true, canSendPhotos: Boolean = true, gifs: GifConfig? = GifConfig(enabled = true)) {
        state = base.copy(media = media)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalPaywall provides PaywallLauncher { opened += it }) {
                    ChatScreen(
                        state, actions, messageMax = 2_000, catalog = ScreenTestData.catalog,
                        canRecord = canRecord, canSendPhotos = canSendPhotos, gifs = gifs,
                    )
                }
            }
        }
    }

    /** What else can be sent is behind the "+" of the composer. */
    private fun openMore() {
        compose.onNodeWithTag(MORE_TAG).performClick()
        compose.waitForIdle()
    }

    private fun clickLabel(tag: String): String? =
        compose.onNodeWithTag(tag).fetchSemanticsNode().config.getOrNull(SemanticsActions.OnClick)?.label

    private fun lockShown(tag: String): Boolean =
        compose.onNodeWithTag(tag + LOCK_TAG_SUFFIX, useUnmergedTree = true).let { runCatching { it.assertIsDisplayed() }.isSuccess }

    @Test
    fun aKindThePlanDoesNotGiveKeepsItsButtonWithALockAndOpensThePlans() {
        show(ChatMedia(photos = false, voice = false, gifs = false))
        openMore()
        // In place, said to be out of the plan, with "see plans" as what a tap does.
        compose.onNodeWithContentDescription("Send a photo, not part of your plan").assertIsDisplayed()
        compose.onNodeWithContentDescription("Send a GIF, not part of your plan").assertIsDisplayed()
        compose.onNodeWithContentDescription("Record a voice message, not part of your plan").assertIsDisplayed()
        for (tag in listOf(PHOTO_TAG, GIF_TAG, RECORD_TAG)) {
            assertTrue("$tag shows its lock", lockShown(tag))
            assertEquals("See plans", clickLabel(tag))
        }

        compose.onNodeWithTag(PHOTO_TAG).performClick()
        openMore()
        compose.onNodeWithTag(GIF_TAG).performClick()
        compose.onNodeWithTag(RECORD_TAG).performClick()
        compose.waitForIdle()
        assertEquals(
            listOf(PaywallEntry.CHAT_PHOTOS, PaywallEntry.CHAT_GIFS, PaywallEntry.CHAT_VOICE).map { PaywallRequest.Plans(it) },
            opened,
        )
        // Nothing started: no picker, no GIF sheet, no permission prompt, no recording, nothing sent.
        assertTrue(actions.calls.toString(), actions.calls.isEmpty())
        val activity = shadowOf(compose.activity)
        assertNull("no picker was opened", activity.nextStartedActivityForResult)
        assertNull("no picker was opened", activity.nextStartedActivity)
        assertNull("the microphone was not asked for", activity.lastRequestedPermission)
        compose.onNodeWithTag(GIF_SEARCH_TAG).assertDoesNotExist()
    }

    @Test
    fun aKindThePlanGivesHasNoLockAndOpensItsPicker() {
        show(ChatMedia(photos = true, voice = false, gifs = true))
        openMore()
        compose.onNodeWithContentDescription("Send a photo").assertIsDisplayed()
        compose.onNodeWithContentDescription("Send a GIF").assertIsDisplayed()
        assertTrue(!lockShown(PHOTO_TAG) && !lockShown(GIF_TAG))
        assertNull("an open button names no other action", clickLabel(PHOTO_TAG))
        // Only the microphone is locked.
        assertTrue(lockShown(RECORD_TAG))

        compose.onNodeWithTag(PHOTO_TAG).performClick()
        compose.waitForIdle()
        val activity = shadowOf(compose.activity)
        assertTrue("the system's picker opens", activity.nextStartedActivityForResult != null || activity.nextStartedActivity != null)
        assertTrue("no paywall for what the plan gives", opened.isEmpty())
    }

    @Test
    fun theCardOfPlusClosesWithATapBesideItAndWithBack() {
        show(ChatMedia(photos = true, voice = true, gifs = true))
        openMore()
        compose.onNodeWithTag(PLAN_TAG).assertIsDisplayed()
        compose.onRoot().performTouchInput { click(Offset(width / 2f, height / 3f)) }
        compose.waitForIdle()
        compose.onNodeWithTag(PLAN_TAG).assertDoesNotExist()

        openMore()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        compose.onNodeWithTag(PLAN_TAG).assertDoesNotExist()
        assertTrue("Back closed the card, not the thread", actions.calls.isEmpty())
    }

    @Test
    fun aServiceThatIsOffHidesItsButtonWhateverThePlanSays() {
        show(ChatMedia(photos = false, voice = false, gifs = false), canRecord = false, canSendPhotos = false, gifs = null)
        // With nothing to add there is no "+" either.
        for (tag in listOf(MORE_TAG, PHOTO_TAG, GIF_TAG, RECORD_TAG)) compose.onNodeWithTag(tag).assertDoesNotExist()
        compose.onNodeWithContentDescription("Send").assertIsDisplayed()
    }

    @Test
    fun aRefusalsNoticeNamesWhatWasRefused() {
        show(ChatMedia(photos = false))
        for ((id, kind, text) in listOf(
            Triple(1L, ChatMediaKind.Photo, "Sending photos isn’t part of your plan"),
            Triple(2L, ChatMediaKind.Voice, "Sending voice messages isn’t part of your plan"),
            Triple(3L, ChatMediaKind.Gif, "Sending GIFs isn’t part of your plan"),
        )) {
            state = state.copy(notice = ChatNotice.NotInPlan(id, kind))
            compose.onNodeWithText(text).assertIsDisplayed()
            compose.waitUntil(10_000) { actions.noticesShown.lastOrNull() == id }
        }
        // A notice opens nothing by itself.
        assertTrue(opened.isEmpty())
        // The lock and its words come from the state: the photo button is the only one locked here.
        openMore()
        assertTrue(lockShown(PHOTO_TAG) && !lockShown(GIF_TAG))
        assertEquals(
            "Send a photo, not part of your plan",
            compose.onNodeWithTag(PHOTO_TAG).fetchSemanticsNode().config.getOrNull(SemanticsProperties.ContentDescription)?.single(),
        )
    }
}
