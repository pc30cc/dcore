package app.core.feature.referral

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.ReferralInfo
import app.core.model.ReferralQualify
import app.core.model.ReferralReward
import app.core.model.ReferralRewards
import app.core.model.WalletItem
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * «کد دعوت داری؟», on its sheet and as the last question of sign-up: each
 * answer in words that say what to do next and blame nobody, one button for
 * what can be done, what was copied read only when they touch «بچسبون», and
 * a way on for whoever has no code.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class InviteCodeQuestionTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()
    private val code = "H4WJ8NRB"
    private val boost = ReferralReward(WalletItem.Boost, 1)
    private val info = ReferralInfo(enabled = true, rewards = ReferralRewards(boost, boost), claimUntil = Instant.now().plusSeconds(5 * 86_400))
    private var state by mutableStateOf(CodeState(info = info))

    private fun sheet() {
        compose.setContent {
            AppTheme(template = Templates.White) { InviteCodeBody(state, { calls += "write:$it" }, { calls += "paste:$it" }, { calls += "send" }) }
        }
        compose.waitForIdle()
    }

    private fun step() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                InviteCodeQuestion(state, { calls += "write:$it" }, { calls += "paste:$it" }, { calls += "send" }, onNone = { calls += "none" }, onDone = { calls += "done" })
            }
        }
        compose.waitForIdle()
    }

    private fun now(next: CodeState) {
        compose.runOnIdle { state = next }
        compose.waitForIdle()
    }

    private fun button(text: String) = compose.onNode(hasText(text) and hasClickAction())

    private fun press(text: String) = button(text).performSemanticsAction(SemanticsActions.OnClick)

    private fun there(text: String) = compose.onAllNodes(hasText(text)).assertCountEquals(1)

    private fun gone(text: String) = compose.onAllNodes(hasText(text, substring = true)).assertCountEquals(0)

    @Test
    fun itIsSentOnlyWhole() {
        sheet()
        there("Have an invite code?")
        button("Save the code").assertIsNotEnabled()
        compose.onNodeWithTag(CLAIM_TAG).performTextReplacement("H4W")
        assertEquals(listOf("write:H4W"), calls)
        now(state.copy(code = "H4W"))
        button("Save the code").assertIsNotEnabled()
        now(state.copy(code = code))
        button("Save the code").assertIsEnabled()
        press("Save the code")
        assertEquals("send", calls.last())
    }

    @Test
    fun eachAnswerSaysWhatToDoNext() {
        sheet()
        val said = mapOf(
            CodeProblem.WrongKey to "A code has only English letters and digits, and never I, L, O, U, 0 or 1.",
            CodeProblem.NoCode to "No invite code in that text.",
            CodeProblem.Unknown to "This code wasn’t found. Have another look at it.",
            CodeProblem.Own to "That’s your own code. Put your friend’s here.",
            CodeProblem.Late to "It’s too late for a code: it only works in the first days.",
            CodeProblem.Taken to "You’ve already entered a code. That one is enough.",
            CodeProblem.TooFast to "That was a lot of tries. Try again a bit later.",
            CodeProblem.Closed to "Invites are closed right now.",
            CodeProblem.Offline to "You’re offline.",
            CodeProblem.Trouble to "Something went wrong. Try again.",
        )
        assertEquals(CodeProblem.entries.toSet(), said.keys)
        for ((problem, words) in said) {
            now(CodeState(code = code, info = info, problem = problem, over = problem == CodeProblem.Late || problem == CodeProblem.Taken))
            there(words)
            // It is said to who cannot see it too, at the field itself.
            assertEquals(words, compose.onNodeWithTag(CLAIM_TAG).fetchSemanticsNode().config.getOrNull(SemanticsProperties.Error))
            // Where nothing is left to try there is no button to try it with.
            if (state.over) {
                button("OK").assertIsEnabled()
                gone("Save the code")
            } else {
                button("Save the code").assertIsEnabled()
            }
        }
    }

    @Test
    fun savedItSaysWhatComesAndWhen() {
        state = CodeState(code = code, info = info, saved = true)
        sheet()
        there("Code saved")
        there("Once your photo is approved, you get a boost.")
        button("OK").assertIsEnabled()
        now(state.copy(info = info.copy(qualify = ReferralQualify.Verified)))
        there("Once your photo and your face are confirmed, you get a boost.")
        // Where the server gives the one with the code nothing, nothing is promised.
        now(state.copy(info = info.copy(rewards = ReferralRewards(boost, null))))
        there("Code saved")
        gone("you get")
    }

    @Test
    fun theFieldIsReadLetterByLetter() {
        sheet()
        fun said() = compose.onNodeWithTag(CLAIM_TAG).fetchSemanticsNode().config.let { it.getOrNull(SemanticsProperties.ContentDescription) to it.getOrNull(SemanticsProperties.StateDescription) }
        assertEquals(listOf("Invite code") to "For example K7M2Q9TX", said())
        now(state.copy(code = "H4WJ"))
        assertEquals(listOf("Invite code") to "H 4 W J", said())
    }

    @Test
    fun whatWasCopiedIsReadOnlyWhenTheyTouchPaste() {
        val board = ApplicationProvider.getApplicationContext<Context>().getSystemService(ClipboardManager::class.java)
        board.clearPrimaryClip()
        sheet()
        compose.onAllNodes(hasTestTag(PASTE_TAG)).assertCountEquals(0)

        val message = "Come along.\nhttps://link.example.com/i/$code\nMy invite code: $code"
        board.setPrimaryClip(ClipData.newPlainText("", message))
        now(CodeState())
        // Known when the app is in front again: here, when the field is empty again.
        now(CodeState(code = code))
        now(CodeState())
        compose.onNodeWithTag(PASTE_TAG).assertExists()
        assertFalse(calls.any { it.startsWith("paste") })
        compose.onNodeWithTag(PASTE_TAG).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals("paste:$message", calls.last())
    }

    @Test
    fun withoutACodeSignUpGoesOnInOneTouch() {
        step()
        there("This ticket comes with a boost")
        press("I don’t have one")
        assertEquals(listOf("none"), calls)
    }

    @Test
    fun whatDidNotGetThroughIsKeptAndSignUpGoesOn() {
        state = CodeState(code = code, info = info, problem = CodeProblem.Offline, kept = true)
        step()
        there("You’re offline. We’ll keep it and save it ourselves a bit later.")
        gone("I don’t have one")
        press("Try again")
        press("Continue")
        // Not «none»: that would forget it.
        assertEquals(listOf("send", "done"), calls)
    }

    @Test
    fun savedAtTheEndOfSignUpThereIsOneWayOn() {
        state = CodeState(code = code, info = info, saved = true)
        step()
        there("Code saved")
        gone("Save the code")
        press("Continue")
        assertEquals(listOf("done"), calls)
    }

    @Test
    fun anAnswerThatTakesLongHoldsNobodyUp() {
        compose.mainClock.autoAdvance = false
        state = CodeState(code = code, info = info, sending = true)
        step()
        compose.mainClock.advanceTimeBy(1_000)
        gone("Continue")
        compose.mainClock.advanceTimeBy(4_000)
        press("Continue")
        // Not «none»: that would forget it.
        assertEquals(listOf("done"), calls)
    }
}
