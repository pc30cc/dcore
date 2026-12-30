package app.core.feature.home

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.feature.onboarding.StepError
import app.core.feature.profile.OwnProfileUi
import app.core.model.City
import app.core.model.Entitlements
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.Me
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.ProfileCard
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
 * Home: hello and one's own photo with its two buttons, who liked and who
 * viewed, a few people, the store and one group of rows; no row that leads
 * nowhere (face verification has no flow yet), every one once; each part
 * there while another is late or failed; and in both templates.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class HomeScreenTest {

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

    private fun person(id: String, name: String) = LikeItem(liker = ProfileCard(id = id, name = name, age = 24), kind = LikeKind.Like)

    private fun ready(total: Int, items: List<LikeItem> = emptyList()) = LikesUiState(status = LikesStatus.Ready, items = items, total = total)

    private fun show(
        me: Me?,
        entitlements: Entitlements? = Entitlements(wallet = Wallet(superlike = 1)),
        template: AppTemplate = Templates.Neon,
        own: OwnProfileUi = OwnProfileUi(loading = false, me = me),
        likes: LikesUiState? = null,
        views: LikesUiState? = null,
        people: LikesUiState? = null,
    ) {
        compose.setContent {
            AppTheme(template = template) {
                HomeScreen(
                    own = own,
                    entitlements = entitlements,
                    planNames = mapOf("plus" to "Plus", "premium" to "Premium"),
                    actions = HomeActions(
                        onEdit = { calls += "edit" },
                        onPreview = { calls += "preview" },
                        onPlan = { calls += "plan" },
                        onMessages = { calls += "messages" },
                        onBoost = { calls += "boost" },
                        onSuperlikes = { calls += "superlikes" },
                        onLikes = { calls += "likes" },
                        onViews = { calls += "views" },
                        onPeople = { calls += "people" },
                        onPerson = { calls += it.liker?.name.orEmpty() },
                        onRetry = { calls += "retry" },
                    ),
                    likes = likes,
                    views = views,
                    people = people,
                    peopleTitle = "Near you",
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
        compose.onNodeWithText("One step to 85%: write a few lines about yourself", substring = true).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun theCompletenessRowSaysWhyCompletionMattersUnderItsBar() {
        show(me(completeness = 70))
        val why = compose.onNodeWithText("More complete profiles are seen more")
        why.performScrollTo().assertIsDisplayed()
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
        compose.onNodeWithText("پروفایل\u200cهای کامل\u200cتر بیشتر دیده می\u200cشن").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun aCompleteProfileHasNoStepLeft() {
        show(me(completeness = 100))
        assertEquals(0, count("One step to"))
    }

    @Test
    fun theTabShowsTheProfileAndOneGroupOfRows() {
        show(me())
        compose.onNode(hasText("Arash", substring = true) and !hasText("Hello", substring = true)).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Tehran, Industrial designer").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Profile completion").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("70%").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Free").performScrollTo().assertIsDisplayed()
        // No row that only says it does not work yet.
        assertEquals(0, count("Verify your face"))
        compose.onNode(hasText("Super like") and hasText("1")).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("See plans").performScrollTo().assertIsDisplayed()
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
        compose.onNodeWithText("Premium").performScrollTo().assertIsDisplayed()
        compose.onNode(hasText("Super like") and hasText("5")).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("See plans").assertDoesNotExist()
    }

    @Test
    fun theButtonsAndRowsDoWhatTheySay() {
        show(me())
        compose.onNodeWithText("Edit profile").performScrollTo().performClick()
        compose.onNodeWithText("Preview").performScrollTo().performClick()
        compose.onNodeWithText("Profile completion").performScrollTo().performClick()
        compose.onNodeWithText("Subscription").performScrollTo().performClick()
        compose.onNodeWithText("Messages").performScrollTo().performClick()
        compose.onNodeWithText("Boost").performScrollTo().performClick()
        compose.onNodeWithText("Super like").performScrollTo().performClick()
        assertEquals(listOf("edit", "preview", "edit", "plan", "messages", "boost", "superlikes"), calls)
    }

    @Test
    fun theStoreCountsThePlansAndTheWalletTogether() {
        val quotas = Quotas(superlikes = Quota(limit = -1), dm = Quota(limit = 10, used = 4), boosts = Quota(limit = 1, used = 1))
        show(me(), Entitlements(plan = "plus", quotas = quotas, wallet = Wallet(dm = 30, boost = 2)))
        compose.onNode(hasText("Messages") and hasText("36")).performScrollTo().assertIsDisplayed()
        compose.onNode(hasText("Boost") and hasText("2")).performScrollTo().assertIsDisplayed()
        compose.onNode(hasText("Super like") and hasText("Unlimited")).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun beforeTheEntitlementsAreReadThePlanSaysNothing() {
        show(me(), entitlements = null)
        // A paying account never sees «Free» on the way to its plan.
        assertEquals(0, count("Free"))
        assertEquals(0, count("Unlimited"))
        assertEquals(0, count("See plans"))
        compose.onNodeWithText("Subscription").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun whenTheAccountCannotBeReadTheRestOfHomeIsStillThere() {
        show(null, own = OwnProfileUi(loading = false, error = StepError.Failed), template = Templates.White, likes = ready(3))
        compose.onNodeWithText("Try again").performScrollTo().performClick()
        compose.onNodeWithText("Likes for you").performScrollTo().performClick()
        compose.onNodeWithText("Subscription").performScrollTo().performClick()
        assertEquals(listOf("retry", "likes", "plan"), calls)
    }

    @Test
    fun whoLikedAndWhoViewedLeadToTheirLists() {
        show(me(), likes = ready(12), views = ready(40).copy(totalPlus = true))
        compose.onNode(hasText("Likes for you") and hasText("12")).performScrollTo().performClick()
        compose.onNode(hasText("Profile views") and hasText("40+")).performScrollTo().performClick()
        assertEquals(listOf("likes", "views"), calls)
    }

    @Test
    fun aCountNotReadYetIsNotSaid() {
        show(me(), likes = LikesUiState(status = LikesStatus.Loading))
        compose.onNodeWithText("Likes for you").performScrollTo().assertIsDisplayed()
        assertEquals(0, compose.onAllNodes(hasText("Likes for you") and hasText("0")).fetchSemanticsNodes().size)
    }

    @Test
    fun aPersonOpensAndAllLeadsToTheList() {
        show(me(), people = ready(2, listOf(person("p1", "Sara"), person("p2", "Negar"))))
        compose.onNodeWithText("Near you").performScrollTo().assertIsDisplayed()
        compose.onNode(hasContentDescription("Sara", substring = true)).performScrollTo().performClick()
        compose.onNode(hasContentDescription("All, Near you")).performScrollTo().performClick()
        assertEquals(listOf("Sara", "people"), calls)
    }

    @Test
    fun withNobodyToShowTheShelfIsLeftOut() {
        show(me(), people = ready(0))
        compose.onNodeWithText("Near you").assertDoesNotExist()
        compose.onNode(hasContentDescription("All, Near you")).assertDoesNotExist()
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
    fun itSaysHelloByName() {
        show(me(), template = Templates.White)
        compose.onNode(hasText("Hello,", substring = true)).assertIsDisplayed()
        compose.onNodeWithText("70% complete").assertIsDisplayed()
    }

    @Test
    @Config(fontScale = 2f)
    fun withLargeTextTheButtonsStackRatherThanCutTheirLabels() {
        show(me())
        val edit = compose.onNodeWithText("Edit profile").fetchSemanticsNode().boundsInRoot
        val preview = compose.onNodeWithText("Preview").fetchSemanticsNode().boundsInRoot
        assertTrue("one under the other: $edit / $preview", preview.top >= edit.bottom)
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
        compose.onNodeWithText("۷۰٪").performScrollTo().assertIsDisplayed()
        compose.onNode(hasText("سوپرلایک") and hasText("۱")).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Tehran، Industrial designer").performScrollTo().assertIsDisplayed()
    }
}
