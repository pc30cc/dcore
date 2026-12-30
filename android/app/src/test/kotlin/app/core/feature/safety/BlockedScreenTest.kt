package app.core.feature.safety

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.settings.PrivacySheet
import app.core.model.BlockedUser
import app.core.model.PeerSummary
import app.core.model.Settings
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * «مسدودشده‌ها»: one row per person, the last blocked first; a tap asks
 * before unblocking and says what it means; nothing is sent on cancel; an
 * empty page, a failed read with its retry, a failed unblock said once.
 * The Privacy sheet opens it.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class BlockedScreenTest {

    @get:Rule val compose = createComposeRule()

    private val now = Instant.parse("2026-12-12T12:00:00Z")
    private val calls = mutableListOf<String>()

    private fun blocked(id: String, name: String, daysAgo: Long) =
        BlockedUser(PeerSummary(id = id, name = name), blockedAt = now.minusSeconds(daysAgo * 86_400))

    private val two = listOf(blocked("anegar5lw6rtn", "Negar", 1), blocked("bsara42kq7abi", "Sara", 4))

    private fun show(state: BlockedState): Unit = show { state }

    private fun show(state: () -> BlockedState) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                BlockedScreen(
                    state = state(),
                    onBack = {},
                    onRetry = { calls += "retry" },
                    onUnblock = { calls += "unblock:$it" },
                    onFailureShown = { calls += "shown" },
                    now = now,
                    today = now.atZone(ZoneId.systemDefault()).toLocalDate(),
                )
            }
        }
        compose.waitForIdle()
    }

    private val dialog = hasAnyAncestor(isDialog())

    @Test
    fun aTapAsksFirstAndOnlyTheConfirmUnblocks() {
        show(BlockedState(items = two, loaded = true))
        compose.onAllNodes(hasText("Negar")).assertCountEquals(1)
        compose.onAllNodes(hasText("Sara")).assertCountEquals(1)
        compose.onAllNodes(hasText("Nobody is told when you block or unblock them.")).assertCountEquals(1)
        compose.onNode(hasText("Sara") and !dialog).performClick()
        compose.onAllNodes(hasText("Unblock \u2068Sara\u2069?") and dialog).assertCountEquals(1)
        compose.onAllNodes(hasText("If you never matched, you may see each other again. A chat that ended stays ended.") and dialog).assertCountEquals(1)
        compose.onNode(hasText("Cancel") and dialog).performClick()
        assertEquals(emptyList<String>(), calls)
        compose.onNode(hasText("Negar") and !dialog).performClick()
        compose.onNode(hasText("Unblock") and dialog).performClick()
        assertEquals(listOf("unblock:anegar5lw6rtn"), calls)
        compose.onAllNodes(dialog).assertCountEquals(0)
    }

    @Test
    fun whoeverIsUnblockedLeavesTheListAndTheLastOneThePageThatSaysSo() {
        var items by mutableStateOf(two)
        show { BlockedState(items = items, loaded = true) }
        items = two.drop(1)
        compose.waitForIdle()
        compose.onAllNodes(hasText("Negar")).assertCountEquals(0)
        compose.onAllNodes(hasText("Sara")).assertCountEquals(1)
        items = emptyList()
        compose.waitForIdle()
        compose.onAllNodes(hasText("Sara")).assertCountEquals(0)
        compose.onAllNodes(hasText("You haven’t blocked anyone")).assertCountEquals(1)
    }

    @Test
    fun nobodyBlockedSaysWhereBlockingIs() {
        show(BlockedState(loaded = true))
        compose.onAllNodes(hasText("You haven’t blocked anyone")).assertCountEquals(1)
        compose.onAllNodes(hasText("You can block someone from their profile or your chat.")).assertCountEquals(1)
    }

    @Test
    fun aFailedReadOffersARetry() {
        show(BlockedState(failed = true, offline = true))
        compose.onAllNodes(hasText("You’re offline")).assertCountEquals(1)
        compose.onNode(hasText("Try again")).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf("retry"), calls)
    }

    @Test
    fun aFailedUnblockIsSaidOnce() {
        show(BlockedState(items = two, loaded = true, unblockFailed = UnblockFailure.Failed))
        compose.onAllNodes(hasText("Couldn’t unblock. Try again.") and dialog).assertCountEquals(1)
        compose.onNode(hasText("OK") and dialog).performClick()
        assertEquals(listOf("shown"), calls)
    }

    @Test
    @Config(qualifiers = "+fa")
    fun inPersian() {
        show(BlockedState(items = two, loaded = true))
        compose.onAllNodes(hasText("مسدودشده‌ها")).assertCountEquals(1)
        compose.onAllNodes(hasText("رفع مسدودی")).assertCountEquals(2)
    }

    @Test
    fun thePrivacySheetOpensTheList() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                PrivacySheet(Settings(), loaded = true, incognitoIncluded = false, onDismiss = {}, onBlocked = { calls += "blocked" }) { calls += "patch:$it" }
            }
        }
        compose.onNode(hasText("Blocked people")).performSemanticsAction(SemanticsActions.OnClick)
        // The sheet slides away first, then the page opens.
        compose.waitForIdle()
        assertEquals(listOf("blocked"), calls)
    }
}
