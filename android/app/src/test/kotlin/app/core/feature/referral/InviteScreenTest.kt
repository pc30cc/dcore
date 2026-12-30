package app.core.feature.referral

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.ReferralInfo
import app.core.model.ReferralMonth
import app.core.model.ReferralQualify
import app.core.model.ReferralReward
import app.core.model.ReferralRewards
import app.core.model.WalletItem
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * «دعوت از دوستان»: the ticket in the account's own name with what both
 * people get and the code, which one touch copies and says so; the sentence
 * that goes along; who has come and who is waited for, counted and never
 * named; the month and its end; the way to give another's code only while it
 * can be given; an invitation that is closed, and a failed read with its
 * retry. It says what the server says, and nothing where that says nothing.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class InviteScreenTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private val boost = ReferralReward(WalletItem.Boost, 1)
    private val link = "https://link.example.com/i/K7M2Q9TX"
    private val info = ReferralInfo(enabled = true, code = "K7M2Q9TX", link = link, waiting = 0, rewards = ReferralRewards(boost, boost), month = ReferralMonth(10, 0))

    private fun show(state: InviteState) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                InviteScreen(
                    state = state,
                    onBack = {},
                    onRetry = { calls += "retry" },
                    onSend = { words, sentence -> calls += "send:${words.from}|${words.gift}|${words.code}|$sentence" },
                    onCopy = { calls += "copy:$it" },
                    onCode = { calls += "code" },
                    day = 3,
                )
            }
        }
        compose.waitForIdle()
    }

    private fun show(info: ReferralInfo, name: String? = "Sara") = show(InviteState(loading = false, info = info, name = name))

    private fun press(matcher: SemanticsMatcher) = compose.onNode(matcher and hasClickAction()).performSemanticsAction(SemanticsActions.OnClick)

    private fun there(text: String) = compose.onAllNodes(hasText(text)).assertCountEquals(1)

    private fun gone(text: String) = compose.onAllNodes(hasText(text, substring = true)).assertCountEquals(0)

    @Test
    fun theTicketIsInTheAccountsOwnNameWithWhatBothGet() {
        show(info.copy(invited = 1, waiting = 1))
        there("Sara invited you")
        there("You both get a boost")
    }

    @Test
    fun beforeAnybodyHasComeItSaysHowItGoes() {
        show(info)
        there("How it works")
        there("They join and their photo is approved")
        // On the ticket, and as the last of the steps.
        compose.onAllNodes(hasText("You both get a boost")).assertCountEquals(2)
        there("Up to 10 gifts a month for you.")
        gone("Friends who joined")
    }

    @Test
    fun oneTouchCopiesTheCodeAndSaysSo() {
        show(info)
        compose.mainClock.autoAdvance = false
        compose.onNode(hasClickAction() and hasAnyDescendant(hasTestTag(CODE_TAG)), useUnmergedTree = true).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(100)
        assertEquals(listOf("copy:K7M2Q9TX"), calls)
        val said = SemanticsMatcher("says that it is copied") { it.config.getOrNull(SemanticsProperties.StateDescription) == "Copied" || it.config.getOrNull(SemanticsProperties.Text).orEmpty().any { text -> text.text == "Copied" } }
        assertTrue(compose.onAllNodes(said, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
        // It says so for a moment, then the ticket reads as before.
        compose.mainClock.advanceTimeBy(4_000)
        assertTrue(compose.onAllNodes(said, useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun theTicketIsSentWithItsSentenceAndTheLinkCopied() {
        show(info)
        press(hasText("Send your ticket"))
        press(hasText("Copy link"))
        val (sent, copied) = calls
        assertTrue(sent, sent.startsWith("send:Sara invited you|You both get a boost|K7M2Q9TX|"))
        assertEquals("copy:$link", copied)
        // Another sentence goes along once they turn it over.
        press(hasContentDescription("Another sentence"))
        press(hasText("Send your ticket"))
        assertNotEquals(sent, calls.last())
    }

    @Test
    fun aNameThePhoneDoesNotKnowIsNotMadeUp() {
        show(info, name = null)
        there("A friend invited you")
    }

    @Test
    fun theFriendsWhoCameAreCountedNotNamed() {
        show(info.copy(invited = 5, rewarded = 3, waiting = 2, month = ReferralMonth(10, 3)))
        compose.onAllNodes(hasText("Friends who joined") and hasText("5")).assertCountEquals(1)
        there("2 on the way: your gifts come once their photos are approved.")
        compose.onAllNodes(hasText("Gifts you got") and hasText("3")).assertCountEquals(1)
        there("3 of 10")
    }

    @Test
    fun aFullMonthSaysFromWhenThereIsRoomAgain() {
        val opens = Instant.now().plusSeconds(9 * 86_400)
        show(info.copy(invited = 12, rewarded = 10, waiting = 1, month = ReferralMonth(10, 10, opens)))
        there("That’s this month’s gifts, all of them")
        compose.onAllNodes(hasText("Your friends still get theirs; yours start again on", substring = true)).assertCountEquals(1)
        // Nothing is promised that a full month does not give: neither for the one on the way nor on the ticket.
        there("1 on the way: their gift comes once their photo is approved.")
        there("This ticket comes with a boost")
        gone("your gift")
        gone("You both")
    }

    @Test
    fun aFullMonthWithNobodyOnTheWaySaysItOnce() {
        show(info.copy(invited = 10, rewarded = 10, month = ReferralMonth(10, 10, Instant.now().plusSeconds(86_400))))
        there("That’s this month’s gifts, all of them")
        gone("the gift is there")
    }

    @Test
    fun whereOnlyTheFriendGetsSomethingNothingElseIsPromised() {
        show(info.copy(invited = 2, rewarded = 0, waiting = 2, rewards = ReferralRewards(null, boost), month = null))
        there("This ticket comes with a boost")
        there("2 on the way: their gifts come once their photos are approved.")
        gone("You both")
        gone("Gifts you got")
        gone("This month")
    }

    @Test
    fun whereNobodyGetsAnythingNoGiftIsSpokenOf() {
        show(info.copy(invited = 2, waiting = 1, rewards = ReferralRewards(null, null), month = null))
        compose.onAllNodes(hasText("Friends who joined") and hasText("2")).assertCountEquals(1)
        gone("gift")
        gone("This ticket")
    }

    @Test
    fun whereTheFaceMustBeCheckedItSaysThat() {
        show(info.copy(invited = 1, waiting = 1, qualify = ReferralQualify.Verified))
        there("1 on the way: your gift comes once their photo and face are confirmed.")
    }

    @Test
    fun anothersCodeIsAskedForOnlyWhileItCanBeGiven() {
        show(info.copy(claimUntil = Instant.now().plusSeconds(3 * 86_400)))
        press(hasTestTag(ASK_TAG))
        assertEquals(listOf("code"), calls)
    }

    @Test
    fun withNoCodeToGiveNobodyIsAskedForOne() {
        show(info)
        compose.onAllNodes(hasTestTag(ASK_TAG)).assertCountEquals(0)
    }

    @Test
    fun aClosedInvitationSaysSo() {
        show(info.copy(enabled = false))
        there("Invites aren’t open right now")
        gone("K7M2Q9TX")
        compose.onAllNodes(hasText("Send your ticket")).assertCountEquals(0)
    }

    @Test
    fun aFailedReadOffersARetry() {
        show(InviteState(loading = false, failed = true))
        press(hasText("Try again"))
        assertEquals(listOf("retry"), calls)
    }

    @Test
    fun withoutAConnectionItSaysThat() {
        show(InviteState(loading = false, failed = true, offline = true))
        there("You’re offline")
        press(hasText("Try again"))
        assertEquals(listOf("retry"), calls)
    }
}
