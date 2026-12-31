package app.core.feature.home

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.controls.AppControls
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.feature.onboarding.StepError
import app.core.feature.poem.Couplet
import app.core.feature.poem.DailyPoem
import app.core.feature.poem.Ghazal
import app.core.feature.profile.OwnProfileUi
import app.core.model.City
import app.core.model.Controls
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
import app.core.ui.season.LocalSeason
import app.core.ui.season.Season
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.serialization.json.JsonArray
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

/**
 * Home: hello and the eye that shows the profile, one's own poster with its
 * ring and its one next step, who liked and who viewed, a few people, the
 * plan and what is left of the rest; nothing that leads nowhere (the face
 * check only where it is offered); each part there while another is late or
 * failed; and in both templates.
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
        newLikes: Int = 0,
        season: Season? = null,
        poem: DailyPoem.Today? = null,
        /** What the panel says of Home's parts: their order, and those left out. */
        parts: Pair<List<HomePart>, List<HomePart>>? = null,
        invites: Boolean = false,
        /** What the panel puts between the pass and the like. */
        buttons: String? = null,
    ) {
        compose.setContent {
            AppTheme(template = template) {
              CompositionLocalProvider(LocalControls provides ControlsHere(controls(parts, buttons)), LocalSeason provides season) {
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
                        onRefresh = { calls += "refresh" },
                        onPoem = { calls += "poem" },
                        onInvite = { calls += "invite" }.takeIf { invites },
                    ),
                    likes = likes,
                    newLikes = newLikes,
                    views = views,
                    people = people,
                    peopleTitle = "Near you",
                    poem = poem,
                )
              }
            }
        }
        compose.waitForIdle()
    }

    private fun controls(parts: Pair<List<HomePart>, List<HomePart>>?, buttons: String?): Controls {
        fun names(list: List<HomePart>) = JsonArray(list.map { JsonPrimitive(it.wire) })
        return Controls(
            JsonObject(
                buildMap {
                    parts?.let { (order, off) -> put(AppControls.HomeParts.id, JsonObject(mapOf("order" to names(order), "off" to names(off)))) }
                    buttons?.let { put(AppControls.DiscoverButtons.id, JsonPrimitive(it)) }
                },
            ),
        )
    }

    private fun count(text: String) = compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().size

    private fun bounds(matcher: SemanticsMatcher) = compose.onNode(matcher).fetchSemanticsNode().boundsInRoot

    @Test
    fun theStripNamesTheStepThatAddsTheMostAndWhatItBrings() {
        // No "about" yet: 15 points, the most a single step adds.
        show(me(completeness = 70))
        val strip = compose.onNode(hasText("Write a few lines about yourself") and hasText("Reach 85% and get seen more"))
        strip.performScrollTo().assertIsDisplayed()
        strip.performClick()
        assertEquals(listOf("edit"), calls)
    }

    @Test
    @Config(qualifiers = "+fa")
    fun thePersianStripIsTheAppsOwn() {
        show(me(completeness = 55))
        val strip = hasText("یه جمله درباره\u200cی خودت بنویس") and hasText("پروفایلت می\u200cرسه به ۷۰٪ و بیشتر دیده می\u200cشی")
        compose.onNode(strip).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun aCompleteProfileHasNoStepLeftAndNoRing() {
        show(me(completeness = 100))
        assertEquals(0, count("Reach"))
        compose.onNode(hasContentDescription("complete", substring = true)).assertDoesNotExist()
        compose.onNodeWithText("Edit profile").assertIsDisplayed()
    }

    @Test
    fun theTabShowsTheProfileAndWhatTheAccountHas() {
        show(me())
        compose.onNode(hasText("Arash", substring = true) and !hasText("Hello", substring = true)).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Tehran, Industrial designer").performScrollTo().assertIsDisplayed()
        compose.onNodeWithContentDescription("70% complete").performScrollTo().assertIsDisplayed()
        // The plan says what it would bring, not that the account has none.
        compose.onNode(hasText("See who likes you, and like without limits") and hasText("See plans")).performScrollTo().assertIsDisplayed()
        assertEquals(0, count("Free"))
        compose.onNode(hasText("Super like") and hasText("1")).performScrollTo().assertIsDisplayed()
        // Nothing that only says it does not work yet, and nothing about the server's API.
        assertEquals(0, count("Verify your face"))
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
    fun aPaidPlanIsNamedByTheCatalogueAndOffersNothing() {
        show(me(), Entitlements(plan = "premium", wallet = Wallet(superlike = 5)))
        compose.onNode(hasText("Subscription") and hasText("Premium")).performScrollTo().assertIsDisplayed()
        compose.onNode(hasText("Super like") and hasText("5")).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("See plans", substring = true).assertDoesNotExist()
        assertEquals(0, count("without limits"))
    }

    @Test
    fun everythingDoesWhatItSays() {
        show(me())
        compose.onNodeWithText("Edit profile").performScrollTo().performClick()
        compose.onNodeWithContentDescription("Preview").performScrollTo().performClick()
        compose.onNodeWithText("See plans", substring = true).performScrollTo().performClick()
        compose.onNodeWithText("Messages").performScrollTo().performClick()
        compose.onNodeWithText("Boost").performScrollTo().performClick()
        compose.onNodeWithText("Super like").performScrollTo().performClick()
        assertEquals(listOf("edit", "preview", "plan", "messages", "boost", "superlikes"), calls)
    }

    @Test
    fun aTapOnThePhotoShowsTheProfile() {
        show(me())
        val ring = bounds(hasContentDescription("70% complete"))
        // Over the ring there is only the photo.
        compose.onRoot().performTouchInput { click(Offset(ring.center.x, ring.top - 90.dp.toPx())) }
        assertEquals(listOf("preview"), calls)
    }

    @Test
    fun withoutAPhotoThePosterLeadsToTheEditor() {
        val refused = OwnPhoto("8101", 0, PhotoStatus.Rejected, rejectReason = "no_face")
        show(me().let { it.copy(profile = it.profile?.copy(photos = listOf(refused))) })
        val ring = bounds(hasContentDescription("70% complete"))
        compose.onRoot().performTouchInput { click(Offset(ring.center.x, ring.top - 90.dp.toPx())) }
        assertEquals(listOf("edit"), calls)
    }

    @Test
    fun pulledDownThePageIsReadAgain() {
        show(me())
        val hello = bounds(hasText("Hello", substring = true))
        compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange)).performTouchInput { swipeDown() }
        compose.waitForIdle()
        assertEquals(listOf("refresh"), calls)
        assertEquals("the page goes back to its place", hello.top, bounds(hasText("Hello", substring = true)).top, 0.5f)
    }

    @Test
    fun talkBackScrollingPastTheTopPullsNothing() {
        show(me())
        val hello = bounds(hasText("Hello", substring = true))
        val page = compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange))
        for (by in listOf(200f, -2_000f)) {
            page.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, by) }
            compose.waitForIdle()
        }
        assertEquals(emptyList<String>(), calls)
        assertEquals(hello.top, bounds(hasText("Hello", substring = true)).top, 0.5f)
    }

    @Test
    fun theStoreCountsThePlansAndTheWalletTogether() {
        val quotas = Quotas(superlikes = Quota(limit = -1), dm = Quota(limit = 10, used = 4), boosts = Quota(limit = 1, used = 1))
        show(me(), Entitlements(plan = "plus", quotas = quotas, wallet = Wallet(dm = 30, boost = 2)))
        compose.onNode(hasText("Messages") and hasText("36")).performScrollTo().assertIsDisplayed()
        compose.onNode(hasText("Boost") and hasText("2")).performScrollTo().assertIsDisplayed()
        // The endless sign is drawn, and said in words.
        compose.onNode(hasText("Super like") and hasContentDescription("Unlimited")).performScrollTo().assertIsDisplayed()
    }

    /** Messages are sold only to someone who has the button to write them with; whoever bought some still sees how many. */
    @Test
    fun messagesAreNotSoldWhileTheirButtonIsHidden() {
        show(me(), Entitlements(quotas = Quotas(dm = Quota(limit = 3, used = 1))), buttons = "pass_super_like")
        compose.onNode(hasText("Super like")).performScrollTo().assertIsDisplayed()
        assertEquals(0, count("Messages"))
    }

    @Test
    fun boughtMessagesAreCountedWhileTheirButtonIsHiddenFromTheRest() {
        show(me(), Entitlements(wallet = Wallet(dm = 30)), buttons = "pass_like")
        compose.onNode(hasText("Messages") and hasText("30")).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun noneLeftIsAPlusThatStillSaysZero() {
        show(me(), Entitlements(wallet = Wallet(superlike = 1)))
        val boosts = compose.onNode(hasText("Boost") and hasContentDescription("0"))
        boosts.performScrollTo().assertIsDisplayed()
        boosts.performClick()
        assertEquals(listOf("boost"), calls)
    }

    @Test
    fun beforeTheEntitlementsAreReadThePlanSaysNothing() {
        show(me(), entitlements = null)
        // A paying account is never offered a plan on the way to its own.
        assertEquals(0, count("Free"))
        assertEquals(0, count("See plans"))
        assertEquals(0, count("without limits"))
        compose.onNode(hasContentDescription("Unlimited") or hasContentDescription("0")).assertDoesNotExist()
        compose.onNodeWithText("Subscription").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun whenTheAccountCannotBeReadTheRestOfHomeIsStillThere() {
        show(null, own = OwnProfileUi(loading = false, error = StepError.Failed), template = Templates.White, likes = ready(3))
        compose.onNodeWithText("Try again").performScrollTo().performClick()
        compose.onNodeWithText("Likes for you").performScrollTo().performClick()
        compose.onNodeWithText("See plans", substring = true).performScrollTo().performClick()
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
    fun theLikesTileSaysHowManyAreNew() {
        show(me(), likes = ready(12), views = ready(4), newLikes = 3)
        compose.onNode(hasText("Likes for you") and hasText("12") and hasText("3 new")).performScrollTo().assertIsDisplayed()
        assertEquals("the views say none", 1, count("new"))
    }

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp", fontScale = 1.5f)
    fun aLargeCountAndTheNewOnesAreBothWholeOnASmallPhone() {
        show(me(), likes = ready(1245), views = ready(4), newLikes = 120)
        val new = compose.onNodeWithText("۱۲۰ جدید", useUnmergedTree = true).performScrollTo().fetchSemanticsNode()
        val layout = mutableListOf<TextLayoutResult>()
        new.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layout)
        val words = layout.single()
        assertTrue("the new ones are whole, on one line", words.lineCount == 1 && words.size.width >= words.multiParagraph.maxIntrinsicWidth - 1f)
        val tile = bounds(hasText("لایک برای تو"))
        assertTrue("${new.boundsInRoot} is inside $tile", new.boundsInRoot.left >= tile.left && new.boundsInRoot.right <= tile.right && new.boundsInRoot.bottom <= tile.bottom)
    }

    @Test
    fun withNoneNewTheTileKeepsQuiet() {
        show(me(), likes = ready(12), views = ready(4))
        assertEquals(0, count("new"))
    }

    @Test
    fun nobodyYetIsSaidInWords() {
        show(me(), likes = ready(0), views = ready(0))
        compose.onNode(hasText("Likes for you") and hasText("None yet")).performScrollTo().assertIsDisplayed()
        compose.onNode(hasText("Profile views") and hasText("None yet")).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun aCountNotReadYetIsNotSaid() {
        show(me(), likes = LikesUiState(status = LikesStatus.Loading))
        compose.onNodeWithText("Likes for you").performScrollTo().assertIsDisplayed()
        assertEquals(0, compose.onAllNodes(hasText("Likes for you") and (hasText("0") or hasText("None yet"))).fetchSemanticsNodes().size)
    }

    @Test
    fun aPersonOpensAndAllLeadsToTheList() {
        val own = me()
        // Two approved photos: nothing about waiting stands under the poster.
        val photos = own.profile!!.photos + OwnPhoto("8102", 1, PhotoStatus.Approved, url = "https://media.example.com/p/8102/1/640.webp")
        show(own.copy(profile = own.profile!!.copy(photos = photos)), people = ready(2, listOf(person("p1", "Sara"), person("p2", "Negar"))))
        compose.onNodeWithText("Near you").performScrollTo().assertIsDisplayed()
        compose.onNode(hasContentDescription("Sara", substring = true)).performScrollTo().performClick()
        compose.onNode(hasContentDescription("All, Near you")).performScrollTo().performClick()
        assertEquals(listOf("Sara", "people"), calls)
    }

    private val wish = DailyPoem.Today(day = 1, ghazal = Ghazal(12, listOf(Couplet("اول", "دوم"))), opened = false)
    private val nowruz = Season("nowruz", greeting = "Happy Nowruz", line = "A new day")

    /** Where each part begins on the page, first to last (all of it on a screen tall enough for the whole page). */
    private fun order(): List<String> = listOf(
        "season" to hasText("Happy Nowruz"),
        "poster" to (hasText("Edit profile") and hasClickAction()),
        "next_step" to hasText("Write a few lines about yourself"),
        "interests" to hasText("Likes for you"),
        "poem" to hasText("Make a wish today"),
        "shelf" to hasText("Near you"),
        "store" to hasText("Super like"),
        "invite" to hasText("Invite friends"),
    ).mapNotNull { (name, words) -> compose.onAllNodes(words).fetchSemanticsNodes().firstOrNull()?.let { name to it.boundsInRoot.top } }.sortedBy { it.second }.map { it.first }

    private val everything: List<String> = HomePart.entries.map { it.wire }

    @Test
    @Config(qualifiers = "w411dp-h2600dp")
    fun onAFestivalHomeHasEveryPartInItsOwnOrder() {
        show(me(), people = ready(1, listOf(person("p1", "Sara"))), season = nowruz, poem = wish, invites = true)
        assertEquals(everything, order())
    }

    @Test
    @Config(qualifiers = "w411dp-h2600dp")
    fun thePanelOrdersThePartsAndLeavesSomeOut() {
        val order = listOf(HomePart.Store, HomePart.Poem, HomePart.Season, HomePart.Shelf, HomePart.Poster, HomePart.Interests, HomePart.NextStep, HomePart.Invite)
        show(me(), people = ready(1, listOf(person("p1", "Sara"))), season = nowruz, poem = wish, invites = true, parts = order to listOf(HomePart.Interests, HomePart.Season))
        assertEquals(listOf("store", "poem", "shelf", "poster", "next_step", "invite"), order())
        // What is left out is not read out either.
        compose.onNodeWithText("Likes for you").assertDoesNotExist()
        compose.onNodeWithText("Happy Nowruz").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w411dp-h2600dp")
    fun onAnOrdinaryDayAPartWithNothingToSayIsNotThere() {
        show(me(completeness = 100), season = Season("quiet", calm = true))
        assertEquals(listOf("poster", "interests", "store"), order())
    }

    /** What stands together keeps closer than two parts of the page, whichever of them comes first; nothing leaves its gap behind. */
    @Test
    @Config(qualifiers = "w411dp-h2600dp")
    fun aPartLeftOutLeavesNoGap() {
        show(me(), parts = listOf(HomePart.Interests, HomePart.Season, HomePart.Poem, HomePart.Store) to listOf(HomePart.Poster, HomePart.NextStep, HomePart.Shelf, HomePart.Invite))
        val likes = bounds(hasText("Likes for you"))
        val hello = bounds(hasText("Hello", substring = true))
        assertTrue("the first part starts right under the greeting (${likes.top - hello.bottom})", likes.top - hello.bottom < with(compose.density) { 40.dp.toPx() })
        assertEquals(listOf("interests", "store"), order())
    }

    @Test
    fun theDaysPoemOpensFromHome() {
        show(me(), poem = wish)
        compose.onNodeWithText("Make a wish today").performScrollTo().performClick()
        assertEquals(listOf("poem"), calls)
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
        val layout = mutableListOf<TextLayoutResult>()
        title.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layout)
        // The title is whole, on one line, and drawn as wide as its own text.
        assertEquals(1, layout.single().lineCount)
        assertTrue(title.boundsInRoot.width >= layout.single().size.width - 1f)
        // The value ends in an ellipsis rather than pushing the title out.
        val value = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(job, useUnmergedTree = true).fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action?.invoke(value)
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
        compose.onNodeWithContentDescription("70% complete").assertIsDisplayed()
    }

    /** The capsule's words are whole and clear of the ring. */
    private fun assertCapsuleAndRingKeepApart(edit: String, ring: String) {
        val layout = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(edit, useUnmergedTree = true).fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action?.invoke(layout)
        val words = layout.single()
        assertFalse("«$edit» is cut", words.isLineEllipsized(words.lineCount - 1))
        val capsule = bounds(hasText(edit) and hasClickAction())
        val circle = bounds(hasContentDescription(ring))
        assertFalse("the capsule $capsule is on the ring $circle", capsule.overlaps(circle))
        assertEquals("on one line", capsule.center.y, circle.center.y, 1f)
    }

    @Test
    @Config(fontScale = 2f)
    fun withLargeTextTheCapsuleKeepsItsWordsBesideTheRing() {
        show(me())
        assertCapsuleAndRingKeepApart("Edit profile", "70% complete")
    }

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp", fontScale = 2f)
    fun withLargePersianTextOnASmallPhoneTooTheyKeepApart() {
        show(me())
        assertCapsuleAndRingKeepApart("ویرایش پروفایل", "۷۰٪ کامل شده")
    }

    @Test
    @Config(qualifiers = "+fa")
    fun persianNumbersArePersian() {
        show(me())
        compose.onNodeWithContentDescription("۷۰٪ کامل شده").performScrollTo().assertIsDisplayed()
        compose.onNode(hasText("سوپرلایک") and hasText("۱")).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Tehran، Industrial designer").performScrollTo().assertIsDisplayed()
    }
}
