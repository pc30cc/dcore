package app.core.feature.safety

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * «اگه کسی تهدیدت کرد»: the five steps in their order, the ones that are
 * done from the page (write to the team, hide the profile, call the cyber
 * police or open its site), the promise that nobody's family is told, and
 * the profile's switch in each of its states. Everything is reachable at
 * large text on a small phone.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "fa-w411dp-h891dp")
class ThreatenedScreenTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private fun show(profile: HideProfile = HideProfile()) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                ThreatenedScreen(
                    profile = profile,
                    onBack = { calls += "back" },
                    onSupport = { calls += "team" },
                    onHide = { calls += "hide:$it" },
                    onCall = { calls += "call" },
                    onSite = { calls += "site" },
                )
            }
        }
        compose.waitForIdle()
    }

    private fun press(text: String) = compose.onNode(hasText(text, substring = true)).performScrollTo().performSemanticsAction(SemanticsActions.OnClick)

    @Test
    fun theStepsComeInTheirOrder() {
        show()
        val tops = listOf("نه پول بده", "همه‌چی رو نگه دار", "گزارشش کن", "پروفایلت رو پنهان کن", "به پلیس فتا خبر بده").map { title ->
            compose.onNode(hasText(title, substring = true)).fetchSemanticsNode().positionInRoot.y
        }
        assertEquals(tops.sorted(), tops)
        compose.onAllNodes(hasText("هیچ‌وقت با خونواده‌ات تماس نمی‌گیریم", substring = true)).assertCountEquals(1)
    }

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp", fontScale = 1.5f)
    fun whatHelpsIsDoneFromThePage() {
        show()
        press("پیام به پشتیبانی")
        press("همین حالا پنهانش کن")
        press("زنگ به")
        press("سایت پلیس فتا")
        assertEquals(listOf("team", "hide:true", "call", "site"), calls)
        assertTrue("the number is written in Persian digits", compose.onAllNodes(hasText("۰۹۶۳۸۰", substring = true)).fetchSemanticsNodes().isNotEmpty())
    }

    @Test
    fun aHiddenProfileSaysSoAndCanBeShownAgain() {
        show(HideProfile(hidden = true))
        compose.onAllNodes(hasText("همین حالا پنهانش کن")).assertCountEquals(0)
        compose.onAllNodes(hasText("پروفایلت پنهانه")).assertCountEquals(1)
        press("دوباره نشونش بده")
        assertEquals(listOf("hide:false"), calls)
    }

    @Test
    fun aChangeThatDidNotGoIsSaidUnderItsButton() {
        show(HideProfile(failed = true))
        compose.onAllNodes(hasText("همین حالا پنهانش کن")).assertCountEquals(1)
        compose.onAllNodes(hasText("یه مشکلی پیش اومد", substring = true)).assertCountEquals(1)
    }
}
