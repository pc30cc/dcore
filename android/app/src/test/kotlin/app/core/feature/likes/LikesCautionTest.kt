package app.core.feature.likes

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.LikeTarget
import app.core.feature.card.ScreenTestData
import app.core.feature.chat.CautionKeys
import app.core.media.LocalRemoteImages
import app.core.model.Id
import app.core.model.ItemKind
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.LikedItem
import app.core.model.MessageCaution
import app.core.model.ProfileCard
import app.core.model.ReportReason
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** A like's comment carries the chat's word of care: shown under its tile, reported or put away as in the chat. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class LikesCautionTest {

    @get:Rule val compose = createComposeRule()

    private class Recorder : LikesActions {
        val calls = mutableListOf<String>()
        override fun refresh() = Unit
        override fun loadMore() = Unit
        override fun open(item: LikeItem) { calls += "open:${item.liker?.id}" }
        override fun closeDetails() = Unit
        override fun likeBack() = Unit
        override fun likeBack(item: LikeItem) = Unit
        override fun pass() = Unit
        override fun openItemLike(target: LikeTarget) = Unit
        override fun sendItemLike(target: LikeTarget, comment: String) = Unit
        override fun dismissItemLike() = Unit
        override fun dismissUpsell() = Unit
        override fun dismissQuota() = Unit
        override fun dismissMatch() = Unit
        override fun messageShown(id: Long) = Unit
        override fun openChat(conversationId: Id?) = Unit
        override fun browse() = Unit
        override fun report(card: ProfileCard, reason: ReportReason, details: String?, block: Boolean) {
            calls += "report:${card.id}:${reason.wire}:$block"
        }
        override fun reportPhoto(card: ProfileCard, photoId: Id, reason: ReportReason, details: String?, block: Boolean) {
            calls += "reportPhoto:${card.id}:$photoId:${reason.wire}:$block"
        }
        override fun hideCaution(item: LikeItem) { calls += "hideCaution:${item.liker?.id}" }
    }

    private val actions = Recorder()
    private var state by mutableStateOf(LikesUiState(status = LikesStatus.Ready, seeLikes = true))
    private var hidden by mutableStateOf(emptySet<String>())

    private fun show() {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    LikesScreen(state, ScreenTestData.catalog, 300, actions, hiddenCautions = hidden)
                }
            }
        }
    }

    private val noted = LikeItem(
        liker = ScreenTestData.elif,
        kind = LikeKind.Like,
        item = LikedItem(ItemKind.Photo, "9011"),
        comment = "Your map collection is great!",
    )

    private fun likes(vararg items: LikeItem) {
        state = LikesUiState(status = LikesStatus.Ready, items = items.toList(), total = items.size, seeLikes = true)
        compose.waitForIdle()
    }

    @Test
    fun everyWordOfCareShowsUnderTheComment() {
        val texts = mapOf(
            MessageCaution.Harsh to "Did this bother you?",
            MessageCaution.Money to "Be careful: never send money or crypto to someone you haven't met.",
            MessageCaution.Link to "This message has a link. Only open links you trust.",
            MessageCaution.Contact to "Keep the chat here until you're sure: don't share your number or e-mail yet.",
        )
        show()
        likes(noted)
        compose.onNodeWithTag("chat.caution.harsh").assertDoesNotExist()
        for ((caution, text) in texts) {
            likes(noted.copy(caution = caution))
            compose.onNodeWithTag("chat.caution.${caution.wire}").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(text).assertIsDisplayed()
            if (caution == MessageCaution.Harsh || caution == MessageCaution.Money) {
                compose.onNodeWithText("Report").assertIsDisplayed()
            } else {
                compose.onNodeWithText("Report").assertDoesNotExist()
            }
        }
        likes(noted.copy(caution = MessageCaution.Unknown))
        compose.onNodeWithTag("chat.caution.unknown").assertDoesNotExist()
    }

    @Test
    fun harshWordsReportTheLikerWithHarassmentChosen() {
        show()
        likes(noted.copy(caution = MessageCaution.Harsh))
        compose.onNodeWithText("Report").performScrollTo().performClick()
        compose.onNodeWithText("The team checks their profile with your report.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Send report").performScrollTo().performClick()
        assertEquals(listOf("report:${ScreenTestData.elif.id}:harassment:true"), actions.calls)
    }

    @Test
    fun moneyTalkReportsAsAScam() {
        show()
        likes(noted.copy(caution = MessageCaution.Money))
        compose.onNodeWithText("Report").performScrollTo().performClick()
        compose.onNodeWithText("Send report").performScrollTo().performClick()
        assertEquals(listOf("report:${ScreenTestData.elif.id}:scam:true"), actions.calls)
    }

    @Test
    fun aWordOfCareIsPutAwayAndStaysAway() {
        show()
        val item = noted.copy(caution = MessageCaution.Harsh)
        likes(item)
        compose.onNodeWithText("No, it's fine").performScrollTo().performClick()
        assertEquals(listOf("hideCaution:${ScreenTestData.elif.id}"), actions.calls)
        hidden = setOfNotNull(CautionKeys.like(item))
        compose.waitForIdle()
        compose.onNodeWithTag("chat.caution.harsh").assertDoesNotExist()
        // A new comment from the same person is a new word of care.
        likes(item.copy(comment = "Another note"))
        compose.onNodeWithTag("chat.caution.harsh").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun aLikeWithoutACommentOrAHiddenLikerHasNoCard() {
        show()
        likes(noted.copy(comment = null, caution = MessageCaution.Money))
        compose.onNodeWithTag("chat.caution.money").assertDoesNotExist()
        assertNull(CautionKeys.like(noted.copy(comment = " ")))
        assertNull(CautionKeys.like(noted.copy(liker = null)))
        assertNotEquals(CautionKeys.like(noted), CautionKeys.like(noted.copy(comment = "Another note")))
    }

    @Test
    fun aPhotoOfTheOpenProfileIsReportedAsAPhoto() {
        show()
        likes(noted)
        state = state.copy(details = ScreenTestData.elif)
        compose.waitForIdle()
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report this photo").onLast().performClick()
        compose.onNodeWithText("The team checks this photo with your report.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Fake profile").performScrollTo().performClick()
        compose.onNodeWithText("Send report").performScrollTo().performClick()
        assertEquals(listOf("reportPhoto:${ScreenTestData.elif.id}:9011:fake:true"), actions.calls)
    }
}
