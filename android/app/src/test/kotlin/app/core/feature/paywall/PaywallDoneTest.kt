package app.core.feature.paywall

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.BuildConfig
import app.core.billing.Catalogue
import app.core.billing.CatalogueJoin
import app.core.billing.PurchaseStep
import app.core.billing.wireName
import app.core.model.BillingPeriod
import app.core.model.Entitlements
import app.core.model.PlanFlags
import app.core.model.PlanQuotas
import app.core.model.PurchaseKind
import app.core.model.StorePlan
import app.core.model.StoreProducts
import app.core.model.SubscriptionProduct
import app.core.store.ProductType
import app.core.store.Store
import app.core.store.StoreProduct
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The page after paying: what is open now, and one button that leads to what the person came for. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class PaywallDoneTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val calls = mutableListOf<String>()
    private val actions = NoStore { calls += it }

    /** Plus unlocks no likes; Premium does. */
    private val catalogue: Catalogue = run {
        val store = Store.fromId(BuildConfig.STORE)
        val plans = listOf(
            StorePlan("plus", 1, 1, "Plus", features = PlanFlags(rewind = true), quotas = PlanQuotas(dailyLikes = -1)),
            StorePlan("premium", 2, 2, "Premium", features = PlanFlags(seeLikes = true, rewind = true, incognito = true, readReceipts = true), quotas = PlanQuotas(dailyLikes = -1, weeklySuperlikes = 5, monthlyBoosts = 1)),
        )
        val subs = plans.map { SubscriptionProduct("sub.${it.key}", if (store == Store.PLAY) "p1m" else null, it.key, BillingPeriod.Month, null, 0) }
        val products = plans.map { StoreProduct("sub.${it.key}", ProductType.SUBSCRIPTION, it.key, "", "۱۵۰٬۰۰۰ تومان", basePlanId = if (store == Store.PLAY) "p1m" else null, billingPeriod = if (store == Store.PLAY) "P1M" else null) }
        CatalogueJoin.join(store, StoreProducts(store.wireName(), "ref", plans, subs, emptyList()), products, emptyList())
    }

    private var entry by mutableStateOf(PaywallEntry.GENERAL)
    private var plan by mutableStateOf("premium")
    private var started = false

    private fun show(entry: PaywallEntry, plan: String = "premium", template: AppTemplate = Templates.White) {
        calls.clear()
        this.entry = entry
        this.plan = plan
        if (!started) {
            started = true
            compose.setContent {
                AppTheme(template = template) {
                    key(this.entry, this.plan) {
                        val step = PurchaseStep.Done(catalogue.defaultOption(this.plan)!!.key, PurchaseKind.Subscription)
                        PaywallDone(StoreUiState(load = StoreLoad.Ready(catalogue), plan = this.plan, step = step, entitlements = Entitlements(plan = this.plan)), step, this.entry, emptyMap(), actions, { calls += "go:$it" })
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun gone(text: String) = compose.onAllNodesWithText(text).fetchSemanticsNodes().isEmpty()

    @Test
    fun whatIsOpenIsSaidAndTheButtonUsesWhatThePersonCameFor() {
        show(PaywallEntry.SEE_LIKES)
        compose.onNode(hasText("Premium is active") and SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading)).assertIsDisplayed()
        // The button says it, so it is not ticked too; three other things are.
        assertEquals(1, compose.onAllNodesWithText("See who likes you").fetchSemanticsNodes().size)
        listOf("Everything in Plus", "5 super likes a week", "1 boost a month").forEach { compose.onNodeWithText(it).assertIsDisplayed() }
        compose.onNode(hasText("See who likes you") and hasClickAction()).performClick()
        assertEquals(listOf("stepShown", "close", "go:Likes"), calls)
    }

    @Test
    fun laterOnlyClosesAndStandsOnlyWhereTheButtonLeadsAway() {
        show(PaywallEntry.OUT_OF_LIKES)
        compose.onNode(hasText("Back to Discover") and hasClickAction()).assertIsDisplayed()
        compose.onNodeWithText("Later").performClick()
        assertEquals(listOf("stepShown", "close"), calls)
        // Back to the chat under it: one way out is enough.
        show(PaywallEntry.CHAT_PHOTOS)
        assertTrue(gone("Later"))
        compose.onNode(hasText("Back to the chat") and hasClickAction()).performClick()
        assertEquals(listOf("stepShown", "close"), calls)
    }

    @Test
    fun aPlanWithoutWhatWasAskedForLeadsToWhatItDoesGive() {
        // The likes were asked for, but the plan bought does not open them.
        show(PaywallEntry.SEE_LIKES, plan = "plus")
        compose.onNodeWithText("Plus is active").assertIsDisplayed()
        assertTrue(gone("See who likes you"))
        compose.onNode(hasText("Back to Discover") and hasClickAction()).performClick()
        assertEquals(listOf("stepShown", "close", "go:Discover"), calls)
    }

    @Test
    fun everyReasonToComeHasAButtonAndNoneIsLeftWithoutWords() {
        for (reason in PaywallEntry.entries) {
            show(reason)
            assertTrue("$reason", compose.onAllNodes(hasClickAction()).fetchSemanticsNodes().isNotEmpty())
            compose.onAllNodes(hasClickAction()).fetchSemanticsNodes().forEach { assertTrue("$reason", !it.config[SemanticsProperties.Text].joinToString("").isBlank()) }
        }
    }

    @Test @Config(qualifiers = "+fa") fun itComesTogetherStepByStepInWhite() = steps(Templates.White)

    @Test @Config(qualifiers = "+fa") fun itComesTogetherStepByStepInNeon() = steps(Templates.Neon)

    /** The page as it comes together, for looking at; at its end everything stands. */
    private fun steps(template: AppTemplate) {
        compose.mainClock.autoAdvance = false
        show(PaywallEntry.SEE_LIKES, template = template)
        for (at in listOf(160, 420, 700, 1_300)) {
            compose.mainClock.advanceTimeBy(at - compose.mainClock.currentTime)
            OfferShots.take(compose, "done-${template.id}-$at")
        }
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        compose.onNodeWithText("Premium فعال شد").assertIsDisplayed()
        OfferShots.take(compose, "done-${template.id}-end")
    }
}
