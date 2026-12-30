package app.core.feature.likes

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.common.Clock
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.card.LikeTarget
import app.core.feature.card.ownsMessages
import app.core.feature.deck.ItemLikeError
import app.core.feature.deck.ItemLikeState
import app.core.feature.deck.MatchUi
import app.core.feature.match.MatchPhoto
import app.core.feature.match.isFinal
import app.core.feature.match.ownMatchPhoto
import app.core.model.Entitlements
import app.core.model.ExplorePage
import app.core.model.Id
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.LikesPage
import app.core.model.Me
import app.core.model.ProfileCard
import app.core.model.PublicUid
import app.core.model.ReportReason
import app.core.model.ReportRequest
import app.core.model.SwipeAction
import app.core.model.QuickPassesPage
import app.core.model.ViewsPage
import app.core.model.profileReport
import app.core.net.ApiError
import app.core.sync.DeckRepository
import app.core.sync.EntitlementRepository
import app.core.sync.LikeOutcome
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.io.File

/** The server calls behind the likes list. */
interface LikesServices {
    suspend fun likes(cursor: String?, limit: Int): LikesPage

    /** Second Look: the likers passed. */
    suspend fun secondLook(cursor: String?, limit: Int): LikesPage = LikesPage()

    /** Who opened the account's profile. */
    suspend fun views(cursor: String?, limit: Int): ViewsPage = ViewsPage()

    /** Second Look's quick passes: people passed in the deck soon after they came on screen. */
    suspend fun quickPasses(cursor: String?, limit: Int): QuickPassesPage = QuickPassesPage()

    /** One page of an Explore tab. */
    suspend fun explore(tab: String, cursor: String?, limit: Int): ExplorePage = ExplorePage()
    suspend fun me(): Me

    /** A report on someone from their profile (`POST /v1/reports`). */
    suspend fun report(request: ReportRequest)

    /** Blocks someone from their profile (`POST /v1/blocks`). */
    suspend fun block(target: PublicUid)

    /** The copy of an own photo this phone uploaded, while the server has no URL for it (null: none kept). */
    fun ownPhotoFile(id: Id): File? = null
}

enum class LikesStatus { Loading, Ready, Offline, Failed }

/**
 * What the list holds: the likes waiting for an answer, Second Look (the
 * likers passed; `second_look` opens them), the quick passes (people passed
 * in the deck soon after they came; `second_look` too), who viewed the profile
 * (`profile_views` opens them) or one Explore tab (people to like or pass,
 * all open).
 */
enum class LikesSource { Likes, SecondLook, QuickPasses, Views, Explore }

/** A page of any of the lists as the grid's tiles, with [at] each one's moment where the server says it (the views, the quick passes; never a like). */
internal class ListPage(val page: LikesPage, val at: List<Instant?> = emptyList())

/** A views page as tiles of the same grid: a viewer is a person to like or pass, like a liker. */
internal fun ViewsPage.asLikes(): ListPage = ListPage(
    LikesPage(total = total, items = items.map { LikeItem(liker = it.viewer, blurhash = it.blurhash, kind = LikeKind.Like) }, nextCursor = nextCursor),
    items.map { it.at },
)

/** Quick passes as tiles of the same grid: someone passed is a person to like or pass again, like a liker. */
internal fun QuickPassesPage.asLikes(): ListPage = ListPage(
    LikesPage(total = total, items = items.map { LikeItem(liker = it.card, blurhash = it.blurhash, kind = LikeKind.Like) }, nextCursor = nextCursor),
    items.map { it.at },
)

/** An Explore page as tiles of the same grid: someone who super liked the account says so. */
internal fun ExplorePage.asLikes(): ListPage = ListPage(
    LikesPage(
        total = cards.size,
        items = cards.map { LikeItem(liker = it, kind = if (it.superliked) LikeKind.Superlike else LikeKind.Like) },
        nextCursor = nextCursor,
    ),
)

