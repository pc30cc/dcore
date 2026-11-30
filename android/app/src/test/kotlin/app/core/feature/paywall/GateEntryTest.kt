package app.core.feature.paywall

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.deck.FiltersSheet
import app.core.feature.deck.filtersPatch
import app.core.feature.deck.QuotaSheet
import app.core.feature.card.LikeTarget
import app.core.feature.likes.LikesActions
import app.core.feature.likes.LikesScreen
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.model.Catalog
import app.core.model.Id
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.DiscoveryPreferences
import app.core.model.FieldDef
import app.core.model.FieldOption
import app.core.model.PreferencesPatch
import app.core.model.SwipeAction
import app.core.model.WalletItem
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Every gate opens the paywall (or the packs) for what it gates, through [LocalPaywall]. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class GateEntryTest {

    @get:Rule val compose = createComposeRule()

    private val opened = mutableListOf<PaywallRequest>()
    private val dismissed = mutableListOf<String>()
    private val launcher = PaywallLauncher { opened += it }

    private fun show(content: @androidx.compose.runtime.Composable () -> Unit) {
        compose.setContent { AppTheme(template = Templates.of(Templates.WHITE)) { CompositionLocalProvider(LocalPaywall provides launcher) { content() } } }
    }

    @Test
    fun aHiddenLikeOpensThePlansThatShowItWithNoSheetBetween() {
        val actions = object : LikesActions {
            override fun refresh() {}
            override fun loadMore() {}
            override fun open(item: LikeItem) {}
            override fun closeDetails() {}
            override fun likeBack() {}
            override fun likeBack(item: LikeItem) {}
            override fun pass() {}
            override fun openItemLike(target: LikeTarget) {}
            override fun sendItemLike(target: LikeTarget, comment: String) {}
            override fun dismissItemLike() {}
            override fun dismissUpsell() { dismissed += "upsell" }
            override fun dismissQuota() {}
            override fun dismissMatch() {}
            override fun messageShown(id: Long) {}
            override fun openChat(conversationId: Id?) {}
            override fun browse() {}
        }
        val hidden = LikeItem(blurhash = "LGF5]+Yk^6#M@-5c,1J5@[or[Q6.", kind = LikeKind.Like)
        show { LikesScreen(LikesUiState(status = LikesStatus.Ready, items = listOf(hidden), total = 1, seeLikes = false, upsell = true), Catalog(), 300, actions) }
        compose.waitForIdle()
        // The title says how many like the person: the server's total goes with the request.
        assertEquals(listOf(PaywallRequest.Plans(PaywallEntry.SEE_LIKES, likes = 1)), opened)
        assertEquals(listOf("upsell"), dismissed)
        compose.onNodeWithText("See plans").assertDoesNotExist()
    }

    @Test
    fun outOfLikesOpensThePlans() {
        show { QuotaSheet(SwipeAction.Like, null) { dismissed += "quota" } }
        compose.onNodeWithText("Get more likes").performClick()
        assertEquals(listOf(PaywallRequest.Plans(PaywallEntry.OUT_OF_LIKES)), opened)
    }

    @Test
    fun outOfSuperLikesOffersThePacksAndThePlans() {
        show { QuotaSheet(SwipeAction.Superlike, null) { dismissed += "quota" } }
        compose.onNodeWithText("Buy super likes").performClick()
        assertEquals(listOf(PaywallRequest.Packs(WalletItem.Superlike, PaywallEntry.OUT_OF_SUPERLIKES)), opened)
    }

    @Test
    fun advancedFiltersWithoutThePlanOpenThePaywall() {
        val fields = listOf(FieldDef(id = 7, key = "smoking", label = "Smoking", kind = "single", options = listOf(FieldOption(1, "Never"), FieldOption(2, "Sometimes")), filterable = true))
        show { FiltersSheet(DiscoveryPreferences(), saving = false, onApply = {}, onDismiss = { dismissed += "filters" }, advanced = false, advancedFields = fields) }
        // The paid section says so with its pill; each of its rows opens the paywall.
        compose.onNodeWithText("Subscription").performScrollTo().assertExists()
        compose.onNodeWithText("Smoking").performScrollTo().performClick()
        assertEquals(listOf(PaywallRequest.Plans(PaywallEntry.ADVANCED_FILTERS)), opened)
    }

    @Test
    fun advancedFiltersWithThePlanAreRowsWhoseChoicesGoInTheSamePatch() {
        val fields = listOf(FieldDef(id = 7, key = "smoking", label = "Smoking", kind = "single", options = listOf(FieldOption(1, "Never"), FieldOption(2, "Sometimes")), filterable = true))
        val applied = mutableListOf<PreferencesPatch>()
        show { FiltersSheet(DiscoveryPreferences(), saving = false, onApply = { applied += it }, onDismiss = {}, advanced = true, advancedFields = fields) }
        // A row with its value; its options open over the filters.
        compose.onNode(hasText("Smoking") and hasText("Any")).performScrollTo().assertExists()
        compose.onNodeWithText("Smoking").performScrollTo().performClick()
        compose.onNodeWithText("Never").performClick()
        compose.onNodeWithText("Show me").performScrollTo().performClick()
        assertEquals(mapOf("smoking" to listOf(1)), applied.single().filters)
        assertEquals(emptyList<PaywallRequest>(), opened)
    }

    @Test
    fun aFreeFilterOpensWithoutThePlanAndOnlyThePaidRowsSaySo() {
        val fields = listOf(
            FieldDef(id = 7, key = "smoking", label = "Smoking", kind = "single", options = listOf(FieldOption(1, "Never"), FieldOption(2, "Sometimes")), filterable = true, premium = false),
            FieldDef(id = 5, key = "education", label = "Education", kind = "single", options = listOf(FieldOption(53, "Bachelor’s")), filterable = true),
        )
        val applied = mutableListOf<PreferencesPatch>()
        // A paid filter stored under an earlier plan: without the plan it is not sent back.
        val stored = DiscoveryPreferences(filters = mapOf("education" to listOf(53)))
        show { FiltersSheet(stored, saving = false, onApply = { applied += it }, onDismiss = { dismissed += "filters" }, advanced = false, advancedFields = fields) }
        // Some free, some paid: the paid row carries the pill, the section title does not.
        compose.onNode(hasText("Education") and hasText("Subscription")).performScrollTo().assertExists()
        compose.onNode(hasText("Smoking") and hasText("Subscription")).assertDoesNotExist()
        compose.onAllNodes(hasText("Subscription")).assertCountEquals(1)
        // The free row opens its options, no paywall.
        compose.onNodeWithText("Smoking").performScrollTo().performClick()
        compose.onNodeWithText("Never").performClick()
        assertEquals(emptyList<PaywallRequest>(), opened)
        compose.onAllNodes(hasContentDescription("Close") and SemanticsMatcher.keyIsDefined(SemanticsActions.Dismiss)).onLast()
            .performSemanticsAction(SemanticsActions.Dismiss)
        compose.waitForIdle()
        compose.onNodeWithText("Show me").performScrollTo().performClick()
        assertEquals(mapOf("smoking" to listOf(1)), applied.single().filters)
        // The paid row opens the paywall.
        compose.onNodeWithText("Education").performScrollTo().performClick()
        assertEquals(listOf(PaywallRequest.Plans(PaywallEntry.ADVANCED_FILTERS)), opened)
    }

    @Test
    fun withoutThePlanOnlyAChangedFreeFilterIsSent() {
        val free = FieldDef(7, "smoking", "Smoking", "single", options = listOf(FieldOption(1, "Never")), filterable = true, premium = false)
        val paid = FieldDef(5, "education", "Education", "single", options = listOf(FieldOption(53, "Bachelor’s")), filterable = true)
        val fields = listOf(free, paid)
        val stored = mapOf("education" to listOf(53), "smoking" to listOf(1))
        // Nothing free changed: the filters are left as they are.
        assertNull(filtersPatch(mapOf("smoking" to setOf(1), "education" to setOf(53)), stored, fields, advanced = false))
        // A free one changed: only the free ones go (the server refuses a paid one without the plan).
        assertEquals(emptyMap<String, List<Int>>(), filtersPatch(mapOf("education" to setOf(53)), stored, fields, advanced = false))
        // No free filter at all: nothing to send without the plan.
        assertNull(filtersPatch(mapOf("education" to setOf(53)), emptyMap(), listOf(paid), advanced = false))
        // With the plan, the whole set when it changed.
        assertEquals(mapOf("education" to listOf(53)), filtersPatch(mapOf("education" to setOf(53)), emptyMap(), fields, advanced = true))
        assertNull(filtersPatch(mapOf("education" to setOf(53), "smoking" to setOf(1)), stored, fields, advanced = true))
    }

    @Test
    fun aFilterOrAnOptionTurnedOffSinceIsNeverSentBack() {
        val education = FieldDef(5, "education", "Education", "single", options = listOf(FieldOption(2, "Diploma"), FieldOption(53, "Bachelor’s")), filterable = true)
        val height = FieldDef(9, "height", "Height", "number", min = 120, max = 230, filterable = true)
        val smoking = FieldDef(7, "smoking", "Smoking", "single", options = listOf(FieldOption(1, "Never")), filterable = true, premium = false)
        // Stored: option 5 of education (turned off since), a field no longer a filter, a range.
        val stored = mapOf("education" to listOf(2, 5), "religion" to listOf(3), "height" to listOf(160, 190))
        val fields = listOf(education, height, smoking)
        // With the plan, a height change: the set goes without the stale id and the stale key.
        assertEquals(
            mapOf("education" to listOf(2), "height" to listOf(150, 190)),
            filtersPatch(mapOf("education" to setOf(2, 5), "religion" to setOf(3), "height" to setOf(150, 190)), stored, fields, advanced = true),
        )
        // A key left with no offered option is dropped.
        assertEquals(mapOf("height" to listOf(160, 190)), filtersPatch(mapOf("education" to setOf(5), "height" to setOf(160, 190)), stored, fields, advanced = true))
        // A stored set with stale entries is written back clean though nothing else moved.
        assertEquals(mapOf("education" to listOf(2), "height" to listOf(160, 190)), filtersPatch(stored.mapValues { it.value.toSet() }, stored, fields, advanced = true))
        // Without the plan, a free filter holding a turned-off option goes without it.
        val freeStored = mapOf("smoking" to listOf(1, 4))
        assertEquals(mapOf("smoking" to listOf(1)), filtersPatch(mapOf("smoking" to setOf(1, 4)), freeStored, fields, advanced = false))
        // An empty catalogue (not read yet) drops nothing and sends nothing that did not change.
        assertNull(filtersPatch(stored.mapValues { it.value.toSet() }, stored, emptyList(), advanced = true))
    }

    @Test
    fun theSheetOpensWithoutStaleEntriesAndSendsTheSetClean() {
        val education = FieldDef(5, "education", "Education", "single", options = listOf(FieldOption(2, "Diploma"), FieldOption(53, "Bachelor’s")), filterable = true)
        val height = FieldDef(9, "height", "Height", "number", min = 120, max = 230, filterable = true)
        val preferences = DiscoveryPreferences(filters = mapOf("education" to listOf(2, 5), "religion" to listOf(3)))
        val applied = mutableListOf<PreferencesPatch>()
        show { FiltersSheet(preferences, saving = false, onApply = { applied += it }, onDismiss = {}, advanced = true, advancedFields = listOf(education, height)) }
        compose.onNodeWithText("Show me").performScrollTo().performClick()
        assertEquals(mapOf("education" to listOf(2)), applied.single().filters)
    }
}

