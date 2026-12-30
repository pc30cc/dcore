package app.core.feature.referral

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.ReferralInfo
import app.core.model.ReferralReward
import app.core.model.ReferralRewards
import app.core.model.WalletItem
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.Instant

/**
 * «دعوت از دوستان»: the ticket with what both people get and the account's
 * own code, which one touch copies and says so; the link shared or copied;
 * the friends who came; a field for someone else's code only while it can
 * be given; an invitation that is closed, and a failed read with its retry.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class InviteScreenTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private val boost = ReferralReward(WalletItem.Boost, 1)
    private val link = "https://link.example.com/i/K7M2Q9TX"
    private val info = ReferralInfo(
        enabled = true, code = "K7M2Q9TX", link = link, invited = 2, rewarded = 1, rewards = ReferralRewards(inviter = boost, invitee = boost),
    )

    private fun show(state: InviteState) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                InviteScreen(
                    state = state,
                    onBack = {},
                    onRetry = { calls += "retry" },
                    onShare = { calls += "share" },
                    onCopy = { calls += "copy:$it" },
                    onClaim = { calls += "claim:$it" },
                )
            }
        }
        compose.waitForIdle()
    }

    private fun press(text: String) = compose.onNode(hasText(text) and hasClickAction()).performScrollTo().performSemanticsAction(SemanticsActions.OnClick)

    @Test
    fun oneTouchCopiesTheTicketsCodeAndSaysSo() {
        show(InviteState(loading = false, info = info))
        compose.onAllNodes(hasText("You both get a boost")).assertCountEquals(1)
        compose.mainClock.autoAdvance = false
        compose.onNode(hasClickAction() and hasAnyDescendant(hasTestTag(CODE_TAG)), useUnmergedTree = true).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(100)
        assertEquals(listOf("copy:K7M2Q9TX"), calls)
        compose.onAllNodes(hasText("Copied")).assertCountEquals(1)
        // It says so for a moment, then the ticket reads as before.
        compose.mainClock.advanceTimeBy(3_000)
        compose.onAllNodes(hasText("Copied")).assertCountEquals(0)
        compose.onAllNodes(hasText("Your code")).assertCountEquals(1)
    }

    @Test
    fun theTicketCountsARewardOfMoreThanOne() {
        val rewards = ReferralRewards(inviter = ReferralReward(WalletItem.Boost, 3), invitee = boost)
        show(InviteState(loading = false, info = info.copy(rewards = rewards)))
        compose.onAllNodes(hasText("You get 3 boosts, your friend gets a boost")).assertCountEquals(1)
    }

    @Test
    fun theLinkIsSharedOrCopied() {
        show(InviteState(loading = false, info = info))
        press("Send your invitation")
        press("Copy link")
        assertEquals(listOf("share", "copy:$link"), calls)
    }

    @Test
    fun theFriendsWhoCameAreCountedNotNamed() {
        show(InviteState(loading = false, info = info))
        compose.onAllNodes(hasText("Friends who joined") and hasText("2")).assertCountEquals(1)
        compose.onAllNodes(hasText("Rewards received") and hasText("1")).assertCountEquals(1)
    }

    @Test
    fun aCodeIsTakenOnlyWhileItCanBeGiven() {
        show(InviteState(loading = false, info = info.copy(claimUntil = Instant.now().plusSeconds(86_400))))
        compose.onNode(hasSetTextAction()).performScrollTo().performTextInput("H4WJ8NRB")
        press("Apply code")
        assertEquals(listOf("claim:H4WJ8NRB"), calls)
    }

    @Test
    fun withNoCodeToGiveThereIsNoField() {
        show(InviteState(loading = false, info = info))
        compose.onAllNodes(hasSetTextAction()).assertCountEquals(0)
    }

    @Test
    fun aClosedInvitationSaysSo() {
        show(InviteState(loading = false, info = info.copy(enabled = false)))
        compose.onAllNodes(hasText("Invites aren’t open right now")).assertCountEquals(1)
        compose.onAllNodes(hasText("K7M2Q9TX")).assertCountEquals(0)
    }

    @Test
    fun aFailedReadOffersARetry() {
        show(InviteState(loading = false, failed = true))
        press("Try again")
        assertEquals(listOf("retry"), calls)
    }

    @Test
    fun withoutAConnectionItSaysThat() {
        show(InviteState(loading = false, failed = true, offline = true))
        compose.onAllNodes(hasText("You’re offline")).assertCountEquals(1)
        press("Try again")
        assertEquals(listOf("retry"), calls)
    }
}