enum class LikesNotice { LikeOffline, LikeFailed, RateLimited, Passed, Reported, Blocked, Offline, SafetyFailed }

data class LikesMessage(val notice: LikesNotice, val id: Long, val name: String? = null)

/** How many like the account, as last heard (a likes page or a `like` event); [capped]: at least [count]. */
data class LikesTotal(val count: Int, val capped: Boolean = false)

data class LikesUiState(
    val status: LikesStatus = LikesStatus.Loading,
    val items: List<LikeItem> = emptyList(),
    val total: Int = 0,
    val totalPlus: Boolean = false,
    val nextCursor: String? = null,
    val loadingMore: Boolean = false,
    val moreFailed: Boolean = false,
    val refreshing: Boolean = false,
    /** Whether the plan opens every like; null until known. */
    val seeLikes: Boolean? = null,
    val details: ProfileCard? = null,
    val upsell: Boolean = false,
    val itemLike: LikeTarget? = null,
    val itemLikeState: ItemLikeState = ItemLikeState(),
    val quota: Pair<SwipeAction, Instant?>? = null,
    val match: MatchUi? = null,
    val message: LikesMessage? = null,
    /** The likers whose like back is on its way: their tiles' buttons wait for the answer. */
    val liking: Set<Id> = emptySet(),
    val source: LikesSource = LikesSource.Likes,
    /** Each tile's moment by the person's id or, of a hidden one, its [hiddenKey]; empty where the server says none. */
    val times: Map<String, Instant> = emptyMap(),
    /** Who stands where a hidden tile stood when the plan opened the list, with that tile's key: the tile itself opens, instead of a new list coming in. */
    val opened: Map<Id, String> = emptyMap(),
    /** The people who came into the list while it was known (a like that arrived), until it is left. */
    val fresh: Set<Id> = emptySet(),
    /** How many of the hidden ones came since the list was last looked at ([LikesSeen]). */
    val freshHidden: Int = 0,
    /** The account has first messages of its own: their button stays on a profile whatever the panel says. */
    val ownsMessages: Boolean = false,
) {
    /** Not read yet, not even once. */
    val coming: Boolean get() = status == LikesStatus.Loading && items.isEmpty()

    /** True when at least one like is hidden: the plan does not include seeing them. */
    val anyHidden: Boolean get() = items.any { it.liker == null }

    /**
     * The items as tiles, each with a key that stays its own while the list
     * changes around it: the person's id, or the how-manieth hidden one it is.
     */
    internal fun tiles(): List<LikesTile> {
        var hidden = 0
        return items.mapIndexed { place, item ->
            val id = item.liker?.id
            if (id != null) {
                LikesTile(opened[id] ?: id, item, place, times[id], fresh = id in fresh)
            } else {
                val nth = hidden++
                val key = hiddenKey(nth)
                LikesTile(key, item, place, times[key], fresh = nth < freshHidden)
            }
        }
    }

    /** Free plan: the like shown open that is neither a super like nor bought access is the day's free look. */
    fun isDailyReveal(item: LikeItem): Boolean =
        source == LikesSource.Likes && item.liker != null && item.kind != LikeKind.Superlike && (seeLikes == false || (seeLikes == null && anyHidden))
}

/** One tile of a list of people: its [key] in the grid, its [place] in the list, its moment [at] and whether it is [fresh] («جدید»). */
@Immutable
internal data class LikesTile(val key: String, val item: LikeItem, val place: Int, val at: Instant? = null, val fresh: Boolean = false)

/** The [nth] hidden tile's key: the server names nobody behind it. */
internal fun hiddenKey(nth: Int): String = "hidden:$nth"

