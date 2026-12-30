package app.core.feature.likes

import app.core.common.FakeClock
import app.core.feature.match.MatchPhoto
import app.core.model.Conversation
import app.core.model.ConversationPeer
import app.core.model.DeckPage
import app.core.model.Entitlements
import app.core.model.ExplorePage
import app.core.model.Features
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.LikesPage
import app.core.model.Me
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.Photo
import app.core.model.PhotoStatus
import app.core.model.ProfileCard
import app.core.model.Swipe
import app.core.model.SwipeOutcome
import app.core.model.SwipeResult
import app.core.model.SwipesResult
import app.core.model.ViewItem
import app.core.model.QuickPassItem
import app.core.model.QuickPassesPage
import app.core.model.ViewsPage
import app.core.model.Problem
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.sync.DeckRepository
import app.core.sync.EntitlementRepository
import app.core.sync.MemoryDeckSnapshotStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Instant

/** The Likes tab's model: liking back from a tile. */
@OptIn(ExperimentalCoroutinesApi::class)
class LikesViewModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private val pariya = ProfileCard(id = "pariya0000001", v = 1, name = "Pariya")
    private val sent = mutableListOf<Swipe>()
    private var answer = CompletableDeferred<Unit>()
    private var swipeError: ApiError? = null
    private val reports = mutableListOf<app.core.model.ReportRequest>()
    private val blocks = mutableListOf<String>()
    private var safetyError: ApiError? = null
    private var likesBackMatch = false
    private var myPhotos = emptyList<OwnPhoto>()
    private val clock = FakeClock()
    private var likers = listOf(pariya)
    private var passedLikers = emptyList<ProfileCard>()
    private var secondLookPages = 0
    private var pages = 0
    private var features = Features()

    private var viewers = emptyList<ProfileCard>()
    private var quickPassed = emptyList<ProfileCard>()

    /** The Explore answers in order (the last one repeats), and what was asked. */
    private var explorePages = listOf(ExplorePage())
    private val exploreAsked = mutableListOf<Pair<String, String?>>()

    private fun TestScope.model(source: LikesSource = LikesSource.Likes, exploreTab: String? = null): LikesViewModel {
        val deck = DeckRepository(
            scope = backgroundScope,
            fetchPage = { DeckPage(cards = emptyList(), exhausted = true) },
            sendSwipes = { batch: List<Swipe> ->
                sent += batch
                answer.await()
                swipeError?.let { throw it }
                SwipesResult(
                    batch.map {
                        if (likesBackMatch) {
                            SwipeResult(it.target, SwipeOutcome.Matched, Conversation("c-${it.target}", ConversationPeer(it.target, it.target), createdAt = Instant.EPOCH))
                        } else {
                            SwipeResult(it.target, SwipeOutcome.Liked)
                        }
                    },
                )
            },
            account = { "me00000000000" },
            store = MemoryDeckSnapshotStore(),
            clock = FakeClock(),
        )
        val services = object : LikesServices {
            override suspend fun likes(cursor: String?, limit: Int): LikesPage {
                pages++
                return LikesPage(total = likers.size, items = likers.map { LikeItem(liker = it, kind = LikeKind.Like) })
            }
            override suspend fun secondLook(cursor: String?, limit: Int): LikesPage {
                secondLookPages++
                val open = features.secondLook
                return LikesPage(
                    total = passedLikers.size,
                    items = passedLikers.map { LikeItem(liker = it.takeIf { open }, blurhash = "LKO2?U".takeUnless { open }, kind = LikeKind.Like) },
                )
            }
            override suspend fun quickPasses(cursor: String?, limit: Int): QuickPassesPage {
                val open = features.secondLook
                return QuickPassesPage(total = quickPassed.size, items = quickPassed.map { QuickPassItem(card = it.takeIf { open }, blurhash = "LKO2?U".takeUnless { open }, at = Instant.EPOCH) })
            }
            override suspend fun views(cursor: String?, limit: Int): ViewsPage {
                val open = features.profileViews
                return ViewsPage(total = viewers.size, items = viewers.map { ViewItem(viewer = it.takeIf { open }, blurhash = "LKO2?U".takeUnless { open }, at = Instant.EPOCH) })
            }
            override suspend fun explore(tab: String, cursor: String?, limit: Int): ExplorePage {
                exploreAsked += tab to cursor
                return explorePages[(exploreAsked.size - 1).coerceAtMost(explorePages.size - 1)]
            }
            override suspend fun me() = Me(id = "me00000000000", profile = OwnProfile(id = "me00000000000", photos = myPhotos))
            override suspend fun report(request: app.core.model.ReportRequest) {
                safetyError?.let { throw it }
                reports += request
            }
            override suspend fun block(target: String) {
                safetyError?.let { throw it }
                blocks += target
            }
        }
        val entitlements = EntitlementRepository(fetch = { Fetched(Entitlements(features = features), changed = true) })
        return LikesViewModel(services, deck, entitlements, clock, source, exploreTab).also { it.start() }
    }

    private fun TestScope.settle() {
        advanceTimeBy(10_000)
        runCurrent()
    }

    @Test
    fun anExploreTabIsAskedForAgainWhileTheServerBuildsItThenListsItsCards() = runTest(dispatcher) {
        val sara = ProfileCard(id = "sara000000001", v = 1, name = "Sara")
        explorePages = listOf(
            ExplorePage(building = true),
            ExplorePage(building = true),
            ExplorePage(cards = listOf(pariya.copy(superliked = true)), nextCursor = "c1"),
            ExplorePage(cards = listOf(pariya, sara)),
        )
        val tab = model(LikesSource.Explore, "top")
        runCurrent()
        assertEquals(1, exploreAsked.size)
        assertEquals(LikesStatus.Loading, tab.state.value.status)
        advanceTimeBy(LikesViewModel.BUILD_WAIT_MS + 1)
        runCurrent()
        assertEquals(2, exploreAsked.size)
        settle()
        assertEquals(listOf("top" to null, "top" to null, "top" to null), exploreAsked)
        val ready = tab.state.value
        assertEquals(LikesStatus.Ready, ready.status)
        // Open to everyone it is shown to: no plan is read, nothing is blurred.
        assertEquals(true, ready.seeLikes)
        assertEquals(listOf(LikeKind.Superlike), ready.items.map { it.kind })
        assertEquals(1, ready.total)
        // The next page adds only who is not listed yet; the total is the tiles.
        tab.loadMore()
        settle()
        assertEquals("top" to "c1", exploreAsked.last())
        assertEquals(listOf(pariya.id, sara.id), tab.state.value.items.map { it.liker?.id })
        assertEquals(2, tab.state.value.total)
        assertEquals(null, tab.state.value.nextCursor)
        // A like from an opened profile is an ordinary like, which says it was opened.
        answer.complete(Unit)
        tab.open(tab.state.value.items.last())
        tab.likeBack()
        settle()
        assertEquals(sara.id, sent.last().target)
        assertEquals(true, sent.last().opened)
        assertEquals(listOf(pariya.id), tab.state.value.items.map { it.liker?.id })
    }

    @Test
    fun anExploreListStillBuildingAfterAFewTriesShowsAsEmpty() = runTest(dispatcher) {
        explorePages = listOf(ExplorePage(building = true))
        val tab = model(LikesSource.Explore, "online")
        settle()
        assertEquals(1 + LikesViewModel.BUILD_TRIES, exploreAsked.size)
        assertEquals(LikesStatus.Ready, tab.state.value.status)
        assertTrue(tab.state.value.items.isEmpty())
    }

    @Test
    fun secondLookListsThePassedLikersBlurredWithoutThePlanAndOpenWithIt() = runTest(dispatcher) {
        passedLikers = listOf(pariya)
        val locked = model(LikesSource.SecondLook)
        settle()
        assertEquals(0, pages)
        assertEquals(1, secondLookPages)
        val shut = locked.state.value
        assertEquals(LikesSource.SecondLook, shut.source)
        assertEquals(false, shut.seeLikes)
        assertTrue(shut.anyHidden)
        // No free daily look here, and a tap opens the plans.
        assertEquals(false, shut.items.any { shut.isDailyReveal(it) })
        locked.open(shut.items.single())
        assertTrue(locked.state.value.upsell)

        features = Features(secondLook = true)
        likesBackMatch = true
        answer.complete(Unit)
        val open = model(LikesSource.SecondLook)
        settle()
        assertEquals(true, open.state.value.seeLikes)
        assertEquals(listOf(pariya.id), open.state.value.items.map { it.liker?.id })
        // A like back from Second Look is a match, and the tile goes.
        open.likeBack(open.state.value.items.single())
        settle()
        assertEquals(pariya.id, open.state.value.match?.card?.id)
        assertTrue(open.state.value.items.isEmpty())
    }

    @Test
    fun quickPassesAreBlurredWithoutSecondLookAndOpenWithIt() = runTest(dispatcher) {
        quickPassed = listOf(pariya)
        val locked = model(LikesSource.QuickPasses)
        settle()
        assertEquals(0, pages)
        assertEquals(0, secondLookPages)
        val shut = locked.state.value
        assertEquals(LikesSource.QuickPasses, shut.source)
        assertEquals(1, shut.total)
        assertEquals(false, shut.seeLikes)
        assertTrue(shut.anyHidden)
        assertEquals(false, shut.items.any { shut.isDailyReveal(it) })
        locked.open(shut.items.single())
        assertTrue(locked.state.value.upsell)

        features = Features(secondLook = true)
        answer.complete(Unit)
        val open = model(LikesSource.QuickPasses)
        settle()
        assertEquals(true, open.state.value.seeLikes)
        assertEquals(listOf(pariya.id), open.state.value.items.map { it.liker?.id })
        // A like from the list goes as anywhere, and the tile goes.
        open.likeBack(open.state.value.items.single())
        settle()
        assertEquals(pariya.id, sent.last().target)
        assertTrue(open.state.value.items.isEmpty())
    }

    @Test
    fun theViewsListShowsViewersOpenWithThePlanAndALikeFromAnOpenedProfileSaysItWasViewed() = runTest(dispatcher) {
        viewers = listOf(pariya)
        val locked = model(LikesSource.Views)
        settle()
        assertEquals(false, locked.state.value.seeLikes)
        assertTrue(locked.state.value.anyHidden)

        features = Features(profileViews = true)
        answer.complete(Unit)
        val open = model(LikesSource.Views)
        settle()
        assertEquals(true, open.state.value.seeLikes)
        val tile = open.state.value.items.single()
        assertEquals(pariya.id, tile.liker?.id)
        open.open(tile)
        open.likeBack()
        settle()
        assertEquals(true, sent.last().opened)
        // A like from the grid without opening the profile is no view.
        viewers = listOf(pariya.copy(id = "pariya0000002"))
        open.refresh()
        settle()
        open.likeBack(open.state.value.items.single())
        settle()
        assertEquals(null, sent.last().opened)
    }

    @Test
    fun aPassInTheListCountsInSecondLookAndItReadsAgainNextTime() = runTest(dispatcher) {
        val list = model()
        val second = model(LikesSource.SecondLook)
        settle()
        assertEquals(0, second.state.value.total)
        list.open(list.state.value.items.single())
        assertTrue(list.pass())
        second.passedElsewhere()
        assertEquals(1, second.state.value.total)
        assertEquals(false, list.pass())
        passedLikers = listOf(pariya)
        second.start()
        settle()
        assertEquals(2, secondLookPages)
        assertEquals(1, second.state.value.total)
    }

    @Test
    fun aLikeArrivingWhileTheListIsShownReloadsIt() = runTest(dispatcher) {
        likers = emptyList()
        val vm = model()
        settle()
        assertTrue(vm.state.value.items.isEmpty())
        assertEquals(1, pages)
        likers = listOf(pariya)
        clock.millis += 1_000
        vm.likesArrived(clock.millis)
        settle()
        assertEquals(2, pages)
        assertEquals(listOf(pariya.id), vm.state.value.items.map { it.liker?.id })
        // The same like again changes nothing.
        vm.likesArrived(clock.millis)
        settle()
        assertEquals(2, pages)
    }

    @Test
    fun aLikeThatCameWhileAnotherScreenWasOpenReloadsTheListWhenItIsBack() = runTest(dispatcher) {
        likers = emptyList()
        val vm = model()
        settle()
        // A minute later, while a thread is open: the like is noted, and the tab comes back.
        likers = listOf(pariya)
        clock.millis += 60_000
        vm.likesArrived(clock.millis)
        clock.millis += 1_000
        vm.start()
        settle()
        assertEquals(listOf(pariya.id), vm.state.value.items.map { it.liker?.id })
        // Back again with nothing new, within a few minutes: no reload.
        val before = pages
        clock.millis += 60_000
        vm.start()
        settle()
        assertEquals(before, pages)
    }

    @Test
    fun aLikeBeforeTheListLoadedDoesNotReloadIt() = runTest(dispatcher) {
        clock.millis += 1_000
        val vm = model()
        vm.likesArrived(clock.millis - 500)
        settle()
        assertEquals("the first load already has it", 1, pages)
    }

    @Test
    fun aDoubleTapOnATilesLikeSendsOneLike() = runTest(dispatcher) {
        val vm = model()
        settle()
        val item = vm.state.value.items.single()
        vm.likeBack(item)
        runCurrent()
        assertTrue("the tile waits for the answer", pariya.id in vm.state.value.liking)
        vm.likeBack(item)
        vm.likeBack()
        settle()
        answer.complete(Unit)
        settle()
        assertEquals(1, sent.count { it.target == pariya.id })
        assertTrue("sent: the tile goes", vm.state.value.items.isEmpty())
        assertTrue(vm.state.value.liking.isEmpty())
    }

    @Test
    fun aLikeThatFailsLeavesTheTileWithItsButtonBack() = runTest(dispatcher) {
        val vm = model()
        settle()
        swipeError = ApiError.Http(429, Problem.of(429, "rate_limited"))
        answer.complete(Unit)
        vm.likeBack(vm.state.value.items.single())
        settle()
        assertEquals(1, vm.state.value.items.size)
        assertTrue(vm.state.value.liking.isEmpty())
        assertEquals(LikesNotice.RateLimited, vm.state.value.message?.notice)
    }

    @Test
    fun aLikeWithNoConnectionGoesLaterAndItsTileLeaves() = runTest(dispatcher) {
        val vm = model()
        settle()
        swipeError = ApiError.Network(java.io.IOException("offline"))
        answer.complete(Unit)
        vm.likeBack(vm.state.value.items.single())
        settle()
        assertTrue(vm.state.value.items.isEmpty())
        assertTrue(vm.state.value.liking.isEmpty())
        assertEquals(LikesNotice.LikeOffline, vm.state.value.message?.notice)
    }

    @Test
    fun aMatchFromATileShowsThisAccountsPhotoStillInReview() = runTest(dispatcher) {
        likesBackMatch = true
        myPhotos = listOf(
            OwnPhoto("8003", 0, PhotoStatus.Rejected, url = "https://media.test/p/8003/1/640.webp"),
            OwnPhoto("8004", 1, PhotoStatus.Review, url = "https://media.test/p/8004/1/640.webp"),
        )
        val vm = model()
        settle()
        answer.complete(Unit)
        vm.likeBack(vm.state.value.items.single())
        settle()
        val match = vm.state.value.match!!
        assertEquals(pariya.id, match.card.id)
        assertEquals(MatchPhoto.Remote(Photo("8004", url = "https://media.test/p/8004/1/640.webp"), approved = false), match.myPhoto)
    }

    @Test
    fun aReportFromTheOpenProfileClosesItAndTheLikeLeavesTheList() = runTest(dispatcher) {
        val vm = model()
        settle()
        vm.open(vm.state.value.items.single())
        assertEquals(pariya, vm.state.value.details)
        vm.report(pariya, app.core.model.ReportReason.Harassment, "Rude note", block = false)
        settle()
        val sent = reports.single()
        assertEquals(pariya.id, sent.target)
        assertEquals(app.core.model.ReportContext.Profile, sent.context)
        assertEquals(app.core.model.ReportReason.Harassment, sent.reason)
        assertEquals(false, sent.block)
        assertEquals(null, vm.state.value.details)
        assertTrue("the like leaves the list", vm.state.value.items.isEmpty())
        assertEquals(LikesNotice.Reported, vm.state.value.message?.notice)
    }

    @Test
    fun aPhotoReportFromTheOpenProfileNamesThePhoto() = runTest(dispatcher) {
        val vm = model()
        settle()
        vm.open(vm.state.value.items.single())
        vm.report(pariya, app.core.model.ReportReason.Inappropriate, null, block = true, photoId = "8004")
        settle()
        val sent = reports.single()
        assertEquals(pariya.id, sent.target)
        assertEquals(app.core.model.ReportContext.Photo, sent.context)
        assertEquals("8004", sent.photoId)
        assertEquals(null, sent.callId)
        assertEquals(true, sent.block)
        assertTrue("the like leaves the list", vm.state.value.items.isEmpty())
    }

    @Test
    fun aBlockThatCannotReachTheServerLeavesTheProfileOpenAndSaysSo() = runTest(dispatcher) {
        val vm = model()
        settle()
        vm.open(vm.state.value.items.single())
        safetyError = ApiError.Network(java.io.IOException("offline"))
        vm.block(pariya)
        settle()
        assertTrue(blocks.isEmpty())
        assertEquals(pariya, vm.state.value.details)
        assertEquals(1, vm.state.value.items.size)
        assertEquals(LikesNotice.Offline, vm.state.value.message?.notice)
        safetyError = null
        vm.block(pariya)
        settle()
        assertEquals(listOf(pariya.id), blocks)
        assertEquals(null, vm.state.value.details)
        assertTrue(vm.state.value.items.isEmpty())
        assertEquals(LikesNotice.Blocked, vm.state.value.message?.notice)
    }

    @Test
    fun aTileStaysUntilItsHeartHasLandedHoweverFastTheAnswerIs() = runTest(dispatcher) {
        val vm = model()
        settle()
        answer.complete(Unit)
        vm.likeBack(vm.state.value.items.single())
        advanceTimeBy(LikesViewModel.HEART_MS - 1)
        runCurrent()
        assertEquals("the like is sent at once", listOf(pariya.id), sent.map { it.target })
        assertEquals("the heart is still on its way", 1, vm.state.value.items.size)
        advanceTimeBy(2)
        runCurrent()
        assertTrue(vm.state.value.items.isEmpty())
    }

    @Test
    fun aPlanThatOpensTheListOpensEachTileInItsPlace() = runTest(dispatcher) {
        val sara = ProfileCard(id = "sara000000001", v = 1, name = "Sara")
        viewers = listOf(pariya, sara)
        val vm = model(LikesSource.Views)
        settle()
        val locked = vm.state.value.tiles()
        assertEquals(listOf(null, null), locked.map { it.item.liker })
        assertEquals("two hidden people are two tiles", 2, locked.map { it.key }.toSet().size)

        features = Features(profileViews = true)
        vm.planRead(Entitlements(features = features))
        settle()
        val open = vm.state.value.tiles()
        assertEquals(listOf("Pariya", "Sara"), open.map { it.item.liker?.name })
        // The same tiles: they open where they are, and no new list comes in.
        assertEquals(locked.map { it.key }, open.map { it.key })
        vm.refresh()
        settle()
        assertEquals("reading again moves nobody", locked.map { it.key }, vm.state.value.tiles().map { it.key })
    }

    @Test
    fun theViewsSayWhenAndTheLikesDoNot() = runTest(dispatcher) {
        viewers = listOf(pariya)
        val hidden = model(LikesSource.Views)
        settle()
        assertEquals(listOf(Instant.EPOCH), hidden.state.value.tiles().map { it.at })
        features = Features(profileViews = true)
        val open = model(LikesSource.Views)
        settle()
        assertEquals(listOf(Instant.EPOCH), open.state.value.tiles().map { it.at })
        val likes = model()
        settle()
        assertEquals(listOf(null), likes.state.value.tiles().map { it.at })
    }

    @Test
    fun someoneWhoCameWhileTheListWasKnownIsNewUntilItIsLeft() = runTest(dispatcher) {
        val sara = ProfileCard(id = "sara000000001", v = 1, name = "Sara")
        val vm = model()
        settle()
        assertEquals("nobody is new in the first list", listOf(false), vm.state.value.tiles().map { it.fresh })
        likers = listOf(sara, pariya)
        clock.millis += 1_000
        vm.likesArrived(clock.millis)
        settle()
        assertEquals(listOf("Sara" to true, "Pariya" to false), vm.state.value.tiles().map { it.item.liker?.name to it.fresh })
        vm.looked()
        assertEquals(listOf(false, false), vm.state.value.tiles().map { it.fresh })
    }

    @Test
    fun ofTheHiddenOnesTheFirstAreNewAsManyAsCameSince() {
        val hidden = LikeItem(blurhash = "LKO2?U", kind = LikeKind.Like)
        val open = LikeItem(liker = pariya, kind = LikeKind.Superlike)
        val tiles = LikesUiState(status = LikesStatus.Ready, items = listOf(hidden, open, hidden, hidden), total = 4, freshHidden = 2).tiles()
        assertEquals(listOf(true, false, true, false), tiles.map { it.fresh })
        assertEquals(4, tiles.map { it.key }.toSet().size)
    }
}
