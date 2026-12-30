package app.core.feature.profile

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.City
import app.core.model.Entitlements
import app.core.model.Me
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.Quota
import app.core.model.Quotas
import app.core.model.Wallet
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

/**
 * The Profile tab (m16): the account's own name line, the two buttons and
 * one group of rows; no row that leads nowhere (face verification has no
 * flow yet), no developer note, every row once; settings reachable when the
 * account cannot be read; and in both templates.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MyProfileTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private fun me(verified: Boolean = false, completeness: Int = 70) = Me(
        id = "aaaaaaaaaaaaa",
        profile = OwnProfile(
            id = "aaaaaaaaaaaaa",
            name = "Arash",
            age = 25,
            verified = verified,
            job = "Industrial designer",
            city = City(112931, "Tehran"),
            photos = listOf(OwnPhoto("8101", 0, PhotoStatus.Approved, url = "https://media.example.com/p/8101/1/640.webp")),
            completeness = completeness,
        ),
    )

    private fun show(me: Me, entitlements: Entitlements? = Entitlements(wallet = Wallet(superlike = 1)), template: AppTemplate = Templates.Neon) {
        compose.setContent {
            AppTheme(template = template) {
                MyProfile(
                    me = me,
                    entitlements = entitlements,
                    planNames = mapOf("plus" to "Plus", "premium" to "Premium"),
                    actions = MyProfileActions(
                        onSettings = { calls += "settings" },
                        onEdit = { calls += "edit" },
                        onPreview = { calls += "preview" },
                        onPlan = { calls += "plan" },
                        onMessages = { calls += "messages" },
                        onBoost = { calls += "boost" },
                        onSuperlikes = { calls += "superlikes" },
                        onBack = { calls += "back" },
                    ),
                )
            }
        }
        compose.waitForIdle()
    }

    private fun count(text: String) = compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().size

    @Test
    fun theCompletenessRowNamesTheStepThatAddsTheMost() {
        // No "about" yet: 15 points, the most a single step adds.
        show(me(completeness = 70))
        compose.onNodeWithText("One step to 85%: write a few lines about yourself", substring = true).assertIsDisplayed()
    }

    @Test
    fun theCompletenessRowSaysWhyCompletionMattersUnderItsBar() {
        show(me(completeness = 70))
        val why = compose.onNodeWithText("More complete profiles are seen more")
        why.assertIsDisplayed()
        // Under the hint and the bar, in the same row (a tap on it edits the profile).
        val hint = compose.onNodeWithText("One step to 85%", substring = true, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val line = compose.onNodeWithText("More complete profiles are seen more", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertTrue("the line is under the hint (${line.top} vs ${hint.bottom})", line.top >= hint.bottom)
        why.performClick()
        assertEquals(listOf("edit"), calls)
    }

    @Test
    fun aCompleteProfileHasNoLineOnWhy() {
        show(me(completeness = 100))
        compose.onNodeWithText("More complete profiles are seen more").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "+fa")
    fun thePersianLineIsTheAppsOwn() {
        show(me(completeness = 55))
        compose.onNodeWithText("پروفایل\u200cهای کامل\u200cتر بیشتر دیده می\u200cشن").assertIsDisplayed()
    }

    @Test
    fun aCompleteProfileHasNoStepLeft() {
        show(me(completeness = 100))
        assertEquals(0, count("One step to"))
    }

    @Test
    fun theTabShowsTheProfileAndOneGroupOfRows() {
        show(me())
        compose.onNodeWithText("Arash", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Tehran, Industrial designer").assertIsDisplayed()
        compose.onNodeWithText("Profile completion").assertIsDisplayed()
        compose.onNodeWithText("70%").assertIsDisplayed()
        compose.onNodeWithText("Free").assertIsDisplayed()
        // No row that only says it does not work yet.
        assertEquals(0, count("Verify your face"))
        compose.onNode(hasText("Super like") and hasText("1")).assertIsDisplayed()
        compose.onNodeWithText("See plans").assertIsDisplayed()
        // Every row once (the subscription is not a second section), and nothing about the server's API.
        assertEquals(1, count("Subscription"))
        assertEquals(0, count("API"))
        assertEquals(0, count("server"))
    }

    @Test
    fun aVerifiedAccountHasTheBadgeAndNoVerifyRow() {
        show(me(verified = true))
        assertEquals(0, count("Verify your face"))
        assertTrue(compose.onAllNodes(hasContentDescription("Verified")).fetchSemanticsNodes().isNotEmpty())
    }

    @Test
    fun thePlanIsNamedByTheCatalogue() {
        show(me(), Entitlements(plan = "premium", wallet = Wallet(superlike = 5)))
        compose.onNodeWithText("Premium").assertIsDisplayed()
        compose.onNode(hasText("Super like") and hasText("5")).assertIsDisplayed()
        compose.onNodeWithText("See plans").assertDoesNotExist()
    }

    @Test
    fun theButtonsAndRowsDoWhatTheySay() {
        show(me())
        compose.onNodeWithText("Edit profile").performClick()
        compose.onNodeWithText("Preview").performClick()
        compose.onNodeWithText("Profile completion").performClick()
        compose.onNodeWithText("Subscription").performClick()
        compose.onNodeWithText("Messages").performClick()
        compose.onNodeWithText("Boost").performClick()
        compose.onNodeWithText("Super like").performClick()
        compose.onNode(hasContentDescription("Settings")).performClick()
        compose.onNode(hasContentDescription("Back")).performClick()
        assertEquals(listOf("edit", "preview", "edit", "plan", "messages", "boost", "superlikes", "settings", "back"), calls)
    }

    @Test
    fun theStoreCountsThePlansAndTheWalletTogether() {
        val quotas = Quotas(superlikes = Quota(limit = -1), dm = Quota(limit = 10, used = 4), boosts = Quota(limit = 1, used = 1))
        show(me(), Entitlements(plan = "plus", quotas = quotas, wallet = Wallet(dm = 30, boost = 2)))
        compose.onNode(hasText("Messages") and hasText("36")).assertIsDisplayed()
        compose.onNode(hasText("Boost") and hasText("2")).assertIsDisplayed()
        compose.onNode(hasText("Super like") and hasText("Unlimited")).assertIsDisplayed()
    }

    @Test
    fun beforeTheEntitlementsAreReadThePlanSaysNothing() {
        show(me(), entitlements = null)
        // A paying account never sees «Free» on the way to its plan.
        assertEquals(0, count("Free"))
        assertEquals(0, count("Unlimited"))
        assertEquals(0, count("See plans"))
        compose.onNodeWithText("Subscription").assertIsDisplayed()
    }

    @Test
    fun whenTheAccountCannotBeReadSettingsIsStillThere() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                MyProfileFailed("Something went wrong. Try again.", onRetry = { calls += "retry" }, onOpenSettings = { calls += "settings" })
            }
        }
        compose.onNodeWithText("Try again").performClick()
        compose.onNode(hasContentDescription("Settings")).performClick()
        assertEquals(listOf("retry", "settings"), calls)
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp", fontScale = 1.5f)
    fun aLongValueGivesWayToTheTitleAndTheChevron() {
        val job = "Senior industrial and interaction designer for medical devices and public spaces".take(80)
        compose.setContent {
            AppTheme(template = Templates.Neon) {
                app.core.ui.components.SettingsGroup {
                    app.core.ui.components.SettingsRow("Work", value = job, onClick = {})
                }
            }
        }
        compose.waitForIdle()
        val title = compose.onNodeWithText("Work", useUnmergedTree = true).fetchSemanticsNode()
        val layout = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        title.config[androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult].action?.invoke(layout)
        // The title is whole, on one line, and drawn as wide as its own text.
        assertEquals(1, layout.single().lineCount)
        assertTrue(title.boundsInRoot.width >= layout.single().size.width - 1f)
        // The value ends in an ellipsis rather than pushing the title out.
        val value = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        compose.onNodeWithText(job, useUnmergedTree = true).fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult].action?.invoke(value)
        assertTrue(value.single().isLineEllipsized(0))
        // And it stops short of the chevron (20 dp, 12 dp after the value, inside the group's 16 dp).
        val root = compose.onRoot().fetchSemanticsNode().boundsInRoot
        val density = compose.density.density
        val valueRight = compose.onNodeWithText(job, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot.right
        assertTrue("value ends at $valueRight of ${root.right}", valueRight <= root.right - (16 + 20 + 12) * density + 1f)
    }

    @Test
    fun whiteHasTheTitleAndTheSettingsIconInTheHeader() {
        show(me(), template = Templates.White)
        compose.onNode(hasText("Profile")).assertIsDisplayed()
        compose.onNode(hasContentDescription("Settings")).assertIsDisplayed()
    }

    @Test
    @Config(fontScale = 2f)
    fun withLargeTextTheButtonsStackRatherThanCutTheirLabels() {
        show(me())
        val edit = compose.onNodeWithText("Edit profile").fetchSemanticsNode().boundsInRoot
        val preview = compose.onNodeWithText("Preview").fetchSemanticsNode().boundsInRoot
        assertTrue("one under the other: $edit / $preview", preview.top >= edit.bottom)
        // Each takes the whole width then.
        assertEquals(edit.width, preview.width, 1f)
    }

    @Test
    @Config(qualifiers = "+fa", fontScale = 2f)
    fun withLargePersianTextTheButtonsStackToo() {
        show(me())
        val edit = compose.onNodeWithText("ویرایش پروفایل").fetchSemanticsNode().boundsInRoot
        val preview = compose.onNodeWithText("پیش‌نمایش").fetchSemanticsNode().boundsInRoot
        assertTrue("one under the other: $edit / $preview", preview.top >= edit.bottom)
    }

    @Test
    fun atTheDesignsSizeTheButtonsSitSideBySide() {
        show(me())
        val edit = compose.onNodeWithText("Edit profile").fetchSemanticsNode().boundsInRoot
        val preview = compose.onNodeWithText("Preview").fetchSemanticsNode().boundsInRoot
        assertEquals(edit.center.y, preview.center.y, 1f)
    }

    @Test
    @Config(qualifiers = "+fa")
    fun persianNumbersArePersian() {
        show(me())
        compose.onNodeWithText("۷۰٪").assertIsDisplayed()
        compose.onNode(hasText("سوپرلایک") and hasText("۱")).assertIsDisplayed()
        compose.onNodeWithText("Tehran، Industrial designer").assertIsDisplayed()
    }
}