/**
 * Who liked the account (`GET /v1/likes`). On the free plan the server sends
 * only blurhashes, except the day's free look and super likes; with
 * `see_likes`, every card and comment. Liking back is a normal swipe through
 * the deck's [DeckRepository], so that person also leaves the deck.
 *
 * Its [source] may instead be Second Look (`GET /v1/likes/second-look`: the
 * likers passed, open with `second_look`; a like back is a match and a pass
 * is final), the profile's views (`GET /v1/views`, open with
 * `profile_views`) or the Explore tab [exploreTab] (`GET /v1/explore/{tab}`:
 * while the server prepares the list it is asked for again, a few times).
 */
class LikesViewModel(
    private val services: LikesServices,
    private val deck: DeckRepository,
    private val entitlements: EntitlementRepository,
    private val clock: Clock = Clock.System,
    private val source: LikesSource = LikesSource.Likes,
    private val exploreTab: String? = null,
) : ViewModel() {

    private val _state = MutableStateFlow(LikesUiState(source = source))
    val state: StateFlow<LikesUiState> = _state.asStateFlow()

    private var loadedAt = 0L
    private var likeAt = 0L
    private var building = false
    private var loading: Job? = null
    private var messageIds = 0L
    private var myPhoto: MatchPhoto? = null

    /** The tab is in front: load, or reload when the list is older than a few minutes or a like came since. */
    fun start() {
        val stale = clock.nowMillis() - loadedAt > STALE_MS
        if (_state.value.status != LikesStatus.Ready || stale || likeAt > loadedAt) refresh(pull = false)
        // An Explore tab is open to everyone it is shown to (a locked tab never gets this far).
        if (source == LikesSource.Explore) {
            _state.update { it.copy(seeLikes = true) }
            return
        }
        viewModelScope.launch {
            entitlements.ensure()?.let(::planRead)
        }
    }

    /** What the plan opens: a list read while it was closed is read again once it opens. */
    fun planRead(e: Entitlements) {
        val open = when (source) {
            LikesSource.Likes -> e.features.seeLikes
            LikesSource.SecondLook, LikesSource.QuickPasses -> e.features.secondLook
            LikesSource.Views -> e.features.profileViews
            LikesSource.Explore -> true
        }
        val opened = open && _state.value.seeLikes == false
        _state.update { it.copy(seeLikes = open, ownsMessages = e.ownsMessages()) }
        if (opened && _state.value.status == LikesStatus.Ready) refresh(pull = false)
    }

    /**
     * A like reached the phone at [at] ([LikesFeed.arrivedAt]): a list on
     * screen that was asked for before it reloads, quietly. A list not loaded
     * yet keeps loading; one asked for while the like was on its way is
     * reloaded by the next [start] or like.
     */
    fun likesArrived(at: Long) {
        if (at <= likeAt) return
        likeAt = at
        if (_state.value.status == LikesStatus.Ready && at > loadedAt) refresh(pull = false)
    }

    fun refresh(pull: Boolean = true) {
        if (loading?.isActive == true) return
        _state.update { if (pull) it.copy(refreshing = true) else if (it.items.isEmpty()) it.copy(status = LikesStatus.Loading) else it }
        loading = viewModelScope.launch {
            try {
                // When it was asked for: a like arriving while it loads may not be in it.
                val asked = clock.nowMillis()
                val read = page(null)
                val page = read.page
                // An Explore list still being built is asked for again the next time it is in front.
                loadedAt = if (building) 0L else asked
                _state.update {
                    it.copy(
                        status = LikesStatus.Ready,
                        items = page.items,
                        total = page.total,
                        totalPlus = page.totalPlus,
                        nextCursor = page.nextCursor,
                        refreshing = false,
                        moreFailed = false,
                        times = timesOf(page.items, read.at),
                        opened = it.openedBy(page.items),
                        fresh = it.freshIn(page.items),
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _state.update {
                    it.copy(
                        refreshing = false,
                        // Keep showing what was there; only an empty screen turns into the error.
                        status = if (it.items.isEmpty()) (if (e is ApiError.Network) LikesStatus.Offline else LikesStatus.Failed) else it.status,
                    )
                }
            }
        }
    }

    /** The end of the grid came into view. */
    fun loadMore() {
        val cursor = _state.value.nextCursor ?: return
        if (_state.value.loadingMore || loading?.isActive == true) return
        _state.update { it.copy(loadingMore = true, moreFailed = false) }
        loading = viewModelScope.launch {
            try {
                val read = page(cursor)
                val page = read.page
                _state.update { s ->
                    val known = s.items.mapNotNull { it.liker?.id }.toSet()
                    val items = s.items + page.items.filter { it.liker == null || it.liker.id !in known }
                    s.copy(
                        items = items,
                        times = s.times + timesOf(page.items, read.at, hiddenBefore = s.items.count { it.liker == null }),
                        nextCursor = page.nextCursor,
                        // An Explore page has no total: the tiles are it.
                        total = if (source == LikesSource.Explore) items.size else page.total,
                        totalPlus = page.totalPlus,
                        loadingMore = false,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _state.update { it.copy(loadingMore = false, moreFailed = true) }
            }
        }
    }

    private suspend fun page(cursor: String?): ListPage = when (source) {
        LikesSource.Likes -> ListPage(services.likes(cursor, PAGE))
        LikesSource.SecondLook -> ListPage(services.secondLook(cursor, PAGE))
        LikesSource.QuickPasses -> services.quickPasses(cursor, PAGE).asLikes()
        LikesSource.Views -> services.views(cursor, PAGE).asLikes()
        LikesSource.Explore -> explorePage(cursor)
    }

    /** A page of the Explore tab; while the server builds the list, asked for again after a short wait, a few times. */
    private suspend fun explorePage(cursor: String?): ListPage {
        val tab = exploreTab ?: return ListPage(LikesPage())
        var page = services.explore(tab, cursor, PAGE)
        var tries = 0
        while (page.building && tries < BUILD_TRIES) {
            delay(BUILD_WAIT_MS)
            page = services.explore(tab, cursor, PAGE)
            tries += 1
        }
        building = page.building
        return page.asLikes()
    }

    /**
     * Someone who liked the account was passed elsewhere (the likes list, the
     * deck): Second Look has one more, and reads its list again when next in
     * front.
     */
    fun passedElsewhere() {
        loadedAt = 0L
        _state.update { it.copy(total = it.total + 1) }
    }

    fun online() {
        if (_state.value.status == LikesStatus.Offline) refresh(pull = false)
    }

    /** The list was left: whoever was new in it has been seen. */
    fun looked() = _state.update { if (it.fresh.isEmpty()) it else it.copy(fresh = emptySet()) }

    /** A tile was tapped: an open like shows the profile, a hidden one what would open it. */
    fun open(item: LikeItem) {
        val card = item.liker
        if (card != null) deck.opened(card)
        _state.update { if (card != null) it.copy(details = card) else it.copy(upsell = true) }
    }

    fun closeDetails() = _state.update { it.copy(details = null) }

    fun dismissUpsell() = _state.update { it.copy(upsell = false) }

    fun dismissQuota() = _state.update { it.copy(quota = null) }

    fun dismissMatch() = _state.update { it.copy(match = null) }

    fun messageShown(id: Long) = _state.update { if (it.message?.id == id) it.copy(message = null) else it }

    /** "Like back" from the open profile. */
    fun likeBack() {
        val card = _state.value.details ?: return
        _state.update { it.copy(details = null) }
        send(card)
    }

    /**
     * The like button on an open tile: the same like back, without opening
     * the profile. A hidden like has none. A second tap (or TalkBack's second
     * activation) while the first is on its way does nothing; the tile goes
     * when it is sent and stays, its button back, when it was not.
     */
    fun likeBack(item: LikeItem) {
        val card = item.liker ?: return
        send(card)
    }

    private fun send(card: ProfileCard) {
        if (card.id in _state.value.liking) return
        _state.update { it.copy(liking = it.liking + card.id) }
        viewModelScope.launch {
            val outcome = try {
                coroutineScope {
                    // The tile stays until its heart has been seen to land, however fast the answer is.
                    val landed = launch { delay(HEART_MS) }
                    deck.like(card, SwipeAction.Like).also { if (it.went) landed.join() else landed.cancel() }
                }
            } finally {
                _state.update { it.copy(liking = it.liking - card.id) }
            }
            handle(card, outcome)
        }
    }

    /** Whether the like is on its way for good. Whatever brings the heart back to its tile is named here, so any other end counts as gone. */
    private val LikeOutcome.went: Boolean
        get() = when (this) {
            is LikeOutcome.OutOfQuota, LikeOutcome.Offline, LikeOutcome.RateLimited, LikeOutcome.CommentRefused, LikeOutcome.Failed -> false
            else -> true
        }

    /** Pass from the open profile: the like leaves the list. False when no profile was open. */
    fun pass(): Boolean {
        val card = _state.value.details ?: return false
        deck.pass(card)
        _state.update { s -> s.without(card).copy(details = null, message = LikesMessage(LikesNotice.Passed, ++messageIds, card.name)) }
        return true
    }

    /**
     * Reports [card] from their profile (with [block], blocks them too), or
     * one of their photos with [photoId]: the
     * profile closes and their like leaves the list once the server has it.
     * A report alone hides nobody on the server, so it also passes them, as
     * from the deck. A failure leaves the profile open and says so over it.
     */
    fun report(card: ProfileCard, reason: ReportReason, details: String?, block: Boolean, photoId: Id? = null) {
        safety(card, LikesNotice.Reported, pass = !block) {
            services.report(profileReport(card.id, reason, details, block, photoId))
        }
    }

    /** Blocks [card] from their profile: the profile closes and their like leaves the list. */
    fun block(card: ProfileCard) {
        safety(card, LikesNotice.Blocked) { services.block(card.id) }
    }

    private fun safety(card: ProfileCard, done: LikesNotice, pass: Boolean = false, call: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                call()
                deck.drop(card, pass = pass)
                _state.update { s ->
                    s.without(card).copy(
                        details = s.details?.takeIf { it.id != card.id },
                        message = LikesMessage(done, ++messageIds, card.name),
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                notice(if (e is ApiError.Network) LikesNotice.Offline else LikesNotice.SafetyFailed)
            }
        }
    }

    fun openItemLike(target: LikeTarget) = _state.update { it.copy(itemLike = target, itemLikeState = ItemLikeState()) }

    fun dismissItemLike() = _state.update { it.copy(itemLike = null, itemLikeState = ItemLikeState()) }

    fun sendItemLike(target: LikeTarget, comment: String) {
        if (_state.value.itemLikeState.sending) return
        _state.update { it.copy(itemLikeState = ItemLikeState(sending = true)) }
        viewModelScope.launch {
            val outcome = deck.like(target.card, SwipeAction.Like, target.item, comment)
            when (outcome) {
                LikeOutcome.Sent, LikeOutcome.Kept, is LikeOutcome.Matched -> {
                    _state.update { it.copy(itemLike = null, itemLikeState = ItemLikeState(), details = null) }
                    handle(target.card, outcome)
                }
                LikeOutcome.CommentRefused -> _state.update { it.copy(itemLikeState = ItemLikeState(error = ItemLikeError.Refused)) }
                LikeOutcome.Offline -> _state.update { it.copy(itemLikeState = ItemLikeState(error = ItemLikeError.Offline)) }
                LikeOutcome.Failed, LikeOutcome.RateLimited -> _state.update { it.copy(itemLikeState = ItemLikeState(error = ItemLikeError.Failed)) }
                is LikeOutcome.OutOfQuota -> {
                    _state.update { it.copy(itemLike = null, itemLikeState = ItemLikeState()) }
                    handle(target.card, outcome)
                }
            }
        }
    }

    private suspend fun handle(card: ProfileCard, outcome: LikeOutcome) {
        when (outcome) {
            LikeOutcome.Sent -> _state.update { it.without(card) }
            is LikeOutcome.Matched -> {
                _state.update { it.without(card).copy(match = MatchUi(card, outcome.conversation?.id, myPhoto)) }
                // Read again while the known one is not an approved server copy (in review, still processing).
                if (!myPhoto.isFinal) {
                    runCatchingUnlessCancelled { services.me() }.getOrNull()?.profile?.photos
                        ?.let { photos -> ownMatchPhoto(photos, services::ownPhotoFile) }
                        ?.let { photo ->
                            myPhoto = photo
                            _state.update { s -> s.copy(match = s.match?.takeIf { it.card.id == card.id }?.copy(myPhoto = photo) ?: s.match) }
                        }
                }
            }
            is LikeOutcome.OutOfQuota -> _state.update { it.copy(quota = outcome.action to outcome.resetsAt) }
            LikeOutcome.Kept -> {
                _state.update { it.without(card) }
                notice(LikesNotice.LikeOffline)
            }
            LikeOutcome.Offline -> notice(LikesNotice.LikeOffline)
            LikeOutcome.RateLimited -> notice(LikesNotice.RateLimited)
            LikeOutcome.CommentRefused, LikeOutcome.Failed -> notice(LikesNotice.LikeFailed)
        }
    }

    private fun notice(notice: LikesNotice) = _state.update { it.copy(message = LikesMessage(notice, ++messageIds)) }

    /** Each item's moment under its tile's key; [hiddenBefore] hidden ones come before this page. */
    private fun timesOf(items: List<LikeItem>, at: List<Instant?>, hiddenBefore: Int = 0): Map<String, Instant> {
        if (at.isEmpty()) return emptyMap()
        var hidden = hiddenBefore
        return buildMap {
            items.forEachIndexed { i, item ->
                val key = item.liker?.id ?: hiddenKey(hidden++)
                at.getOrNull(i)?.let { put(key, it) }
            }
        }
    }

    /**
     * Whoever stands in [next] where a hidden tile stands now takes that
     * tile's key: the server keeps the order, so the plan opens each in its
     * place. A list with anyone hidden in it opens nobody.
     */
    private fun LikesUiState.openedBy(next: List<LikeItem>): Map<Id, String> {
        if (next.any { it.liker == null }) return emptyMap()
        val ids = next.mapNotNull { it.liker?.id }
        if (!anyHidden) return opened.filterKeys(ids::contains)
        val known = items.mapNotNull { it.liker?.id }.toSet()
        return tiles().zip(ids).filter { (tile, id) -> tile.item.liker == null && id !in known }.associate { (tile, id) -> id to tile.key }
    }

    /** The people of [next] who were not in the list when it was read before; opening the hidden ones makes nobody new. */
    private fun LikesUiState.freshIn(next: List<LikeItem>): Set<Id> {
        val ids = next.mapNotNull { it.liker?.id }.toSet()
        val opening = anyHidden && next.none { it.liker == null }
        if (source != LikesSource.Likes || status != LikesStatus.Ready || opening) return fresh intersect ids
        return (fresh intersect ids) + (ids - items.mapNotNull { it.liker?.id }.toSet())
    }

    private fun LikesUiState.without(card: ProfileCard): LikesUiState {
        val left = items.filterNot { it.liker?.id == card.id }
        return copy(items = left, total = (total - (items.size - left.size)).coerceAtLeast(left.size))
    }

    companion object {
        const val PAGE = 20
        const val STALE_MS = 5 * 60 * 1000L

        /** An Explore list being built is asked for again this often, at most [BUILD_TRIES] times. */
        const val BUILD_WAIT_MS = 1_200L
        const val BUILD_TRIES = 5

        /** How long a like's heart takes to reach the middle of its tile and be seen there. */
        const val HEART_MS = 620L
    }
}
