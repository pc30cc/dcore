package app.core.feature.paywall

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.billing.PurchaseFailure
import app.core.billing.PurchaseStep
import app.core.feature.boost.BoostAsk
import app.core.feature.boost.BoostContent
import app.core.feature.boost.BoostNews
import app.core.feature.boost.BoostUiState
import app.core.model.BoostKind
import app.core.model.Entitlements
import app.core.model.PurchaseKind
import app.core.model.Wallet
import app.core.model.WalletItem
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Every offer on small and large phones, in the three languages and with
 * the text up to half as large again: no word and no price is cut or
 * broken over two lines, the title and the button that buys are on screen
 * without scrolling, whatever is tapped is 48 dp at least, and what the
 * store sells takes the place of its shapes without moving anything; where
 * it sells nothing the page leaves its room to the head.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class OfferFitTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test @Config(qualifiers = "fa-w411dp-h891dp-xhdpi") fun persian() = fits("fa-411", Templates.White)

    @Test @Config(qualifiers = "fa-w360dp-h760dp-xhdpi") fun persianOnASmallPhone() = fits("fa-360", Templates.Neon)

    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun persianOnTheSmallestPhone() = fits("fa-320", Templates.White)

    @Test @Config(qualifiers = "fa-w411dp-h891dp-xhdpi", fontScale = 1.5f) fun persianInLargeText() = fits("fa-411-large", Templates.Neon)

    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun persianInLargeTextOnTheSmallestPhone() = fits("fa-320-large", Templates.White)

    @Test @Config(qualifiers = "en-w360dp-h640dp-xhdpi", fontScale = 1.3f) fun englishInLargeTextOnAShortPhone() = fits("en-360-large", Templates.Neon)

    @Test @Config(qualifiers = "en-w360dp-h760dp-xhdpi", fontScale = 1.5f) fun englishInTheLargestText() = fits("en-360-largest", Templates.White)

    @Test @Config(qualifiers = "tr-w360dp-h760dp-xhdpi") fun turkishOnASmallPhone() = fits("tr-360", Templates.Neon)

    @Test @Config(qualifiers = "tr-w360dp-h760dp-xhdpi", fontScale = 1.3f) fun turkishInLargeText() = fits("tr-360-large", Templates.White)

    @Test @Config(qualifiers = "tr-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun turkishInTheLargestTextOnTheSmallestPhone() = fits("tr-320-largest", Templates.Neon)

    @Test @Config(qualifiers = "fa-w411dp-h891dp-xhdpi") fun nothingMovesWhenTheStoreAnswers() = stands("fa-411", Templates.White)

    @Test @Config(qualifiers = "en-w360dp-h760dp-xhdpi") fun nothingMovesOnASmallPhoneWhenTheStoreAnswers() = stands("en-360", Templates.Neon)

    @Test @Config(qualifiers = "fa-w411dp-h891dp-xhdpi") fun thePageGoesDownWhereTheStoreIsMissing() = goesDown("fa-411", Templates.White)

    @Test @Config(qualifiers = "fa-w360dp-h760dp-xhdpi") fun thePageGoesDownOnASmallPhone() = goesDown("fa-360", Templates.Neon)

    private class Scene(val name: String, val buys: Boolean = false, val content: @Composable () -> Unit)

    private val c = OfferSamples.catalogue
    private val premium = c.defaultOption("premium")!!.key
    private val free = Entitlements(wallet = Wallet(superlike = 4, boost = 2, spotlight = 1))

    private fun plans(plan: String, entry: PaywallEntry = PaywallEntry.GENERAL, likes: Int? = null, change: StoreUiState.() -> StoreUiState = { this }): @Composable () -> Unit = {
        val catalogue = if (plan in listOf("summer", "vip")) OfferSamples.many else c
        Paywall(StoreUiState(load = StoreLoad.Ready(catalogue), plan = plan, selected = catalogue.defaultOption(plan)?.key, entitlements = free).change(), entry, likes)
    }

    @Composable
    private fun Paywall(state: StoreUiState, entry: PaywallEntry = PaywallEntry.GENERAL, likes: Int? = null) =
        PaywallScreen(state, entry, OfferSamples.store, emptyMap(), PaywallLinks("https://example.com/terms", "https://example.com/privacy"), NoStore(), likes = likes)

    private fun sheet(content: @Composable () -> Unit): @Composable () -> Unit = {
        Box(Modifier.fillMaxSize().background(AppTheme.template.colors.text3), contentAlignment = Alignment.BottomCenter) {
            Box(Modifier.background(AppTheme.template.colors.surfaceSheet).padding(top = 22.dp)) { content() }
        }
    }

    private fun packs(item: WalletItem, step: PurchaseStep = PurchaseStep.Idle) = sheet {
        PacksContent(StoreUiState(load = StoreLoad.Ready(c), item = item, selectedPack = c.packsFor(item).startPack()?.key, step = step, entitlements = free), NoStore())
    }

    private val scenes = listOf(
        Scene("01-likes", buys = true, content = plans("premium", PaywallEntry.SEE_LIKES, likes = 12)),
        Scene("02-two-periods", buys = true, content = plans("plus", PaywallEntry.REWIND)),
        Scene("03-four-periods", buys = true, content = plans("platinum", PaywallEntry.MESSAGES)),
        Scene("04-rail", buys = true, content = plans("summer", PaywallEntry.OUT_OF_LIKES)),
        Scene("05-chat-photos", buys = true, content = plans("premium", PaywallEntry.CHAT_PHOTOS)),
        Scene("06-current", content = plans("premium", PaywallEntry.INCOGNITO) { copy(current = premium, heldElsewhere = true, entitlements = Entitlements(plan = "premium")) }),
        Scene("07-failed", buys = true, content = plans("premium", PaywallEntry.TRAVEL) { copy(step = PurchaseStep.Failed(premium, PurchaseFailure.STORE_MISSING)) }),
        Scene("08-loading") { Paywall(StoreUiState(load = StoreLoad.Loading), PaywallEntry.SEE_LIKES, likes = 12) },
        Scene("09-store-missing") { Paywall(StoreUiState(load = StoreLoad.Unavailable(PurchaseFailure.STORE_MISSING)), PaywallEntry.BOOSTS) },
        Scene("10-offline") { Paywall(StoreUiState(load = StoreLoad.Offline), PaywallEntry.SEE_LIKES, likes = 12) },
        Scene("11-done") {
            val step = PurchaseStep.Done(premium, PurchaseKind.Subscription)
            Paywall(StoreUiState(load = StoreLoad.Ready(c), plan = "premium", step = step, entitlements = Entitlements(plan = "premium")), PaywallEntry.SEE_LIKES)
        },
        Scene("12-super-likes", buys = true, content = packs(WalletItem.Superlike)),
        Scene("13-boosts", buys = true, content = packs(WalletItem.Boost)),
        Scene("14-messages", buys = true, content = packs(WalletItem.Dm)),
        Scene("15-packs-loading", content = sheet { PacksContent(StoreUiState(load = StoreLoad.Loading, item = WalletItem.Superlike), NoStore()) }),
        Scene("16-packs-added", content = packs(WalletItem.Superlike, PurchaseStep.Done("cons.superlike.15", PurchaseKind.Consumable))),
        Scene("17-boost-choice", content = sheet { BoostContent(BoostUiState(ask = BoostAsk.Choice), free, {}, {}) }),
        Scene("18-boost-running", content = sheet { BoostContent(BoostUiState(news = BoostNews.Started(Instant.now().plusSeconds(1_290), BoostKind.Boost)), free, {}, {}) }),
    )

    private var scene by mutableStateOf(scenes.first())

    private fun fits(name: String, template: AppTemplate) {
        compose.setContent { AppTheme(template = template) { key(scene.name) { scene.content() } } }
        val problems = mutableListOf<String>()
        for (next in scenes) {
            scene = next
            compose.waitForIdle()
            OfferShots.take(compose, "fit-$name-${next.name}")
            check(next, problems)
        }
        assertTrue(problems.joinToString("\n"), problems.isEmpty())
    }

    /** What was read dissolves into the place of its shapes: from the first moment to the last the title over it stands where it stood. */
    private fun stands(name: String, template: AppTemplate) {
        var onSheet by mutableStateOf(false)
        var load by mutableStateOf<StoreLoad>(StoreLoad.Loading)
        compose.setContent {
            val state = StoreUiState(load = load, plan = "premium", selected = premium.takeIf { load is StoreLoad.Ready }, item = WalletItem.Superlike, selectedPack = null, entitlements = free)
            AppTheme(template = template) {
                if (onSheet) sheet { PacksContent(state, NoStore()) }.invoke() else Paywall(state, PaywallEntry.SEE_LIKES, likes = 12)
            }
        }
        for (what in listOf("plans", "packs")) {
            onSheet = what == "packs"
            load = StoreLoad.Loading
            compose.waitForIdle()
            val before = title()
            watch("answer-$name-$what", { load = StoreLoad.Ready(c) }) { moment -> assertEquals("$what, $moment", before, title(), 1f) }
        }
    }

    /** With nothing to sell the page goes down and the title comes into the middle of what it leaves; when the store is asked again both are back where they were. The packs' sheet beside it, for the eye. */
    private fun goesDown(name: String, template: AppTemplate) {
        var onSheet by mutableStateOf(false)
        var state by mutableStateOf(StoreUiState(load = StoreLoad.Loading, item = WalletItem.Superlike, entitlements = free))
        compose.setContent {
            AppTheme(template = template) {
                if (onSheet) sheet { PacksContent(state, NoStore()) }.invoke() else Paywall(state, PaywallEntry.SEE_LIKES, likes = 12)
            }
        }
        compose.waitForIdle()
        val page = title()
        watch("down-$name-plans", { state = state.copy(load = StoreLoad.Unavailable(PurchaseFailure.STORE_MISSING)) })
        assertTrue("the title is lower: ${title()}, it was at $page", title() > page)
        watch("back-$name-plans", { state = state.copy(load = StoreLoad.Loading) })
        assertEquals(page, title(), 1f)

        onSheet = true
        compose.waitForIdle()
        watch("down-$name-packs", { state = state.copy(load = StoreLoad.Offline) })
        state = state.copy(load = StoreLoad.Ready(c), selectedPack = "cons.superlike.15")
        compose.waitForIdle()
        watch("paid-$name-packs", { state = state.copy(step = PurchaseStep.Done("cons.superlike.15", PurchaseKind.Consumable), entitlements = Entitlements(wallet = Wallet(superlike = 19))) })
    }

    /** A [change] while it happens, a picture every moment, and what it came to; [check] is asked at each of them. */
    private fun watch(name: String, change: () -> Unit, check: (String) -> Unit = {}) {
        compose.mainClock.autoAdvance = false
        change()
        for (moment in 1..4) {
            compose.mainClock.advanceTimeBy(80)
            OfferShots.take(compose, "$name-$moment")
            check("moment $moment")
        }
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        OfferShots.take(compose, "$name-end")
        check("the end")
    }

    private fun title(): Float = compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading)).fetchSemanticsNode().positionInRoot.y

    private fun check(scene: Scene, problems: MutableList<String>) {
        val density = compose.activity.resources.displayMetrics.density
        val window = compose.onAllNodes(isRoot()).fetchSemanticsNodes().first().boundsInRoot
        for (node in compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.GetTextLayoutResult), useUnmergedTree = true).fetchSemanticsNodes()) {
            val results = mutableListOf<TextLayoutResult>()
            node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(results)
            val text = results.firstOrNull() ?: continue
            if (text.isCut(node.size)) problems += "${scene.name}: \"${text.layoutInput.text}\" is cut"
            text.brokenWord()?.let { problems += "${scene.name}: \"${text.layoutInput.text}\" is broken at \"$it\"" }
        }
        val headings = compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading)).fetchSemanticsNodes()
        if (headings.size != 1) problems += "${scene.name}: ${headings.size} headings"
        headings.firstOrNull()?.let { if (it.boundsInRoot.height * 1.02f < it.size.height || it.boundsInRoot.top < window.top) problems += "${scene.name}: its title is not wholly on screen" }
        for (node in compose.onAllNodes(hasClickAction()).fetchSemanticsNodes()) {
            val said = node.config.getOrNull(SemanticsProperties.ContentDescription)?.joinToString() ?: node.config.getOrNull(SemanticsProperties.Text)?.joinToString().orEmpty()
            if (said.isBlank()) problems += "${scene.name}: something to tap at ${node.boundsInRoot} says nothing"
            if (node.size.width < MIN_TOUCH * density - 1f || node.size.height < MIN_TOUCH * density - 1f) problems += "${scene.name}: \"$said\" is ${node.size.width / density} × ${node.size.height / density} dp"
        }
        if (scene.buys) {
            val buy = compose.onAllNodes(hasClickAction() and SemanticsMatcher("the button that buys") { node ->
                node.config.getOrNull(SemanticsProperties.Role) == Role.Button && node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { text -> text.text.any(Char::isDigit) }
            }).fetchSemanticsNodes().singleOrNull()
            when {
                buy == null -> problems += "${scene.name}: no button that buys"
                buy.boundsInRoot.height * 1.02f < buy.size.height -> problems += "${scene.name}: the button that buys is not wholly on screen"
            }
        }
    }

    /** Whether a line is wider than the room the text got, or lines are missing: read from the lines, as a text that hugs its words says it overflows even when it does not. */
    private fun TextLayoutResult.isCut(room: IntSize): Boolean =
        multiParagraph.didExceedMaxLines ||
            multiParagraph.height > room.height + 1 ||
            (0 until lineCount).any { isLineEllipsized(it) || getLineRight(it) - getLineLeft(it) > room.width + 1 }

    /** The word or number that starts on one line and ends on the next, if there is one. */
    private fun TextLayoutResult.brokenWord(): String? {
        val words = layoutInput.text.text
        return (0 until lineCount - 1).map { getLineEnd(it) }
            .firstOrNull { !words[it - 1].isWhitespace() && !words[it].isWhitespace() }
            ?.let { end -> words.substring(0, end).takeLastWhile { !it.isWhitespace() } + "|" + words.substring(end).takeWhile { !it.isWhitespace() } }
    }

    private companion object {
        const val MIN_TOUCH = 48f
    }
}
