package app.core.screens

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.feature.onboarding.LocalStepChrome
import app.core.feature.onboarding.StepChrome
import app.core.feature.referral.CODE_TAG
import app.core.feature.referral.CodeProblem
import app.core.feature.referral.CodeState
import app.core.feature.referral.InviteCard
import app.core.feature.referral.InviteCodeBody
import app.core.feature.referral.InviteCodeQuestion
import app.core.feature.referral.InviteLine
import app.core.feature.referral.InviteScreen
import app.core.feature.referral.InviteState
import app.core.feature.referral.TicketPicture
import app.core.feature.referral.TicketQr
import app.core.feature.referral.TicketWords
import app.core.model.ReferralInfo
import app.core.model.ReferralMonth
import app.core.model.ReferralQualify
import app.core.model.ReferralReward
import app.core.model.ReferralRewards
import app.core.model.WalletItem
import app.core.ui.components.AppBottomSheet
import app.core.ui.theme.AppTheme
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The invitation, to be looked at: the page in each of its states, the picture that is sent, the field for a friend's code on its sheet and at the end of sign-up, and the card and the line that lead here. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class InviteTourTest : PictureTour() {

    override var part = ""

    private val boost = ReferralReward(WalletItem.Boost, 1)
    private val now: Instant = Instant.now()
    private val info = ReferralInfo(
        enabled = true, code = "K7M2Q9TX", link = "https://link.example.com/i/K7M2Q9TX", waiting = 0,
        rewards = ReferralRewards(boost, boost), month = ReferralMonth(limit = 10, given = 0),
    )
    private val language get() = app.resources.configuration.locales[0].language
    private val name get() = if (language == "fa") "نگار" else "Elif"
    private val qr = TicketQr.of(info.link)

    private fun ready(info: ReferralInfo) = InviteState(loading = false, info = info, name = name, qr = qr)

    /** A picture's name says all about the phone but its language: only what is not Persian says so. */
    private fun named(part: String) = if (language == "fa") "$part-" else "$part-$language-"

    // ─── The page ───────────────────────────────────────────────────────────

    @Test @Config(qualifiers = "+fa") fun pagePersianLight() = page(all = true)
    @Test @Config(qualifiers = "+fa-night") fun pagePersianDark() = page(all = true)
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun pagePersianSmallPhone() = page()
    @Test @Config(qualifiers = "+fa", fontScale = 1.5f) fun pagePersianLargeText() = page()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-night-xhdpi", fontScale = 1.5f) fun pagePersianSmallPhoneLargeText() = page()
    @Test @Config(qualifiers = "+en") fun pageEnglish() = page()
    @Test @Config(qualifiers = "+tr-night") fun pageTurkish() = page()

    private fun page(all: Boolean = false) {
        part = named("page")
        val asked = info.copy(claimUntil = now.plus(Duration.ofDays(6)))
        val some = info.copy(invited = 5, rewarded = 3, waiting = 2, month = ReferralMonth(limit = 10, given = 3))
        val states = buildList {
            add("first" to ready(asked))
            add("some" to ready(some))
            add("full" to ready(info.copy(invited = 14, rewarded = 10, waiting = 1, month = ReferralMonth(limit = 10, given = 10, opensAt = now.plus(Duration.ofDays(9))))))
            if (all) {
                add("face" to ready(info.copy(invited = 1, waiting = 1, qualify = ReferralQualify.Verified, rewards = ReferralRewards(boost.copy(quantity = 3), boost))))
                add("friend-only" to ready(some.copy(rewards = ReferralRewards(null, boost), month = null)))
                add("waiting" to InviteState())
                add("offline" to InviteState(loading = false, failed = true, offline = true))
                add("closed" to InviteState(loading = false, info = ReferralInfo(enabled = false)))
            }
        }
        var at by mutableIntStateOf(0)
        compose.mainClock.autoAdvance = false
        show(emptyMap()) { key(at) { InviteScreen(states[at].second, {}, {}, { _, _ -> }, {}, {}, day = 1) } }
        states.forEachIndexed { i, (name, state) ->
            compose.runOnUiThread { at = i }
            if (name == "first") {
                compose.mainClock.advanceTimeBy(ARRIVING_MS)
                write("arriving")
                compose.mainClock.advanceTimeBy(LIGHT_MS - ARRIVING_MS)
                write("light")
            }
            compose.mainClock.advanceTimeBy(3_300)
            write(name)
            if (state.info?.enabled == true) {
                scrollDown()
                write("$name-end")
            }
            if (name == "some" && all) {
                scrollUp()
                compose.onNodeWithTag(CODE_TAG, useUnmergedTree = true).performTouchInput { down(Offset(width * 0.95f, height * 0.5f)) }
                compose.mainClock.advanceTimeBy(600)
                write("held")
                compose.onNodeWithTag(CODE_TAG, useUnmergedTree = true).performTouchInput { up() }
                compose.mainClock.advanceTimeBy(600)
                write("copied")
            }
        }
    }

    private val scrolling = SemanticsMatcher("scrolls") { it.config.getOrNull(SemanticsActions.ScrollBy) != null }

    private fun scrollDown() = scroll(5_000f)

    private fun scrollUp() = scroll(-5_000f)

    private fun scroll(by: Float) {
        compose.onAllNodes(scrolling).onFirst().performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, by) }
        compose.mainClock.advanceTimeBy(900)
    }

    // ─── The picture that is sent ───────────────────────────────────────────

    @Test @Config(qualifiers = "+fa") fun picturePersian() = picture(LayoutDirection.Rtl)
    @Test @Config(qualifiers = "+tr") fun pictureTurkish() = picture(LayoutDirection.Ltr)

    private fun picture(direction: LayoutDirection) = runBlocking {
        part = named("picture")
        fun str(id: Int, vararg args: Any) = app.getString(id, *args)
        val words = TicketWords(
            app = str(R.string.app_name), kind = str(R.string.invite_ticket_label), from = str(R.string.invite_ticket_from, name),
            gift = str(R.string.invite_reward_both, if (direction == LayoutDirection.Rtl) "یه بوست" else "1 öne çıkarma"),
            giftWhen = str(R.string.invite_ticket_photo), codeName = str(R.string.invite_your_code), code = info.code, link = info.link,
        )
        save("sent", TicketPicture.draw(app, words, direction))
        save("without-gift", TicketPicture.draw(app, words.copy(gift = null, giftWhen = null, from = str(R.string.invite_ticket_friend)), direction))
    }

    // ─── A friend's code ────────────────────────────────────────────────────

    @Test @Config(qualifiers = "+fa") fun codePersianLight() = code()
    @Test @Config(qualifiers = "+fa-night") fun codePersianDark() = code()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun codePersianSmallPhoneLargeText() = code()
    @Test @Config(qualifiers = "+en-night") fun codeEnglish() = code()

    @OptIn(ExperimentalMaterial3Api::class)
    private fun code() {
        part = named("code")
        val given = info.copy(claimUntil = now.plus(Duration.ofDays(6)))
        var state by mutableStateOf(CodeState(info = given))
        var sheet by mutableStateOf(false)
        compose.mainClock.autoAdvance = false
        show(emptyMap()) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) {
                if (sheet) {
                    AppBottomSheet(onDismissRequest = {}) { InviteCodeBody(state, {}, {}, {}) }
                } else {
                    CompositionLocalProvider(LocalStepChrome provides StepChrome(position = 14, count = 14, onBack = {})) {
                        InviteCodeQuestion(state, {}, {}, {}, {}, {})
                    }
                }
            }
        }
        fun stop(name: String, ms: Long = 900, next: CodeState) {
            compose.runOnUiThread { state = next }
            compose.mainClock.advanceTimeBy(ms)
            write(name)
        }
        for (place in listOf("step", "sheet")) {
            // Whoever opens the sheet has the friend's message copied.
            if (place == "sheet") app.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("", info.link))
            compose.runOnUiThread {
                state = CodeState(info = given)
                sheet = place == "sheet"
            }
            // The sheet is a window of its own, which has to be there before it can rise.
            compose.mainClock.advanceTimeBy(200)
            compose.waitForIdle()
            compose.mainClock.advanceTimeBy(1_500)
            write("$place-empty")
            stop("$place-some", next = CodeState(code = "H4WJ8", info = given))
            stop("$place-running", ms = 140, next = CodeState(code = "H4WJ8NRB", info = given))
            stop("$place-whole", next = CodeState(code = "H4WJ8NRB", info = given))
            stop("$place-own", next = CodeState(code = "K7M2Q9TX", info = given, problem = CodeProblem.Own, refusals = 1))
            stop("$place-late", next = CodeState(code = "H4WJ8NRB", info = given, problem = CodeProblem.Late, over = true))
            if (place == "step") stop("$place-kept", next = CodeState(code = "H4WJ8NRB", info = given, problem = CodeProblem.Offline, kept = true))
            stop("$place-saving", ms = 380, next = CodeState(code = "H4WJ8NRB", info = given, saved = true))
            stop("$place-saved", next = CodeState(code = "H4WJ8NRB", info = given, saved = true))
        }
    }

    // ─── What leads here ────────────────────────────────────────────────────

    @Test @Config(qualifiers = "+fa") fun waysPersianLight() = ways()
    @Test @Config(qualifiers = "+fa-night") fun waysPersianDark() = ways()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun waysPersianSmallPhoneLargeText() = ways()
    @Test @Config(qualifiers = "+en") fun waysEnglish() = ways()

    private fun ways() {
        part = named("ways")
        show(emptyMap()) {
            Column(
                Modifier.fillMaxSize().background(AppTheme.template.colors.bg).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(28.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                InviteCard({})
                InviteLine({})
            }
        }
        write("card")
    }

    private companion object {
        /** On its way into its place, and with its light in the middle. */
        const val ARRIVING_MS = 180L
        const val LIGHT_MS = 1_020L
    }
}
