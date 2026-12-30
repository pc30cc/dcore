package app.core.feature.verify

import androidx.activity.ComponentActivity
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.feature.card.DetailsSource
import app.core.feature.card.ProfileDetails
import app.core.feature.card.ScreenTestData
import app.core.media.LocalRemoteImages
import app.core.model.Verification
import app.core.model.VerificationStatus
import app.core.ui.components.LocalVerifiedBadges
import app.core.ui.components.NameLine
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * The ways to the face check: Home's strip and its cross, the empty place
 * of a badge, the editor's card for each answer, what a badge says when it
 * is tapped, and the question before the main photo changes.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class FaceWaysTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val calls = mutableListOf<String>()

    private fun show(content: @Composable () -> Unit) {
        compose.setContent { AppTheme(template = Templates.White, content = content) }
        compose.waitForIdle()
    }

    private fun str(@StringRes id: Int) = compose.activity.getString(id)

    private fun press(@StringRes id: Int) {
        compose.onNode((hasText(str(id)) or hasContentDescription(str(id))) and hasClickAction()).performClick()
        compose.waitForIdle()
    }

    @Test
    fun theStripOpensThePageAndItsCrossSendsItAway() {
        var offer by mutableStateOf(FaceOffer.Try)
        show { FaceStrip(offer, { calls += "open" }, { calls += "later" }) }
        press(R.string.verify_home_later)
        press(R.string.verify_title)
        offer = FaceOffer.Yes
        compose.waitForIdle()
        press(R.string.verify_yes_title)
        compose.onNodeWithContentDescription(str(R.string.verify_home_later)).assertDoesNotExist()
        assertEquals(listOf("later", "open", "open"), calls)
    }

    @Test
    fun theEmptyPlaceIsExactlyWhereTheBadgeWillBe() {
        var verified by mutableStateOf(false)
        show {
            Row(Modifier.testTag("name")) {
                NameLine("Negar", "27", verified = verified)
                if (!verified) MissingBadge({ calls += "badge" })
            }
        }
        val without = compose.onNodeWithTag("name").getUnclippedBoundsInRoot()
        // The whole 48 dp around it are the button.
        compose.onNodeWithContentDescription(str(R.string.verify_badge_get)).performTouchInput { click(Offset(2f, 2f)) }
        compose.onNodeWithContentDescription(str(R.string.verify_badge_get)).performTouchInput { click(Offset(right - 2f, bottom - 2f)) }
        assertEquals(listOf("badge", "badge"), calls)
        verified = true
        compose.waitForIdle()
        val with = compose.onNodeWithTag("name").getUnclippedBoundsInRoot()
        assertEquals(with.width.value, without.width.value, 0.5f)
        assertEquals(with.bottom.value, without.bottom.value, 0.5f)
    }

    @Test
    fun theCardLeadsToThePageUnlessNothingCanBeDone() {
        var ui by mutableStateOf(FaceCheckUi(mainPhoto = MainPhoto.Approved))
        show { Column { FaceCard(ui, NOW, { calls += "open" }) } }
        fun turn(state: VerificationStatus, change: Verification.() -> Verification = { this }) {
            ui = FaceCheckUi(said = Verification(state).change(), mainPhoto = MainPhoto.Approved)
            compose.waitForIdle()
        }
        turn(VerificationStatus.None)
        press(R.string.verify_title)
        turn(VerificationStatus.Pending)
        press(R.string.verify_waits_title)
        turn(VerificationStatus.Verified)
        press(R.string.verify_badge_title)
        turn(VerificationStatus.Refused) { copy(reasonText = "It was too dark.") }
        compose.onNodeWithText("It was too dark.", substring = true).assertExists()
        press(R.string.verify_no_title)
        turn(VerificationStatus.Lapsed)
        press(R.string.verify_lapsed_title)
        assertEquals(List(5) { "open" }, calls)

        turn(VerificationStatus.None) { copy(nextStartAt = NOW.plusSeconds(3_600)) }
        compose.onNode(hasText(str(R.string.verify_title)) and hasClickAction()).assertDoesNotExist()
        turn(VerificationStatus.Unknown) { copy(reasonText = "Something newer.") }
        compose.onNodeWithText("Something newer.", substring = true).assertExists()
        compose.onNode(hasText(str(R.string.verify_title)) and hasClickAction()).assertDoesNotExist()
    }

    @Test
    fun whatStandsUnderTheCardMovesSoftlyWhenTheAnswerIsLonger() {
        // What this phone knows, before the server said that a film was never looked at.
        var ui by mutableStateOf(FaceCheckUi(said = Verification(VerificationStatus.None), mainPhoto = MainPhoto.Approved))
        show {
            Column(Modifier.width(320.dp)) {
                FaceCard(ui, NOW, {})
                Box(Modifier.testTag("under").size(8.dp))
            }
        }
        val under = { compose.onNodeWithTag("under").getUnclippedBoundsInRoot().top }
        val before = under()
        compose.mainClock.autoAdvance = false
        ui = ui.copy(said = Verification(VerificationStatus.None, expiredAt = NOW))
        val way = List(60) {
            compose.mainClock.advanceTimeByFrame()
            compose.waitForIdle()
            under() - before
        }
        val whole = way.last()
        assertTrue("it needs more room, $whole", whole > 10.dp)
        assertTrue("and takes it bit by bit: ${way.distinct()}", way.any { it > 1.dp && it < whole - 1.dp })
    }

    @Test
    fun aBadgeExplainsItselfAndLeadsToOnesOwn() {
        var mine by mutableStateOf(true)
        var open by mutableStateOf(true)
        show { if (open) BadgeSheet(onMine = { calls += "mine" }.takeIf { mine }, onDismiss = { open = false }) }
        compose.onNodeWithText(str(R.string.verify_about_line)).assertExists()
        press(R.string.verify_about_me)
        compose.waitUntil(5_000) { !open }
        assertEquals(listOf("mine"), calls)
        // Who has one is offered none.
        mine = false
        open = true
        compose.waitForIdle()
        compose.onNodeWithText(str(R.string.verify_about_line)).assertExists()
        compose.onNodeWithText(str(R.string.verify_about_me)).assertDoesNotExist()
    }

    private var badges by mutableStateOf(true)

    /** Somebody's page, and her name on it as TalkBack finds it: with what can be asked about her badge. */
    private fun page(): SemanticsNodeInteraction {
        show {
            CompositionLocalProvider(LocalRemoteImages provides false, LocalVerifiedBadges provides badges, LocalFaceCheckWay provides { calls += "face" }) {
                ProfileDetails(ScreenTestData.negar, ScreenTestData.catalog, DetailsSource.Deck, onDismiss = { calls += "gone" }, onPass = {}, onLike = {}, onSuperlike = null, onLikeItem = {})
            }
        }
        return compose.onNode(SemanticsMatcher("can be asked about its badge") { asks(it) != null })
    }

    private fun asks(name: SemanticsNode) = name.config.getOrNull(SemanticsActions.CustomActions).orEmpty().firstOrNull { it.label == str(R.string.verify_about_open) }

    @Test
    fun aFingerFindsTheBadgeAtTheEndOfTheirName() {
        val name = page()
        name.performTouchInput { click(Offset(right - 14.dp.toPx(), centerY)) }
        compose.waitForIdle()
        compose.onNodeWithText(str(R.string.verify_about_line)).assertExists()
        badges = false
        compose.waitForIdle()
        name.assertDoesNotExist()
    }

    @Test
    fun theWayFromTheirBadgeOpensOnceTheirPageIsGone() {
        val name = page()
        compose.runOnUiThread { asks(name.fetchSemanticsNode())!!.action() }
        compose.waitForIdle()
        press(R.string.verify_about_me)
        compose.waitUntil(5_000) {
            compose.waitForIdle()
            calls.size == 2
        }
        assertEquals("one page at a time", listOf("gone", "face"), calls)
    }

    @Test
    fun theMainPhotoChangesAtOnceUnlessSomethingStandsOnIt() {
        var state by mutableStateOf(VerificationStatus.None)
        lateinit var guard: (() -> Unit) -> Unit
        show { guard = rememberMainPhotoGuard(FaceCheckUi(said = Verification(state))) }
        fun change() {
            compose.runOnUiThread { guard { calls += "changed" } }
            compose.waitForIdle()
        }
        for (free in listOf(VerificationStatus.None, VerificationStatus.Started, VerificationStatus.Refused, VerificationStatus.Lapsed)) {
            state = free
            compose.waitForIdle()
            change()
        }
        assertEquals(List(4) { "changed" }, calls)
        calls.clear()

        for ((held, words) in listOf(VerificationStatus.Verified to R.string.verify_photo_line, VerificationStatus.Pending to R.string.verify_photo_waits)) {
            state = held
            compose.waitForIdle()
            change()
            compose.onNodeWithText(str(words)).assertExists()
            assertEquals("not before they said so", emptyList<String>(), calls)
            press(R.string.verify_photo_stay)
            compose.waitUntil(5_000) { compose.onAllNodesWithTextCount(str(words)) == 0 }
            assertEquals(emptyList<String>(), calls)
            change()
            press(R.string.verify_photo_go)
            compose.waitUntil(5_000) { calls.isNotEmpty() }
            assertEquals(listOf("changed"), calls)
            compose.waitUntil(5_000) { compose.onAllNodesWithTextCount(str(words)) == 0 }
            calls.clear()
        }
    }

    @Test
    fun whileTheFaceCheckIsOffNoPhotoIsGuarded() {
        lateinit var guard: (() -> Unit) -> Unit
        show {
            guard = rememberMainPhotoGuard(null)
            Box(Modifier.size(1.dp))
        }
        compose.runOnUiThread { guard { calls += "changed" } }
        assertEquals(listOf("changed"), calls)
        assertTrue(compose.onAllNodesWithTextCount(str(R.string.verify_photo_title)) == 0)
    }

    private fun androidx.compose.ui.test.SemanticsNodeInteractionsProvider.onAllNodesWithTextCount(text: String) = onAllNodes(hasText(text)).fetchSemanticsNodes().size

    private companion object {
        val NOW: Instant = Instant.parse("2027-01-05T12:00:00Z")
    }
}
