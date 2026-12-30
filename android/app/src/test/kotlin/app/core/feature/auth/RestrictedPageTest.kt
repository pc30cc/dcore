package app.core.feature.auth

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.EntitlementSource
import app.core.model.Entitlements
import app.core.model.ModerationAction
import app.core.model.ModerationHistory
import app.core.model.ModerationKind
import app.core.store.Store
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.Instant

/**
 * The restricted screen (m19): the reason and until when, the appeal while
 * one can be sent, the renewal line only for a plan of this store that keeps
 * renewing (with its store page), the refund line for any plan of this store,
 * signing out or deleting at the bottom; and
 * for a lifted action none of the restriction, only its own lines and a way
 * to read again.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class RestrictedPageTest {

    @get:Rule val compose = createComposeRule()

    private val store = Store.fromId(app.core.BuildConfig.STORE)
    private val storeSource = if (store == Store.PLAY) EntitlementSource.Play else EntitlementSource.Bazaar
    private val calls = mutableListOf<String>()
    private var text by mutableStateOf("")

    private fun show(
        banned: Boolean = false,
        lifted: Boolean = false,
        reason: String? = "Repeated reports of harassment.",
        until: String? = "November 17, 2026, 6:00 PM",
        appeal: AppealState = AppealState.Open,
        renewing: Boolean = false,
        subscribed: Boolean = renewing,
        error: String? = null,
        support: Boolean = true,
    ) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                RestrictedPage(
                    banned = banned,
                    lifted = lifted,
                    reason = reason,
                    until = until,
                    loading = false,
                    appeal = appeal,
                    appealText = text,
                    onAppealText = { text = it },
                    onSend = { calls += "send:$text" },
                    busy = false,
                    error = error,
                    onRetry = { calls += "retry" },
                    renewing = renewing,
                    onManage = { calls += "manage" },
                    onSignOut = { calls += "signOut" },
                    onDelete = { calls += "delete" },
                    onSupport = if (support) ({ calls += "support" }) else null,
                    subscribed = subscribed,
                )
            }
        }
        compose.waitForIdle()
    }

    private fun absent(text: String) = assertTrue("$text is shown", compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isEmpty())

    @Test
    fun aSuspensionShowsItsReasonAndUntilWhenWithoutADateInTheTitle() {
        show()
        compose.onNodeWithText("Your account is suspended").assertIsDisplayed()
        compose.onNodeWithText("No one can see your profile until then.").assertIsDisplayed()
        compose.onNodeWithText("Reason").assertIsDisplayed()
        compose.onNodeWithText("Repeated reports of harassment.").assertIsDisplayed()
        compose.onNodeWithText("Until").assertIsDisplayed()
        compose.onNodeWithText("November 17, 2026, 6:00 PM").assertIsDisplayed()
    }

    @Test
    fun aBanHasNoEndAndItsOwnTitle() {
        show(banned = true, until = null)
        compose.onNodeWithText("Your account is closed").assertIsDisplayed()
        compose.onNodeWithText("No one can see your profile.").assertIsDisplayed()
        absent("Until")
    }

    @Test
    fun theAppealIsSentWithWhatWasWritten() {
        show()
        // Nothing written yet: the button takes the person to the field and sends nothing.
        compose.onNodeWithText("Send appeal").performClick()
        compose.onNode(hasSetTextAction()).assertIsFocused()
        assertEquals(emptyList<String>(), calls)
        text = "It was a misunderstanding."
        compose.waitForIdle()
        compose.onNodeWithText("Send appeal").performClick()
        assertEquals(listOf("send:It was a misunderstanding."), calls)
        // The count speaks up only near the end of the room there is.
        absent("26 / 2000")
        text = "It was a misunderstanding. ".repeat(70).take(1_800)
        compose.waitForIdle()
        compose.onNodeWithText("1800 / 2000", substring = true).assertIsDisplayed()
    }

    @Test
    fun aLongAppealPastedInIsKeptWhole() {
        show()
        // Written elsewhere and pasted: the server takes up to 2000, so 700 go as they are.
        val pasted = "It was a misunderstanding. ".repeat(26).take(700)
        compose.onNode(hasSetTextAction()).performTextInput(pasted)
        compose.waitForIdle()
        assertEquals(700, text.length)
        compose.onNodeWithText("Send appeal").performClick()
        assertEquals(listOf("send:$pasted"), calls)
    }

    @Test
    fun aReadThatFailedCanBeTriedAgainFromTheScreen() {
        // Nothing read (offline at launch): no reason yet, the error line and a way to ask again.
        show(reason = null, until = null, appeal = AppealState.None, error = "You’re offline.")
        compose.onNodeWithText("You’re offline.").assertIsDisplayed()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry"), calls)
    }

    @Test
    fun nothingReadYetOffersToTryAgain() {
        show(reason = null, until = null, appeal = AppealState.None)
        compose.onNodeWithText("Try again").assertIsDisplayed()
    }

    @Test
    fun aReadReasonNeedsNoTryAgain() {
        show()
        absent("Try again")
    }

    @Test
    fun aSentAppealSaysSoInsteadOfTheField() {
        show(appeal = AppealState.Sent)
        compose.onNodeWithText("Appeal sent. The answer will come here.").assertIsDisplayed()
        absent("Send appeal")
    }

    @Test
    fun anUpheldAppealShowsTheDecision() {
        show(appeal = AppealState.Upheld("We checked the messages again."))
        compose.onNodeWithText("Your appeal was reviewed. The decision stands.").assertIsDisplayed()
        compose.onNodeWithText("We checked the messages again.").assertIsDisplayed()
    }

    @Test
    fun aLiftedActionDrawsNoneOfTheRestrictionAndOffersToReadAgain() {
        // Whatever else is passed, a lift the account has not caught up with reads as one.
        show(lifted = true, appeal = AppealState.Open, renewing = true)
        compose.onNodeWithText("The restriction was lifted").assertIsDisplayed()
        compose.onNodeWithText("There’s nothing to appeal. Your account opens again in a moment.").assertIsDisplayed()
        absent("Your account is suspended")
        absent("until then")
        absent("Reason")
        absent("Repeated reports of harassment.")
        absent("Until")
        absent("November 17")
        absent("Send appeal")
        absent("Appeal")
        absent("Your subscription still renews")
        absent("Manage subscription")
        compose.onNodeWithText("Try again").performClick()
        assertEquals(listOf("retry"), calls)
        compose.onNodeWithText("Sign out").assertIsDisplayed()
        compose.onNodeWithText("Delete account").assertIsDisplayed()
    }

    @Test
    fun aLiftedBanHasNeitherTheBanTitleNorItsLine() {
        show(banned = true, lifted = true, until = null, appeal = AppealState.None)
        compose.onNodeWithText("The restriction was lifted").assertIsDisplayed()
        absent("Your account is closed")
        absent("No one can see your profile")
        compose.onNodeWithText("Try again").assertIsDisplayed()
    }

    @Test
    fun aLiftedActionWhoseReadFailedShowsTheErrorAndOneTryAgain() {
        show(lifted = true, appeal = AppealState.None, error = "You’re offline.")
        compose.onNodeWithText("You’re offline.").assertIsDisplayed()
        assertEquals(1, compose.onAllNodesWithText("Try again").fetchSemanticsNodes().size)
    }

    private fun action(id: String, kind: ModerationKind, startsAt: String, endsAt: String? = null, revokedAt: String? = null) =
        ModerationAction(id, kind, "Reason $id", Instant.parse(startsAt), endsAt?.let(Instant::parse), revokedAt?.let(Instant::parse))

    @Test
    fun theScreenShowsTheActionInForceElseTheNewestOneIfLifted() {
        val standing = action("3", ModerationKind.Suspension, "2026-11-20T10:00:00Z", endsAt = "2026-11-27T10:00:00Z")
        val lifted = action("2", ModerationKind.Suspension, "2026-11-10T10:00:00Z", endsAt = "2026-11-17T10:00:00Z", revokedAt = "2026-11-11T10:00:00Z")
        val ended = action("4", ModerationKind.Suspension, "2026-11-12T10:00:00Z", endsAt = "2026-11-13T10:00:00Z")
        val liftedWarning = action("5", ModerationKind.Warning, "2026-11-21T10:00:00Z", revokedAt = "2026-11-21T11:00:00Z")
        assertEquals(standing, restrictingAction(ModerationHistory(active = listOf(standing), history = listOf(liftedWarning, lifted))))
        // Just lifted, while the account still reads restricted: that one, so the screen says so.
        assertEquals(lifted, restrictingAction(ModerationHistory(history = listOf(liftedWarning, lifted))))
        // The newest one ended on its own: an older lifted one is not shown in its place.
        assertNull(restrictingAction(ModerationHistory(history = listOf(ended, lifted))))
        assertNull("a warning never stands for the restriction", restrictingAction(ModerationHistory(history = listOf(liftedWarning))))
        assertNull(restrictingAction(ModerationHistory()))
    }

    @Test
    fun aRenewingPlanSaysItRenewsAndOpensItsStorePage() {
        show(renewing = true)
        compose.onNodeWithText("Your subscription still renews during this time.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Manage subscription").performScrollTo().performClick()
        assertEquals(listOf("manage"), calls)
    }

    @Test
    fun withoutARenewingPlanThereIsNoBillingLine() {
        show(renewing = false)
        absent("Your subscription still renews")
        absent("Manage subscription")
        absent("Restore")
        absent(refund)
    }

    /** The store's own refund way: Google Play's order history on Play, support on Bazaar; never the other store. */
    private val refund: String
        get() = if (store == Store.PLAY) {
            "Suspending or closing your account doesn't cancel or refund your Google Play subscription. To ask for your money back, request a refund from your Google Play order history, or message support."
        } else {
            "Suspending or closing your account doesn't cancel or refund your Cafe Bazaar subscription. To ask for your money back, message support."
        }

    @Test
    fun aRenewingPlanAlsoSaysHowToAskTheStoreForTheMoneyBack() {
        show(renewing = true)
        compose.onNodeWithText(refund).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun aPlanThatNoLongerRenewsStillSaysHowToAskForTheMoneyBack() {
        show(renewing = false, subscribed = true)
        compose.onNodeWithText(refund).performScrollTo().assertIsDisplayed()
        absent("Your subscription still renews")
        absent("Manage subscription")
    }

    @Test
    fun aLiftedActionSaysNothingAboutTheSubscription() {
        show(lifted = true, appeal = AppealState.None, renewing = true)
        absent(refund)
        absent("Manage subscription")
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun theRefundLineInPersianNamesThisStore() {
        show(renewing = true)
        val name = if (store == Store.PLAY) "گوگل‌پلی" else "کافه‌بازار"
        val other = if (store == Store.PLAY) "کافه‌بازار" else "گوگل‌پلی"
        compose.onNodeWithText("پس گرفتن پولت", substring = true).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("اشتراکت رو تو $name لغو نمی‌کنه", substring = true).assertIsDisplayed()
        absent(other)
    }

    /** The route's wiring: the refund line for any plan of this store, the renewal line (and its page) only while it renews. */
    @Test
    fun theRouteShowsTheRefundLineForAnyPlanAndTheRenewalLineOnlyWhileItRenews() {
        val renewingPlan = Entitlements(plan = "plus", source = storeSource, autoRenew = true, manageUrl = "https://example.test/manage")
        assertEquals(StoreBilling(renewing = renewingPlan, subscribed = true), storeBillingOf(renewingPlan, store))
        val stopped = Entitlements(plan = "plus", source = storeSource, autoRenew = false)
        assertEquals(StoreBilling(renewing = null, subscribed = true), storeBillingOf(stopped, store))
        assertEquals(StoreBilling(renewing = null, subscribed = false), storeBillingOf(Entitlements(plan = "plus", source = EntitlementSource.Grant), store))
        assertEquals(StoreBilling(renewing = null, subscribed = false), storeBillingOf(null, store))
    }

    @Test
    fun signingOutAndDeletingAreAtTheBottom() {
        show()
        compose.onNodeWithText("Sign out").performClick()
        compose.onNodeWithText("Delete account").performClick()
        assertEquals(listOf("signOut", "delete"), calls)
    }

    @Test
    fun anyPlanOfThisStoreGetsTheRefundLine() {
        assertNotNull(paidStorePlan(Entitlements(plan = "plus", source = storeSource, autoRenew = false), store))
        assertNotNull(paidStorePlan(Entitlements(plan = "plus", source = storeSource, autoRenew = true), store))
        assertNull(paidStorePlan(Entitlements(plan = "plus", source = EntitlementSource.Grant), store))
        assertNull(paidStorePlan(Entitlements(), store))
        assertNull(paidStorePlan(null, store))
        val other = if (store == Store.PLAY) EntitlementSource.Bazaar else EntitlementSource.Play
        assertNull(paidStorePlan(Entitlements(plan = "plus", source = other), store))
    }

    @Test
    fun onlyARenewingPlanOfThisStoreCounts() {
        assertNotNull(renewingStorePlan(Entitlements(plan = "plus", source = storeSource, autoRenew = true), store))
        // The store has not said: it may renew.
        assertNotNull(renewingStorePlan(Entitlements(plan = "premium", source = storeSource, autoRenew = null), store))
        assertNull(renewingStorePlan(Entitlements(plan = "premium", source = storeSource, autoRenew = false), store))
        assertNull(renewingStorePlan(Entitlements(plan = "plus", source = EntitlementSource.Grant, autoRenew = true), store))
        assertNull(renewingStorePlan(Entitlements(), store))
        assertNull(renewingStorePlan(null, store))
        val other = if (store == Store.PLAY) EntitlementSource.Bazaar else EntitlementSource.Play
        assertNull(renewingStorePlan(Entitlements(plan = "plus", source = other, autoRenew = true), store))
    }

    /** Support stays open to a suspended or banned account, under the appeal; not while the lift is being caught up. */
    @Test
    fun supportIsOfferedToASuspendedOrBannedAccount() {
        show(banned = true, until = null)
        compose.onNodeWithText("Message support").assertIsDisplayed().performClick()
        assertEquals(listOf("support"), calls)
    }

    @Test
    fun aLiftedActionOffersNoSupportLink() {
        show(lifted = true, reason = null, until = null, appeal = AppealState.None)
        absent("Message support")
    }
}
