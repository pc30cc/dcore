package app.core.feature.deck

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.isSelected
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.ResolvedTextDirection
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.click
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.performCustomAccessibilityActionWithLabel
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.feature.card.LikeTarget
import app.core.feature.card.ScreenTestData
import app.core.feature.match.LocalMatchMessages
import app.core.feature.match.MatchMessages
import app.core.feature.referral.LINE_TAG
import app.core.media.LocalRemoteImages
import app.core.model.BoostKind
import app.core.model.Catalog
import app.core.model.Controls
import app.core.model.DeckSuggestion
import app.core.model.FieldDef
import app.core.model.FieldOption
import app.core.model.Features
import app.core.model.DiscoveryPreferences
import app.core.model.Entitlements
import app.core.model.Id
import app.core.model.Intention
import app.core.model.ItemKind
import app.core.model.LikedItem
import app.core.model.PreferencesPatch
import app.core.model.ProfileCard
import app.core.model.Quota
import app.core.model.Quotas
import app.core.model.ReportReason
import app.core.model.SwipeAction
import app.core.model.Wallet
import app.core.sync.DeckBlock
import app.core.sync.DeckState
import app.core.sync.DeckStatus
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.PhotoOrigins
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * Every state of the deck screen, drawn from a state alone (no server, no
 * network), on a phone-sized screen, in the white template unless a test
 * asks for neon.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class DeckScreenTest {

    @get:Rule val compose = createComposeRule()

    private class Recorder : DeckActions {
        val calls = mutableListOf<String>()
        val swipes = mutableListOf<Pair<String, SwipeAction>>()
        val applied = mutableListOf<PreferencesPatch>()
        var opened: () -> Unit = {}
        override fun swiped(card: ProfileCard, action: SwipeAction) { swipes += card.id to action }
        override fun returnShown(id: String) { calls += "returnShown" }
        override fun openDetails(card: ProfileCard) {
            calls += "details:${card.id}"
            opened()
        }
        override fun closeDetails() { calls += "closeDetails" }
        override fun fromDetails(action: SwipeAction) { calls += "fromDetails:$action" }
        override fun openItemLike(target: LikeTarget) { calls += "itemLike:${target.item.kind}:${target.item.ref}" }
        override fun sendItemLike(target: LikeTarget, comment: String) { calls += "send:$comment" }
        override fun sendItemSuperlike(target: LikeTarget, comment: String) { calls += "super:${target.item.ref}:$comment" }
        override fun rewind() { calls += "rewind" }
        override fun openFilters() { calls += "filters" }
        override fun applyFilters(patch: PreferencesPatch) {
            calls += "apply"
            applied += patch
        }
        override fun widenDistance() { calls += "widenDistance" }
        override fun widenAge() { calls += "widenAge" }
        override fun widenActive() { calls += "widenActive" }
        override fun boost() { calls += "boost" }
        override fun startBoost(kind: BoostKind) { calls += "start:$kind" }
        override fun wakeUp() { calls += "wakeUp" }
        override fun retry() { calls += "retry" }
        override fun dismissSheet() { calls += "dismissSheet" }
        override fun dismissMatch() { calls += "dismissMatch" }
        override fun messageShown(id: Long) { calls += "messageShown" }
        override fun openChat(conversationId: Id?) { calls += "chat:$conversationId" }
        override fun openProfile() { calls += "profile" }
        override fun openExplore() { calls += "explore" }
        override fun writeTo(card: ProfileCard) { calls += "write:${card.id}" }
        override fun report(card: ProfileCard, reason: ReportReason, details: String?, block: Boolean) { calls += "report:${card.id}:$block" }
        override fun reportPhoto(card: ProfileCard, photoId: Id, reason: ReportReason, details: String?, block: Boolean) {
            calls += "reportPhoto:${card.id}:$photoId:${reason.wire}:$block"
        }
        override fun block(card: ProfileCard) { calls += "block:${card.id}" }
    }

    private val actions = Recorder()
    private val sent = mutableListOf<Pair<Id, String>>()
    private val origins = PhotoOrigins()
    private val behindBar = mutableListOf<Boolean>()

    // One composition per test (the rule allows one setContent): a test that draws both templates swaps these.
    private var shownState by mutableStateOf<DeckUiState?>(null)
    private var shownDark by mutableStateOf(false)
    private var shownCatalog by mutableStateOf(ScreenTestData.catalog)
    private var shownVerification by mutableStateOf(false)
    private var shownInvite by mutableStateOf<(() -> Unit)?>(null)
    private var shownControls by mutableStateOf(Controls.Own)
    private var composed = false

    /** What the panel says from now on; [show] opens the deck with it. */
    private fun panel(vararg says: Pair<String, JsonElement>) {
        shownControls = Controls(JsonObject(mapOf(*says)))
    }

    private fun show(state: DeckUiState, dark: Boolean = false) {
        // Off the screen first, so nothing (a typed message, a scroll) carries over from the last state.
        shownState = null
        compose.waitForIdle()
        shownDark = dark
        shownState = state
        if (!composed) {
            composed = true
            compose.setContent { shownState?.let { Screen(it, shownDark) } }
        }
        compose.waitForIdle()
    }

    /** [state] comes while the last one is still on the screen, as it does from the server. */
    private fun next(state: DeckUiState) {
        shownState = state
        compose.waitForIdle()
    }

    @Composable
    private fun Screen(state: DeckUiState, dark: Boolean) {
        AppTheme(template = if (dark) Templates.Neon else Templates.White) {
            CompositionLocalProvider(
                LocalRemoteImages provides false,
                LocalMatchMessages provides MatchMessages { id, text -> sent += id to text },
                LocalPhotoOrigins provides origins,
                LocalControls provides ControlsHere(shownControls),
            ) {
                DeckScreen(state, shownCatalog, 300, actions, onPhotoBehindBar = { behindBar += it }, onInvite = shownInvite, verification = shownVerification)
            }
        }
    }

    private fun passed(card: ProfileCard) = ready(card).let { it.copy(deck = it.deck.copy(rewindable = ScreenTestData.elif.id)) }

    private fun ready(vararg cards: ProfileCard) = DeckUiState(deck = DeckState(cards = cards.toList(), status = DeckStatus.Ready))

    @Test
    fun theMessageButtonWritesToThePersonOnTheCardAndFromTheirProfile() {
        val write = "Message them"
        val her = ScreenTestData.negar
        for (dark in listOf(false, true)) {
            actions.calls.clear()
            show(ready(her), dark)
            compose.onNodeWithContentDescription(write).assertIsDisplayed().performClick()
            assertEquals(listOf("write:${her.id}"), actions.calls)
        }
        actions.calls.clear()
        show(ready(her).copy(details = her))
        compose.onNode(hasContentDescription(write) and hasAnyAncestor(isDialog())).performClick()
        assertEquals(listOf("write:${her.id}"), actions.calls)
    }

    /** Taps at the card's sides, forward and back: back once did nothing, the tap holding the first photo's place. */
    @Test
    fun tapsPageThePhotosForwardAndBack() {
        for (dark in listOf(false, true)) {
            show(ready(ScreenTestData.negar), dark)
            val card = compose.onNode(androidx.compose.ui.test.hasStateDescription("Photo 1 of 4"))
            card.performTouchInput { click(Offset(width * 0.85f, height * 0.4f)) }
            compose.waitForIdle()
            val second = compose.onNode(androidx.compose.ui.test.hasStateDescription("Photo 2 of 4"))
            second.performTouchInput { click(Offset(width * 0.85f, height * 0.4f)) }
            compose.waitForIdle()
            val third = compose.onNode(androidx.compose.ui.test.hasStateDescription("Photo 3 of 4"))
            third.performTouchInput { click(Offset(width * 0.15f, height * 0.4f)) }
            compose.waitForIdle()
            compose.onNode(androidx.compose.ui.test.hasStateDescription("Photo 2 of 4")).assertExists()
        }
    }

    @Test
    fun loadingIsACardShapedPlaceholderWithTheButtonsOff() {
        show(DeckUiState(deck = DeckState(status = DeckStatus.Loading)))
        compose.onNodeWithContentDescription("Loading").assertIsDisplayed()
        compose.onNodeWithContentDescription("Like").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Pass").assertIsNotEnabled()
    }

    /** The tab bar turns clear for the photo's dark ground, and that is there before the photo is. */
    @Test
    fun theTabBarIsClearFromTheFirstMomentAndNotUnderThePageAfterTheLastCard() {
        for (dark in listOf(false, true)) {
            behindBar.clear()
            show(DeckUiState(deck = DeckState(status = DeckStatus.Loading)), dark)
            assertEquals("dark=$dark", listOf(true), behindBar)
            show(ready(ScreenTestData.negar), dark)
            assertEquals("dark=$dark", true, behindBar.last())
            show(DeckUiState(deck = DeckState(status = DeckStatus.Exhausted)), dark)
            assertEquals("dark=$dark", false, behindBar.last())
        }
    }

    @Test
    fun theTopCardShowsNameAgeBadgeJobAndOneLineInBothTemplates() {
        for (dark in listOf(false, true)) {
            show(ready(ScreenTestData.negar, ScreenTestData.elif), dark)
            compose.onNodeWithText("\u2068Negar\u2069, ", useUnmergedTree = true).assertIsDisplayed()
            compose.onNodeWithText("27", useUnmergedTree = true).assertIsDisplayed()
            compose.onNodeWithText("\u2068Architect\u2069", useUnmergedTree = true).assertIsDisplayed()
            compose.onNodeWithText("\u2068Tehran\u2069, 4 km", useUnmergedTree = true).assertIsDisplayed()
            // Under the line, the first photo says what she looks for and how tall she is; that she likes the reader is not written on it.
            compose.onNodeWithText("Something serious", useUnmergedTree = true).assertIsDisplayed()
            compose.onNodeWithText("168 cm", useUnmergedTree = true).assertIsDisplayed()
            compose.onNodeWithText("Likes you", useUnmergedTree = true).assertDoesNotExist()
            // TalkBack reads the whole card as one sentence, what it shows and that they like you.
            compose.onNodeWithContentDescription("$NEGAR. \u2068Architect\u2069. $NEARBY. $SHORT").assertExists()
        }
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun theJobAndTheCityShareOneQuietLineUnderTheNameInBothTemplates() {
        for (dark in listOf(false, true)) {
            show(ready(ScreenTestData.negar), dark)
            val name = compose.onNodeWithText("\u2068Negar\u2069, ", useUnmergedTree = true).getBoundsInRoot()
            val job = compose.onNodeWithText("\u2068Architect\u2069", useUnmergedTree = true).getBoundsInRoot()
            val city = compose.onNodeWithText("\u2068Tehran\u2069, 4 km", useUnmergedTree = true).getBoundsInRoot()
            assertTrue("dark=$dark: the job is under the name (${job.top} vs ${name.bottom})", job.top >= name.bottom)
            assertEquals("dark=$dark: on one line", job.top, city.top)
            assertTrue("dark=$dark: the job first (${job.right} vs ${city.left})", job.right <= city.left)
        }
    }

    /** One fact at a time under the line, another on each photo; past the last there is none, and no empty room for it. */
    @Test
    fun everyPhotoTellsSomethingElse() {
        show(ready(ScreenTestData.negar.copy(photos = (9001L..9005L).map(ScreenTestData::photo))))
        val told = listOf("Something serious", "Mountains and bitter coffee.", "A trip north with no plan", "A long Friday breakfast")
        val card = compose.onNodeWithContentDescription(NEGAR, substring = true)
        for (photo in told.indices) {
            told.forEachIndexed { i, words ->
                val line = compose.onNodeWithText(words, useUnmergedTree = true)
                if (i == photo) line.assertIsDisplayed() else line.assertDoesNotExist()
            }
            // Whoever cannot see it hears it with the photo.
            compose.onNodeWithContentDescription(told[photo], substring = true).assertExists()
            card.performCustomAccessibilityActionWithLabel("Next photo")
            compose.waitForIdle()
        }
        told.forEach { compose.onNodeWithText(it, useUnmergedTree = true).assertDoesNotExist() }
        val city = compose.onNodeWithText("\u2068Tehran\u2069, 4 km", useUnmergedTree = true).getBoundsInRoot()
        val like = compose.onNodeWithContentDescription("Like").getBoundsInRoot()
        assertTrue("the words stand just above the buttons (${like.top - city.bottom})", like.top - city.bottom < 32.dp)
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun aLongJobStaysOneEllipsisedLineInBothTemplates() {
        val long = "Senior landscape architect and urban designer at a studio by the sea, weekends in the mountains"
        val card = ScreenTestData.negar.copy(job = "$long\n$long")
        for (dark in listOf(false, true)) {
            show(ready(card), dark)
            val results = mutableListOf<TextLayoutResult>()
            compose.onNodeWithText("\u2068$long $long\u2069", useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode()
                .config[SemanticsActions.GetTextLayoutResult].action?.invoke(results)
            val layout = results.single()
            assertEquals("dark=$dark", 1, layout.lineCount)
            assertTrue("dark=$dark: ellipsised", layout.isLineEllipsized(0))
            compose.onNodeWithText("\u2068Tehran\u2069, 4 km", useUnmergedTree = true).assertIsDisplayed()
        }
    }

    @Test
    fun aCardWithoutAJobHasNoJobLineInBothTemplates() {
        for (job in listOf(null, "", " \n ")) {
            for (dark in listOf(false, true)) {
                show(ready(ScreenTestData.negar.copy(job = job)), dark)
                val name = compose.onNodeWithText("\u2068Negar\u2069, ", useUnmergedTree = true).getBoundsInRoot()
                val city = compose.onNodeWithText("\u2068Tehran\u2069, 4 km", useUnmergedTree = true).getBoundsInRoot()
                // The city follows the name straight away: no empty line between them.
                assertTrue("job=$job dark=$dark: ${city.top - name.bottom}", city.top - name.bottom < 8.dp)
                compose.onNodeWithText("\u2068\u2069", useUnmergedTree = true).assertDoesNotExist()
                compose.onNodeWithContentDescription("$NEGAR. $NEARBY. $SHORT").assertExists()
            }
        }
    }

    @Test
    fun aJobWrittenOnSeveralLinesIsOneLineWhateverTheBreak() {
        for (breaks in listOf("\n", "\r\n \n", "\u2028", "\u2029", "\u0085")) {
            show(ready(ScreenTestData.negar.copy(job = "Architect${breaks}at a studio")))
            compose.onNodeWithText("\u2068Architect at a studio\u2069", useUnmergedTree = true).assertIsDisplayed()
        }
    }

    /** The photo is the page: it takes all of it whatever is written on it, and so does what stands in for it while it loads. */
    @Test
    @Config(fontScale = 1.5f)
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun thePhotoFillsTheWholeScreenWhateverIsWrittenOnIt() {
        for (dark in listOf(false, true)) {
            for (card in listOf(ScreenTestData.negar, ScreenTestData.negar.copy(job = null, prompts = emptyList(), about = null))) {
                show(ready(card), dark)
                val screen = compose.onRoot().getBoundsInRoot()
                assertEquals(screen, compose.onNodeWithContentDescription(NEGAR, substring = true).getBoundsInRoot())
            }
            show(DeckUiState(deck = DeckState(status = DeckStatus.Loading)), dark)
            assertEquals(compose.onRoot().getBoundsInRoot(), compose.onNodeWithContentDescription("Loading").getBoundsInRoot())
        }
    }

    /** The job's line as laid out: [text] is the whole isolated job. */
    private fun jobLayout(text: String): TextLayoutResult {
        val results = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(text, useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode()
            .config[SemanticsActions.GetTextLayoutResult].action?.invoke(results)
        return results.single()
    }

    @Test
    @Config(qualifiers = "+fa-ldrtl")
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun aLatinJobInAPersianScreenReadsLeftToRightInsideARightToLeftLine() {
        for (dark in listOf(false, true)) {
            show(ready(ScreenTestData.negar), dark)
            val layout = jobLayout("\u2068Architect\u2069")
            assertEquals("dark=$dark", ResolvedTextDirection.Rtl, layout.getParagraphDirection(0))
            assertEquals("dark=$dark", ResolvedTextDirection.Ltr, layout.getBidiRunDirection(1))
            // Read before the city: on its right.
            val job = compose.onNodeWithText("\u2068Architect\u2069", useUnmergedTree = true).getBoundsInRoot()
            val city = compose.onNodeWithText("\u2068Tehran\u2069، ۴ کیلومتر", useUnmergedTree = true).getBoundsInRoot()
            assertTrue("dark=$dark (${job.left} vs ${city.right})", job.left >= city.right)
        }
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun aPersianJobInAnEnglishScreenReadsRightToLeftInsideALeftToRightLine() {
        for (dark in listOf(false, true)) {
            show(ready(ScreenTestData.negar.copy(job = "معمار")), dark)
            val layout = jobLayout("\u2068معمار\u2069")
            assertEquals("dark=$dark", ResolvedTextDirection.Ltr, layout.getParagraphDirection(0))
            assertEquals("dark=$dark", ResolvedTextDirection.Rtl, layout.getBidiRunDirection(1))
            // Read before the city: on its left.
            val job = compose.onNodeWithText("\u2068معمار\u2069", useUnmergedTree = true).getBoundsInRoot()
            val city = compose.onNodeWithText("\u2068Tehran\u2069, 4 km", useUnmergedTree = true).getBoundsInRoot()
            assertTrue("dark=$dark (${job.right} vs ${city.left})", job.right <= city.left)
        }
    }

    @Test
    fun aDistanceUnderTheFloorReadsUnder() {
        show(ready(ScreenTestData.elif))
        compose.onNodeWithText("\u2068İstanbul\u2069, Under 2 km", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    fun theButtonsThrowTheTopCard() {
        show(ready(ScreenTestData.negar, ScreenTestData.elif))
        compose.onNodeWithContentDescription("Like").performClick()
        compose.waitForIdle()
        assertEquals(listOf("bnegar2kq7xm4" to SwipeAction.Like), actions.swipes)
    }

    @Test
    fun passAndSuperLikeButtonsToo() {
        show(ready(ScreenTestData.negar), dark = true)
        compose.onNodeWithContentDescription("Pass").performClick()
        compose.waitForIdle()
        assertEquals(SwipeAction.Pass, actions.swipes.single().second)
    }

    @Test
    fun theRewindIsThereOnlyAfterAPassAndTheSuperLikeIsOffTheCard() {
        show(ready(ScreenTestData.negar))
        compose.onNodeWithContentDescription("Undo last pass").assertDoesNotExist()
        compose.onNodeWithContentDescription("Super like").assertDoesNotExist()
        show(passed(ScreenTestData.negar))
        compose.onNodeWithContentDescription("Undo last pass").performClick()
        assertEquals(listOf("rewind"), actions.calls)
    }

    /** The panel takes the way back and the boost off the header; whoever has them keeps them. */
    @Test
    fun theHeadersButtonsAreThePanelsWordAndStayWithWhoeverHasThem() {
        panel("discover.rewind" to JsonPrimitive(false), "discover.boost" to JsonPrimitive(false))
        val her = passed(ScreenTestData.negar)
        for (who in listOf(null, Entitlements(), Entitlements(quotas = Quotas(boosts = Quota(limit = 1, used = 1))))) {
            show(her.copy(entitlements = who))
            compose.onNodeWithContentDescription("Undo last pass").assertDoesNotExist()
            compose.onNodeWithContentDescription("Boost").assertDoesNotExist()
        }
        show(her.copy(entitlements = Entitlements(plan = "plus", features = Features(rewind = true), wallet = Wallet(boost = 1))))
        compose.onNodeWithContentDescription("Undo last pass").performClick()
        assertEquals(listOf("rewind"), actions.calls)
        compose.onNodeWithContentDescription("Boost").assertIsDisplayed()
        show(her.copy(entitlements = Entitlements(wallet = Wallet(spotlight = 1))))
        compose.onNodeWithContentDescription("Boost").assertIsDisplayed()
        // One that runs says how long it still does, and is not taken from the screen under it.
        show(her.copy(entitlements = Entitlements(boostEndsAt = Instant.now().plusSeconds(12 * 60 + 30))))
        compose.onNodeWithContentDescription("Boosted for 13 more minutes").assertIsDisplayed()
    }

    /** What stands between the pass and the like is the panel's; a super like from there is the card's own. */
    @Test
    fun theMiddleOfTheRowIsWhatThePanelPutsThere() {
        val her = ScreenTestData.negar
        val some = Entitlements(quotas = Quotas(superlikes = Quota(limit = 1, used = 0)), wallet = Wallet(superlike = 2))
        panel("discover.buttons" to JsonPrimitive("pass_super_like"))
        show(ready(her).copy(entitlements = some))
        compose.onNodeWithContentDescription("Message them").assertDoesNotExist()
        compose.onNodeWithContentDescription("Super like. 3 super likes left").assertIsDisplayed().performClick()
        compose.waitForIdle()
        assertEquals(listOf(her.id to SwipeAction.Superlike), actions.swipes)
        // Whoever bought messages has their button beside it.
        show(ready(her).copy(entitlements = some.copy(wallet = Wallet(superlike = 2, dm = 5))))
        compose.onNodeWithContentDescription("Super like. 3 super likes left").assertIsDisplayed()
        compose.onNodeWithContentDescription("Message them").performClick()
        assertEquals(listOf("write:${her.id}"), actions.calls)
        panel("discover.buttons" to JsonPrimitive("pass_like"))
        show(ready(her).copy(entitlements = some))
        for (gone in listOf("Message them", "Super like. 3 super likes left")) compose.onNodeWithContentDescription(gone).assertDoesNotExist()
        for (stays in listOf("Pass", "Like")) compose.onNodeWithContentDescription(stays).assertIsDisplayed()
    }

    @Test
    fun theLineUnderTheNameAndTheWordsOnThePhotosFollowThePanel() {
        fun order(shown: List<String>, off: List<String> = emptyList()) = JsonObject(mapOf("order" to JsonArray((shown + off).map(::JsonPrimitive)), "off" to JsonArray(off.map(::JsonPrimitive))))
        panel("discover.card_line" to order(listOf("place", "job"), off = listOf("online")), "discover.card_facts" to order(listOf("about", "facts"), off = listOf("answers", "interests")), "discover.card_chips" to JsonPrimitive(1))
        show(ready(ScreenTestData.negar))
        compose.onNodeWithText("Online", useUnmergedTree = true).assertDoesNotExist()
        val line = "\u2068Tehran\u2069, 4 km. \u2068Architect\u2069"
        val card = compose.onNodeWithContentDescription("$line. Mountains and bitter coffee.", substring = true).assertExists()
        card.performCustomAccessibilityActionWithLabel("Next photo")
        compose.waitForIdle()
        compose.onNodeWithText("Something serious", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("168 cm", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithContentDescription("$line. Something serious", substring = true).assertExists()
    }

    @Test
    fun draggingTheCardUpSendsASuperLike() {
        for (dark in listOf(false, true)) {
            actions.swipes.clear()
            show(ready(ScreenTestData.negar, ScreenTestData.elif), dark)
            compose.onNodeWithContentDescription(NEGAR, substring = true).performTouchInput {
                swipe(Offset(centerX, height * 0.45f), Offset(centerX, height * 0.05f), durationMillis = 600)
            }
            compose.waitForIdle()
            assertEquals(listOf(ScreenTestData.negar.id to SwipeAction.Superlike), actions.swipes)
        }
    }

    /** The words are the way into the page: pulled up they open it, over a photo that has not moved, and nothing is sent. */
    @Test
    fun pullingTheNameUpOpensTheProfileInstead() {
        for (dark in listOf(false, true)) {
            var photo: Rect? = null
            actions.calls.clear()
            actions.opened = { photo = origins.take()?.bounds() }
            show(ready(ScreenTestData.negar, ScreenTestData.elif), dark)
            val name = compose.onNodeWithText("\u2068Negar\u2069, ", useUnmergedTree = true).getBoundsInRoot()
            compose.onNodeWithContentDescription(NEGAR, substring = true).performTouchInput {
                val y = ((name.top + name.bottom) / 2).toPx()
                swipe(Offset(centerX, y), Offset(centerX, y - height * 0.3f), durationMillis = 300)
            }
            compose.waitForIdle()
            assertEquals("dark=$dark", listOf("details:${ScreenTestData.negar.id}"), actions.calls)
            assertEquals(emptyList<Pair<String, SwipeAction>>(), actions.swipes)
            assertEquals("dark=$dark", compose.onRoot().fetchSemanticsNode().boundsInWindow, photo)
        }
    }

    @Test
    fun draggedSidewaysAndLetGoEarlyTheCardStaysAndFurtherItIsThrown() {
        show(ready(ScreenTestData.negar, ScreenTestData.elif))
        val card = compose.onNodeWithContentDescription(NEGAR, substring = true)
        fun drag(share: Float) = card.performTouchInput {
            val from = Offset(centerX, height * 0.4f)
            // Slow at the end: only how far it went counts.
            swipe(from, from + Offset(width * share, 0f), durationMillis = 2_000)
        }
        drag(0.12f)
        compose.waitForIdle()
        assertEquals(emptyList<Pair<String, SwipeAction>>(), actions.swipes)
        drag(-0.45f)
        compose.waitForIdle()
        assertEquals(listOf(ScreenTestData.negar.id to SwipeAction.Pass), actions.swipes)
    }

    /** A boost costs something: what it does is said first, and one that runs says how long it still does. */
    @Test
    fun theHeadersBoostAsksBeforeItSpendsOne() {
        val some = Entitlements(quotas = Quotas(boosts = Quota(limit = 1, used = 0)))
        show(ready(ScreenTestData.negar).copy(entitlements = some))
        compose.onNodeWithContentDescription("Boost").performClick()
        assertEquals(emptyList<String>(), actions.calls)
        compose.onNode(hasText("Boost") and hasAnyAncestor(isDialog())).performClick()
        assertEquals(listOf("boost"), actions.calls)
        // One runs: the button says its minutes, and a tap spends nothing.
        show(ready(ScreenTestData.negar).copy(entitlements = some.copy(boostEndsAt = Instant.now().plusSeconds(12 * 60 + 30))))
        compose.onNodeWithContentDescription("Boosted for 13 more minutes").performClick()
        compose.onNodeWithText("Boosted for 13 more minutes").assertIsDisplayed()
        assertEquals(listOf("boost"), actions.calls)
    }

    @Test
    fun theHeaderLeadsToExplore() {
        show(ready(ScreenTestData.negar))
        compose.onNodeWithText("Explore").performClick()
        assertEquals(listOf("explore"), actions.calls)
    }

    @Test
    @Config(qualifiers = "+fa")
    fun persianRewindIsNotNamedBack() {
        show(passed(ScreenTestData.negar))
        compose.onNodeWithContentDescription("برگردوندن آخرین رد").performClick()
        assertEquals(listOf("rewind"), actions.calls)
        // Exact match: no button on the deck is read as the back button's word.
        compose.onAllNodesWithContentDescription("برگشت").assertCountEquals(0)
    }

    @Test
    @Config(qualifiers = "+tr")
    fun turkishRewindHasItsOwnName() {
        show(passed(ScreenTestData.negar))
        compose.onNodeWithContentDescription("Son geçişi geri al").performClick()
        assertEquals(listOf("rewind"), actions.calls)
    }

    @Test
    fun aRunningSpotlightSaysSoAtTheEndOfTheDeck() {
        val deck = DeckState(status = DeckStatus.Exhausted, suggestions = listOf(DeckSuggestion.Boost))
        show(DeckUiState(deck = deck, entitlements = Entitlements(boostEndsAt = Instant.now().plusSeconds(10 * 60), boostKind = BoostKind.Spotlight)))
        compose.onNodeWithText("In the spotlight for", substring = true).assertExists()
    }

    @Test
    fun theBoostChoiceOffersBothAndSaysHowManySpotlightsAreLeft() {
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.BoostChoice, entitlements = Entitlements(wallet = Wallet(spotlight = 3))))
        compose.onNodeWithText("Boost or spotlight?").assertExists()
        compose.onNodeWithText("You have 3", substring = true).assertExists()
        // The sheet goes down first, then what was chosen starts.
        compose.onNodeWithText("Spotlight").performClick()
        compose.waitForIdle()
        assertEquals(listOf("dismissSheet", "start:Spotlight"), actions.calls)
        actions.calls.clear()
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.BoostChoice, entitlements = Entitlements(wallet = Wallet(spotlight = 3))))
        compose.onNodeWithText("Boost").performClick()
        compose.waitForIdle()
        assertEquals(listOf("dismissSheet", "start:Boost"), actions.calls)
    }

    @Test
    @Config(qualifiers = "+fa")
    fun persianBoostChoiceUsesPersianDigits() {
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.BoostChoice, entitlements = Entitlements(wallet = Wallet(spotlight = 3))))
        compose.onNodeWithText("بوست یا نمایش ویژه؟").assertExists()
        compose.onNodeWithText("۳ تا داری", substring = true).assertExists()
        compose.onNodeWithText("نمایش ویژه").performClick()
        compose.waitForIdle()
        assertEquals(listOf("dismissSheet", "start:Spotlight"), actions.calls)
    }

    @Test
    fun theNameLineOnThePhotoOpensTheProfileInBothTemplates() {
        for (dark in listOf(false, true)) {
            actions.calls.clear()
            show(ready(ScreenTestData.negar, ScreenTestData.elif), dark)
            // The card's own node carries the click, named for TalkBack; a finger's tap on the name does the same.
            val card = compose.onNodeWithContentDescription(NEGAR, substring = true)
            card.assert(SemanticsMatcher("open labelled") { it.config.getOrElseNullable(SemanticsActions.OnClick) { null }?.label == "Open profile" })
            card.performSemanticsAction(SemanticsActions.OnClick)
            compose.onNodeWithText("\u2068Negar\u2069, ", useUnmergedTree = true).performTouchInput { click() }
            compose.waitForIdle()
            assertEquals(List(2) { "details:bnegar2kq7xm4" }, actions.calls)
        }
    }

    @Test
    fun talkBackCanLikePassAndOpenWithoutSwiping() {
        show(ready(ScreenTestData.negar, ScreenTestData.elif))
        val card = compose.onNodeWithContentDescription(NEGAR, substring = true)
        card.performCustomAccessibilityActionWithLabel("Open profile")
        assertTrue("details:bnegar2kq7xm4" in actions.calls)
        card.performCustomAccessibilityActionWithLabel("Pass")
        compose.waitForIdle()
        assertEquals(listOf("bnegar2kq7xm4" to SwipeAction.Pass), actions.swipes)
    }

    @Test
    fun theSuperLikeButtonSaysHowManyAreLeft() {
        val entitlements = Entitlements(quotas = Quotas(superlikes = Quota(limit = 1, used = 0)), wallet = Wallet(superlike = 2))
        show(ready(ScreenTestData.negar).copy(entitlements = entitlements, details = ScreenTestData.negar))
        compose.onNodeWithContentDescription("Super like. 3 super likes left").performClick()
        assertEquals(listOf("fromDetails:Superlike"), actions.calls)
    }

    @Test
    fun theEndOfTheDeckOffersOneFixTheDistanceFirst() {
        val prefs = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 50)
        show(
            DeckUiState(
                deck = DeckState(status = DeckStatus.Exhausted, suggestions = listOf(DeckSuggestion.WidenDistance, DeckSuggestion.WidenAge, DeckSuggestion.Boost)),
                preferences = prefs,
            ),
        )
        compose.onNodeWithText("You’ve seen everyone for now").assertIsDisplayed()
        compose.onNodeWithText("Search up to 100 km").performClick()
        // One fix at a time: the other widening waits its turn, the filters are the corner button.
        compose.onNodeWithText("Widen ages to 20–37").assertDoesNotExist()
        compose.onNodeWithContentDescription("Filters").performClick()
        // The deck can be asked again, and the boost the server suggests is there without widening anything.
        compose.onNodeWithText("Check again").performClick()
        compose.onNodeWithText("Boost").performClick()
        assertEquals(listOf("widenDistance", "filters", "retry", "boost"), actions.calls)
    }

    /** Asked for more, the page at the end waits for the answer itself: the button that asked is busy, and nothing dark flashes between. */
    @Test
    fun askedForMoreThePageAtTheEndStaysUntilSomeoneComes() {
        val end = DeckUiState(deck = DeckState(status = DeckStatus.Exhausted), preferences = DiscoveryPreferences(maxDistanceKm = 50))
        val asking = end.copy(deck = end.deck.copy(status = DeckStatus.Loading))
        val busy = hasStateDescription("Loading")
        for (dark in listOf(false, true)) {
            show(end, dark)
            behindBar.clear()
            compose.onNodeWithText("Check again").performClick()
            next(asking)
            compose.onNodeWithText("You’ve seen everyone for now").assertIsDisplayed()
            compose.onNodeWithContentDescription("Loading").assertDoesNotExist()
            compose.onNode(hasText("Check again") and busy).assertIsNotEnabled()
            compose.onNode(hasText("Search up to 100 km") and busy).assertDoesNotExist()
            // Nobody new: everything is where it was.
            next(end)
            compose.onNodeWithText("Check again").assertIsEnabled()
            compose.onNode(busy).assertDoesNotExist()
            // A wider search is asked for with the page's own button.
            next(end.copy(saving = true))
            compose.onNode(hasText("Search up to 100 km") and busy).assertIsNotEnabled()
            next(asking)
            compose.onNode(hasText("Search up to 100 km") and busy).assertIsNotEnabled()
            assertEquals("dark=$dark", emptyList<Boolean>(), behindBar)
            // Someone new: their card is there, and the page gone from under it.
            next(ready(ScreenTestData.negar))
            compose.onNodeWithContentDescription(NEGAR, substring = true).assertIsDisplayed()
            compose.onNodeWithText("You’ve seen everyone for now").assertDoesNotExist()
            assertEquals("dark=$dark", listOf(true), behindBar)
        }
    }

    @Test
    fun theEndOfTheDeckLeadsToExploreWhoseListsGoOn() {
        show(
            DeckUiState(
                deck = DeckState(status = DeckStatus.Exhausted, suggestions = listOf(DeckSuggestion.WidenAge)),
                preferences = DiscoveryPreferences(ageMin = 18, ageMax = 99, maxDistanceKm = 50),
            ),
        )
        // Nothing left to widen: checking again is the button, Explore the text action under it.
        compose.onNodeWithText("Check again").assertIsDisplayed()
        compose.onNodeWithText("Look around in Explore").performClick()
        assertEquals(listOf("explore"), actions.calls)
    }

    /** Under everything else, while invites are on and the panel wants it: one line, which goes the moment they are closed. */
    @Test
    fun theLastLineAtTheEndOfTheDeckLeadsToTheInvitation() {
        val end = DeckUiState(deck = DeckState(status = DeckStatus.Exhausted), preferences = DiscoveryPreferences(maxDistanceKm = 50))
        val line = compose.onNodeWithTag(LINE_TAG)
        var asked = 0
        shownInvite = { asked++ }
        for (dark in listOf(false, true)) {
            show(end, dark)
            line.assertIsDisplayed().performClick()
        }
        assertEquals(2, asked)
        show(ready(ScreenTestData.negar))
        line.assertDoesNotExist()

        panel("invite.deck_line" to JsonPrimitive(false))
        show(end)
        line.assertDoesNotExist()
        panel()
        compose.waitForIdle()
        line.assertIsDisplayed()
        shownInvite = null
        compose.waitForIdle()
        line.assertDoesNotExist()
    }

    @Test
    fun aRunningBoostSaysItsMinutesAtTheEndOfTheDeck() {
        show(
            DeckUiState(
                deck = DeckState(status = DeckStatus.Exhausted, suggestions = listOf(DeckSuggestion.WidenDistance, DeckSuggestion.WidenAge, DeckSuggestion.Boost)),
                preferences = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 50),
                entitlements = Entitlements(boostEndsAt = Instant.now().plusSeconds(12 * 60 + 30)),
            ),
        )
        compose.onNodeWithText("Boosted for 13 more minutes").assertIsDisplayed()
        compose.onNodeWithText("Boost").assertDoesNotExist()
    }

    @Test
    fun withoutABoostSuggestedTheEndOfTheDeckStillChecksAgain() {
        show(
            DeckUiState(
                deck = DeckState(status = DeckStatus.Exhausted, suggestions = listOf(DeckSuggestion.WidenAge)),
                preferences = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 50),
            ),
        )
        compose.onNodeWithText("Widen ages to 20–37").assertIsDisplayed()
        compose.onNodeWithText("Boost").assertDoesNotExist()
        compose.onNodeWithText("Check again").performClick()
        assertEquals(listOf("retry"), actions.calls)
    }

    @Test
    fun theFixMovesOnToTheAgesThenABoostThenCheckingAgain() {
        val suggestions = listOf(DeckSuggestion.WidenDistance, DeckSuggestion.WidenAge, DeckSuggestion.Boost)
        val country = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 300, wholeCountry = true)
        fun at(prefs: DiscoveryPreferences, list: List<DeckSuggestion> = suggestions) =
            outOfCardsFix(DeckUiState(deck = DeckState(status = DeckStatus.Exhausted, suggestions = list), preferences = prefs))
        assertEquals(OutOfCardsFix.Age, at(country))
        assertEquals(OutOfCardsFix.Boost, at(country.copy(ageMin = 18, ageMax = 99)))
        assertEquals(OutOfCardsFix.CheckAgain, at(country.copy(ageMin = 18, ageMax = 99), suggestions.dropLast(1)))

        show(DeckUiState(deck = DeckState(status = DeckStatus.Exhausted, suggestions = suggestions), preferences = country))
        compose.onNodeWithText("Widen ages to 20–37").performClick()
        assertEquals(listOf("widenAge"), actions.calls)
    }

    @Test
    fun widenedAsFarAsItGoesTheNextStepIsTheWholeCountry() {
        show(
            DeckUiState(
                deck = DeckState(status = DeckStatus.Exhausted, suggestions = listOf(DeckSuggestion.WidenDistance)),
                preferences = DiscoveryPreferences(maxDistanceKm = 300),
            ),
        )
        compose.onNodeWithText("Search the whole country").assertIsDisplayed()
    }

    @Test
    fun withoutTheFiltersYetTheButtonStillSaysWhatItDoes() {
        show(DeckUiState(deck = DeckState(status = DeckStatus.Exhausted)))
        compose.onNodeWithText("Search further away").assertIsDisplayed()
    }

    @Test
    fun offlineSaysSoAndRetries() {
        show(DeckUiState(deck = DeckState(status = DeckStatus.Offline)), dark = true)
        compose.onNodeWithText("You’re offline.").assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry"), actions.calls)
    }

    @Test
    fun aServerFailureSaysSoAndRetries() {
        show(DeckUiState(deck = DeckState(status = DeckStatus.Failed)))
        compose.onNodeWithText("Something went wrong.").assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry"), actions.calls)
    }

    @Test
    fun snoozedOffersToWakeUp() {
        show(DeckUiState(deck = DeckState(status = DeckStatus.Blocked(DeckBlock.Snoozed))))
        compose.onNodeWithText("Snooze is on").assertIsDisplayed()
        compose.onNodeWithText("Turn it off").performClick()
        assertEquals(listOf("wakeUp"), actions.calls)
    }

    @Test
    fun anUnfinishedProfileLeadsToTheProfile() {
        show(DeckUiState(deck = DeckState(status = DeckStatus.Blocked(DeckBlock.OnboardingIncomplete))))
        compose.onNodeWithText("Go to my profile").performClick()
        assertEquals(listOf("profile"), actions.calls)
    }

    @Test
    fun noLocationSaysWhatToDoAndRetries() {
        show(DeckUiState(deck = DeckState(status = DeckStatus.Blocked(DeckBlock.LocationRequired))))
        compose.onNodeWithText("Set your city first").assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry"), actions.calls)
    }

    @Test
    fun aNoticeIsShownOnceAndMarkedShown() {
        show(ready(ScreenTestData.negar).copy(message = DeckMessage(DeckNotice.LikeOffline, 1)))
        compose.onNodeWithText("You’re offline. Your like goes as soon as you’re back.").assertIsDisplayed()
    }

    @Test
    fun aBlockSaysTheyCannotFindYouAnymore() {
        show(ready(ScreenTestData.elif).copy(message = DeckMessage(DeckNotice.Blocked, 1, name = "Negar")))
        compose.onNodeWithText("\u2068Negar\u2069 can’t find you anymore.").assertIsDisplayed()
    }

    @Test
    fun theMatchMomentSendsTheFirstMessageAndLeadsToTheConversation() {
        for (dark in listOf(false, true)) {
            actions.calls.clear()
            sent.clear()
            show(ready(ScreenTestData.elif).copy(match = MatchUi(ScreenTestData.negar, "777", myPhoto = null)), dark)
            compose.onNodeWithText("You and \u2068Negar\u2069 matched!").assertIsDisplayed()
            // Nothing to send yet: the send does nothing.
            compose.onNodeWithContentDescription("Send").performClick()
            assertEquals(emptyList<String>(), actions.calls)
            compose.onNode(hasSetTextAction()).performTextInput("Hi Negar")
            compose.onNodeWithContentDescription("Send").performClick()
            assertEquals(listOf("777" to "Hi Negar"), sent)
            assertEquals(listOf("dismissMatch", "chat:777"), actions.calls)
        }
    }

    @Test
    fun laterClosesTheMatchMoment() {
        show(ready(ScreenTestData.elif).copy(match = MatchUi(ScreenTestData.negar, "777", myPhoto = null)))
        compose.onNodeWithText("Later").performClick()
        assertEquals(listOf("dismissMatch"), actions.calls)
        assertTrue(sent.isEmpty())
    }

    @Test
    fun theOpenProfileIsOneContinuousPageWithItsOwnLikes() {
        for (dark in listOf(false, true)) {
            actions.calls.clear()
            show(ready(ScreenTestData.negar).copy(details = ScreenTestData.negar), dark)
            // The first screen: the photos; the one shown can be liked on its own.
            compose.onNode(hasStateDescription("Photo 1 of 4") and hasAnyAncestor(isDialog())).performCustomAccessibilityActionWithLabel("Like this photo")
            val page = compose.onNode(hasScrollAction() and hasAnyAncestor(isDialog()))
            page.performScrollToNode(hasText("Mountains and bitter coffee."))
            page.performScrollToNode(hasText("Looking for"))
            page.performScrollToNode(hasContentDescription("Height: 168 cm"))
            page.performScrollToNode(hasText("A trip north with no plan"))
            compose.onNodeWithText("The best trip I took…").assertIsDisplayed()
            compose.onAllNodesWithContentDescription("Like this answer")[0].performClick()
            // The second photo follows the first answer; its own heart likes it.
            page.performScrollToNode(hasContentDescription("Photo 2 of 4"))
            compose.onAllNodesWithContentDescription("Like this photo")[0].performClick()
            page.performScrollToNode(hasText("A long Friday breakfast"))
            assertEquals(listOf("itemLike:Photo:9001", "itemLike:Prompt:1", "itemLike:Photo:9002"), actions.calls)
        }
    }

    @Test
    fun theOpenProfilesButtonsActOnThatPerson() {
        for (button in listOf("Like", "Pass")) {
            actions.calls.clear()
            show(ready(ScreenTestData.negar).copy(details = ScreenTestData.negar))
            compose.onNode(hasContentDescription(button) and hasAnyAncestor(isDialog())).performClick()
            assertEquals(listOf("fromDetails:$button"), actions.calls)
        }
        actions.calls.clear()
        show(ready(ScreenTestData.negar).copy(details = ScreenTestData.negar))
        compose.onNodeWithContentDescription("Close").performClick()
        // The page goes back into the card first.
        compose.waitForIdle()
        assertEquals(listOf("closeDetails"), actions.calls)
    }

    @Test
    fun theProfileCanBeBlockedAfterAConfirmation() {
        show(ready(ScreenTestData.negar).copy(details = ScreenTestData.negar))
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText("Block").performClick()
        compose.onNodeWithText("Block \u2068Negar\u2069?").assertIsDisplayed()
        // The confirming button of that question (the newest window).
        compose.onAllNodesWithText("Block").onLast().performClick()
        assertEquals(listOf("block:bnegar2kq7xm4"), actions.calls)
    }

    @Test
    fun theProfileEndsWithReportAndBlock() {
        show(ready(ScreenTestData.negar).copy(details = ScreenTestData.negar))
        val page = compose.onNode(hasScrollAction() and hasAnyAncestor(isDialog()))
        page.performScrollToNode(hasText("Report \u2068Negar\u2069"))
        compose.onNodeWithText("Report \u2068Negar\u2069").assertIsDisplayed()
    }

    @Test
    fun aVoiceAnswerCanBeLikedLikeAWrittenOne() {
        val voiced = ScreenTestData.negar.copy(
            prompts = listOf(
                app.core.model.ProfilePrompt(1, "A trip north with no plan"),
                app.core.model.ProfilePrompt(3, audioMs = 12_000, audioUrl = "https://media.test/a/3.m4a"),
            ),
        )
        show(ready(voiced).copy(details = voiced))
        val page = compose.onNode(hasScrollAction() and hasAnyAncestor(isDialog()))
        page.performScrollToNode(hasText("Hear it in my voice…"))
        compose.onNodeWithText("Hear it in my voice…").assertIsDisplayed()
        // The voice card's own heart, the first «like this answer» on the page (voice answers come first).
        compose.onAllNodesWithContentDescription("Like this answer")[0].performClick()
        assertEquals(listOf("itemLike:Prompt:3"), actions.calls)
    }

    @Test
    fun aReportFromTheProfileDoesNotSayMessagesGoWithIt() {
        show(ready(ScreenTestData.negar).copy(details = ScreenTestData.negar))
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText("Report \u2068Negar\u2069").performClick()
        // A profile report carries no conversation: the sheet says what the team looks at instead.
        compose.onNodeWithText("The team checks their profile with your report.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Their recent messages go with the report, so the team can check.").assertDoesNotExist()
        compose.onNodeWithText("Fake profile").performScrollTo().performClick()
        compose.onNodeWithText("Send report").performScrollTo().performClick()
        assertEquals(listOf("report:bnegar2kq7xm4:true"), actions.calls)
    }

    @Test
    fun thePhotoInViewIsReportedFromTheFirstScreensMore() {
        show(ready(ScreenTestData.negar).copy(details = ScreenTestData.negar))
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText("Report this photo").performClick()
        compose.onNodeWithText("The team checks this photo with your report.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("The team checks their profile with your report.").assertDoesNotExist()
        compose.onNodeWithText("Fake profile").performScrollTo().performClick()
        compose.onNodeWithText("Send report").performScrollTo().performClick()
        assertEquals(listOf("reportPhoto:bnegar2kq7xm4:9001:fake:true"), actions.calls)
    }

    @Test
    fun theItemLikeSheetShowsWhatIsLikedAndARefusedNote() {
        val target = LikeTarget(ScreenTestData.negar, LikedItem(ItemKind.Photo, "9002"), photoIndex = 1)
        show(
            ready(ScreenTestData.negar).copy(
                sheet = DeckSheet.LikeItem(target),
                itemLike = ItemLikeState(error = ItemLikeError.Refused),
            ),
        )
        compose.onNodeWithText("Like \u2068Negar\u2069’s photo").assertIsDisplayed()
        compose.onNodeWithText("Note (optional)").assertIsDisplayed()
        compose.onNodeWithText("This note can’t be sent. Keep it kind.").assertIsDisplayed()
        compose.onNodeWithText("Send like").performClick()
        assertEquals(listOf("send:"), actions.calls)
    }

    @Test
    fun theItemLikeSheetSendsTheSameAsASuperLikeWhenSomeAreLeft() {
        val target = LikeTarget(ScreenTestData.negar, LikedItem(ItemKind.Photo, "9002"), photoIndex = 1)
        val entitlements = Entitlements(quotas = Quotas(superlikes = Quota(limit = 1, used = 0)), wallet = Wallet(superlike = 2))
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.LikeItem(target), entitlements = entitlements))
        compose.onNode(hasSetTextAction()).performTextInput("Nice light")
        compose.onNodeWithText("Send a super like, you have 3").performScrollTo().performClick()
        assertEquals(listOf("super:9002:Nice light"), actions.calls)
    }

    @Test
    fun withNoSuperLikesLeftTheSheetOffersOnlyTheLike() {
        val target = LikeTarget(ScreenTestData.negar, LikedItem(ItemKind.Photo, "9002"), photoIndex = 1)
        val entitlements = Entitlements(quotas = Quotas(superlikes = Quota(limit = 1, used = 1)))
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.LikeItem(target), entitlements = entitlements))
        compose.onNodeWithText("Send a super like", substring = true).assertDoesNotExist()
    }

    @Test
    fun outOfLikesSaysWhenTheyComeBack() {
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.OutOfQuota(SwipeAction.Like, Instant.parse("2026-11-07T00:00:00Z"))))
        compose.onNodeWithText("You’re out of likes for now").assertIsDisplayed()
        compose.onNodeWithText("More at", substring = true).assertIsDisplayed()
        // No plan names: the config names plans not on sale too.
        compose.onNodeWithText("Included with a paid plan.").assertIsDisplayed()
    }

    @Test
    fun withThePlanNotKnownYetTheSheetOffersNoSuperLike() {
        val target = LikeTarget(ScreenTestData.negar, LikedItem(ItemKind.Photo, "9002"), photoIndex = 1)
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.LikeItem(target), entitlements = null))
        compose.onNodeWithText("Send like").assertIsDisplayed()
        compose.onNodeWithText("Send a super like", substring = true).assertDoesNotExist()
        // An unlimited plan offers it without a count.
        val unlimited = Entitlements(quotas = Quotas(superlikes = Quota(limit = -1)))
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.LikeItem(target), entitlements = unlimited))
        compose.onNodeWithText("Send a super like").performScrollTo().assertIsDisplayed()
    }

    /** Three first words made of their profile; the one that is tapped is written, and only the send sends it. */
    @Test
    fun theMatchMomentOffersFirstWordsMadeOfTheirProfile() {
        show(ready(ScreenTestData.elif).copy(match = MatchUi(ScreenTestData.negar, "777", myPhoto = null)))
        val words = compose.onAllNodes(SemanticsMatcher("is a first word") { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Put it in my message" })
        words.assertCountEquals(3)
        val said = words.fetchSemanticsNodes().map { it.config[SemanticsProperties.Text].single().text }
        assertTrue("$said", said.any { "breakfast" in it || "trip north" in it })
        words[0].performClick()
        assertEquals(emptyList<Any>(), sent)
        compose.onNodeWithContentDescription("Send").performClick()
        assertEquals(listOf("777" to said[0]), sent)
        assertEquals(listOf("dismissMatch", "chat:777"), actions.calls)
    }

    @Test
    fun aFailedBlockIsToldOverTheOpenProfile() {
        show(ready(ScreenTestData.negar).copy(details = ScreenTestData.negar, message = DeckMessage(DeckNotice.SafetyFailed, 7)))
        compose.onNode(hasText("Something went wrong. Try again.") and hasAnyAncestor(isDialog())).assertIsDisplayed()
        compose.waitUntil(10_000) { "messageShown" in actions.calls }
    }

    @Test
    fun theOpenProfileSaysWhoItIsOnItsFirstScreen() {
        show(ready(ScreenTestData.negar).copy(details = ScreenTestData.negar))
        compose.onNode(hasContentDescription("\u2068Negar\u2069, 27. Verified. Online. Likes you. \u2068Architect\u2069. \u2068Tehran\u2069, 4 km") and hasAnyAncestor(isDialog()) and isHeading())
            .assertExists()
        // The pager says what it is once, and where it stands once.
        compose.onNode(hasContentDescription("\u2068Negar\u2069’s photos") and hasStateDescription("Photo 1 of 4")).assertExists()
    }

    @Test
    @Config(fontScale = 1.5f)
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun withLargeTextTheCardsLineIsWholeAboveTheActions() = lineIsWhole("\u2068Tehran\u2069, 4 km")

    @Test
    @Config(qualifiers = "+fa", fontScale = 1.3f)
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun withLargePersianTextTheCardsLineIsWholeToo() = lineIsWhole("\u2068Tehran\u2069، ۴ کیلومتر")

    /** The line under the name is laid out whole, above the action row. */
    private fun lineIsWhole(text: String) {
        show(ready(ScreenTestData.negar, ScreenTestData.elif))
        val line = compose.onNodeWithText(text, useUnmergedTree = true)
        line.assertIsDisplayed()
        val meta = line.getBoundsInRoot()
        val like = compose.onAllNodesWithContentDescription(if (text.contains('،')) "لایک" else "Like")[0].getBoundsInRoot()
        assertTrue("the line ends above the action row (${meta.bottom} vs ${like.top})", meta.bottom <= like.top)
        assertTrue("the line is a full line tall (${meta.bottom - meta.top})", meta.bottom - meta.top >= 24.dp)
    }

    @Test
    fun theFiltersOfferHeightAsARangeAfterTheChoices() {
        shownCatalog = ScreenTestData.catalog.copy(
            fields = ScreenTestData.catalog.fields.map { if (it.key == "height" || it.key == "smoking") it.copy(filterable = true) else it },
        )
        val prefs = DiscoveryPreferences(filters = mapOf("height" to listOf(160, 180)))
        val entitled = Entitlements(features = Features(advancedFilters = true))
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.Filters, preferences = prefs, entitlements = entitled))
        compose.onNode(hasText("Height") and hasText("160–180 cm")).performScrollTo().assertIsDisplayed()
        val smoking = compose.onNodeWithText("Smoking").getBoundsInRoot()
        val height = compose.onNodeWithText("Height").getBoundsInRoot()
        assertTrue("choices first, then the range", smoking.top < height.top)
        // Reset clears it, and «Show me» sends the cleared filters.
        compose.onNodeWithText("Reset").performClick()
        compose.onNode(hasText("Height") and hasText("Any")).assertExists()
        compose.onNodeWithText("Show me").assertIsDisplayed().performClick()
        assertEquals(emptyMap<String, List<Int>>(), actions.applied.single().filters)
    }

    @Test
    fun aRangeFieldWithoutBoundsIsNoFilter() {
        val catalog = Catalog(
            fields = listOf(
                FieldDef(1, "height", "Height", "number", min = 120, max = 230, unit = "cm", filterable = true),
                FieldDef(2, "weight", "Weight", "number", filterable = true),
                FieldDef(3, "smoking", "Smoking", "single", options = listOf(FieldOption(21, "No")), filterable = true),
                FieldDef(4, "pets", "Pets", "single", options = listOf(FieldOption(41, "Cat"))),
            ),
        )
        assertEquals(listOf("smoking", "height"), advancedFilterFields(catalog).map { it.key })
    }

    @Test
    @Config(qualifiers = "+tr")
    fun turkishNamesTheCountryInTheGenitive() {
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.Filters, preferences = DiscoveryPreferences(), country = "IR"))
        compose.onNodeWithText("İran’ın her yeri").assertIsDisplayed()
        assertEquals(
            listOf("İran’ın", "Türkiye’nin", "Almanya’nın", "Irak’ın", "Mısır’ın", "Ürdün’ün", "Kosova’nın", "Rusya’nın", "Peru’nun"),
            listOf("İran", "Türkiye", "Almanya", "Irak", "Mısır", "Ürdün", "Kosova", "Rusya", "Peru").map(::turkishGenitive),
        )
    }

    @Test
    fun theFiltersSheetShowsTheCurrentValues() {
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.Filters, preferences = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 50)))
        compose.onNodeWithText("Up to 50 km").assertIsDisplayed()
        // Each end of the ages rides over its own thumb.
        compose.onNodeWithText("23").assertIsDisplayed()
        compose.onNodeWithText("34").assertIsDisplayed()
        compose.onNodeWithText("Anywhere in the country").assertIsDisplayed()
        compose.onNodeWithText("Show me").assertIsDisplayed().performClick()
        assertEquals(listOf("apply"), actions.calls)
        assertEquals(PreferencesPatch(), actions.applied.single())
    }

    @Test
    fun activeRecentlyIsOneChoiceAndShowMeSendsOnlyThat() {
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.Filters, preferences = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 50)))
        // Everyone is chosen until another choice is made.
        compose.onNode(hasText("Anyone") and isSelected()).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Last 3 days").performScrollTo().performClick()
        compose.onNode(hasText("Last 3 days") and isSelected()).assertExists()
        compose.onNode(hasText("Anyone") and isSelected()).assertDoesNotExist()
        compose.onNodeWithText("Show me").assertIsDisplayed().performClick()
        assertEquals(PreferencesPatch(activeWithinDays = 3), actions.applied.single())
    }

    @Test
    fun withActiveRecentlySetTheEndOfTheDeckShowsEveryoneFirst() {
        val prefs = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 50, activeWithinDays = 1)
        assertEquals(OutOfCardsFix.Active, outOfCardsFix(DeckUiState(deck = DeckState(status = DeckStatus.Exhausted), preferences = prefs)))
        assertEquals(
            OutOfCardsFix.Distance,
            outOfCardsFix(DeckUiState(deck = DeckState(status = DeckStatus.Exhausted, suggestions = listOf(DeckSuggestion.WidenActive, DeckSuggestion.WidenDistance)), preferences = prefs.copy(activeWithinDays = 0))),
        )
        show(DeckUiState(deck = DeckState(status = DeckStatus.Exhausted, suggestions = listOf(DeckSuggestion.WidenActive, DeckSuggestion.WidenDistance)), preferences = prefs))
        compose.onNodeWithText("Show everyone").performClick()
        compose.onNodeWithText("Search up to 100 km").assertDoesNotExist()
        assertEquals(listOf("widenActive"), actions.calls)
    }

    @Test
    fun theFiltersSlidersAreNamedForTalkBack() {
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.Filters, preferences = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 50)))
        // The distance slider says what it is and its value, not a bare percentage.
        compose.onNode(
            hasContentDescription("Distance") and hasStateDescription("Up to 50 km") and
                SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress),
            useUnmergedTree = false,
        ).assertExists()
        // Each end of the age range is named by its end.
        compose.onNode(hasContentDescription("Age, from 23", substring = true) and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress)).assertExists()
        compose.onNode(hasContentDescription("Age, up to 34", substring = true) and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress)).assertExists()
    }

    @Test
    fun resetPutsTheDefaultsBackAndShowMeSendsThem() {
        shownVerification = true
        val prefs = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 25, verifiedOnly = true)
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.Filters, preferences = prefs, country = "DE"))
        compose.onNodeWithText("Anywhere in Germany").assertIsDisplayed()
        compose.onNodeWithText("Reset").performClick()
        compose.onNodeWithText("Up to 50 km").assertIsDisplayed()
        compose.onNodeWithText("Show me").assertIsDisplayed().performClick()
        val defaults = DiscoveryPreferences()
        assertEquals(
            PreferencesPatch(maxDistanceKm = defaults.maxDistanceKm, ageMin = defaults.ageMin, ageMax = defaults.ageMax, verifiedOnly = false),
            actions.applied.single(),
        )
    }

    @Test
    fun verifiedOnlyIsHiddenWhileVerificationIsOffAndAHiddenSwitchSendsNothing() {
        val prefs = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 25, verifiedOnly = true)
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.Filters, preferences = prefs))
        compose.onNodeWithText("Up to 25 km").assertIsDisplayed()
        compose.onNodeWithText("Verified only").assertDoesNotExist()
        // Reset puts the stored true back to the default under the hood; still nothing about it is sent.
        compose.onNodeWithText("Reset").performClick()
        compose.onNodeWithText("Show me").assertIsDisplayed().performClick()
        val defaults = DiscoveryPreferences()
        assertEquals(
            PreferencesPatch(maxDistanceKm = defaults.maxDistanceKm, ageMin = defaults.ageMin, ageMax = defaults.ageMax),
            actions.applied.single(),
        )
    }

    @Test
    fun verifiedOnlyIsOfferedWhileVerificationIsOn() {
        shownVerification = true
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.Filters, preferences = DiscoveryPreferences(ageMin = 23, ageMax = 34, maxDistanceKm = 50)))
        compose.onNodeWithText("Verified only").performScrollTo().performClick()
        compose.onNodeWithText("Show me").assertIsDisplayed().performClick()
        assertEquals(PreferencesPatch(verifiedOnly = true), actions.applied.single())
    }

    @Test
    fun theStartCountsAsDrawnOnceTheDeckHasAFirstCardOrThePaneInItsPlace() {
        assertFalse(deckHasContent(DeckUiState()))
        assertFalse(deckHasContent(DeckUiState(deck = DeckState(status = DeckStatus.Loading))))
        // The next page on its way with nothing queued is still the placeholder.
        assertFalse(deckHasContent(DeckUiState(deck = DeckState(status = DeckStatus.Ready))))
        assertTrue(deckHasContent(ready(ScreenTestData.negar)))
        assertTrue(deckHasContent(DeckUiState(deck = DeckState(cards = listOf(ScreenTestData.negar), status = DeckStatus.Loading))))
        for (status in listOf(DeckStatus.Exhausted, DeckStatus.Offline, DeckStatus.Failed, DeckStatus.Blocked(DeckBlock.Snoozed))) {
            assertTrue(status.toString(), deckHasContent(DeckUiState(deck = DeckState(status = status))))
        }
    }

    @Test
    fun lookingForIsOpenToEveryPlanAndShowMeSendsIt() {
        show(ready(ScreenTestData.negar).copy(sheet = DeckSheet.Filters, preferences = DiscoveryPreferences()))
        compose.onNodeWithText("Looking for").performScrollTo().performClick()
        // The config's intentions only (the test catalogue has one).
        compose.onNodeWithText("Marriage").assertDoesNotExist()
        compose.onNodeWithText("Something serious").performClick()
        // Closing the picker leaves the filters sheet with it chosen.
        compose.onAllNodes(hasContentDescription("Close") and SemanticsMatcher.keyIsDefined(SemanticsActions.Dismiss)).onLast()
            .performSemanticsAction(SemanticsActions.Dismiss)
        compose.waitForIdle()
        compose.onNode(hasText("Looking for") and hasText("Something serious")).assertExists()
        compose.onNodeWithText("Show me").assertIsDisplayed().performClick()
        assertEquals(listOf("apply"), actions.calls)
        assertEquals(PreferencesPatch(intents = listOf(Intention.Serious)), actions.applied.single())
    }

    @Test
    @Config(qualifiers = "+fa")
    fun persianUsesItsOwnWordsAndDigits() {
        show(ready(ScreenTestData.negar))
        compose.onNodeWithText("\u2068Negar\u2069، ", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("۲۷", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("\u2068Tehran\u2069، ۴ کیلومتر", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("لایک").assertExists()
    }

    @Test
    @Config(qualifiers = "+tr")
    fun turkishToo() {
        show(DeckUiState(deck = DeckState(status = DeckStatus.Offline)))
        compose.onNodeWithText("İnternet yok.").assertIsDisplayed()
    }

    private companion object {
        /** What TalkBack says of Negar first, then the parts of the rest. */
        const val NEGAR = "\u2068Negar\u2069, 27. Verified. Online. Likes you"
        const val NEARBY = "\u2068Tehran\u2069, 4 km"
        const val SHORT = "Something serious, 168 cm"
    }
}
