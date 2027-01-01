package app.core.feature.deck

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.feature.boost.superlikesLeft
import app.core.feature.card.LikeTarget
import app.core.feature.profile.PhotoWait
import app.core.feature.profile.photoWait
import app.core.feature.match.MatchPhoto
import app.core.feature.match.isFinal
import app.core.feature.match.ownMatchPhoto
import app.core.model.BoostKind
import app.core.model.BoostStarted
import app.core.model.ProblemCodes
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallLauncher
import app.core.model.WalletItem
import app.core.model.DiscoveryPreferences
import app.core.model.Entitlements
import app.core.model.Id
import app.core.model.Me
import app.core.model.PreferencesPatch
import app.core.model.ProfileCard
import app.core.model.PublicUid
import app.core.model.ReportReason
import app.core.model.ReportRequest
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.model.SwipeAction
import app.core.model.profileReport
import app.core.net.ApiError
import app.core.sync.DeckRepository
import app.core.sync.DeckState
import app.core.sync.DeckStatus
import app.core.sync.EntitlementRepository
import app.core.sync.LikeOutcome
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.File
import java.time.Instant

/** The server calls the deck screen makes besides the deck itself. */
interface DeckServices {
    suspend fun me(): Me
    suspend fun updatePreferences(patch: PreferencesPatch): DiscoveryPreferences
    suspend fun updateSettings(patch: SettingsPatch): Settings
    suspend fun boost(): BoostStarted

    /** A spotlight from the wallet (`POST /v1/boosts` kind spotlight); offered only where the screen has the server. */
    suspend fun spotlight(): BoostStarted = throw UnsupportedOperationException("no spotlight here")

    /** A report on someone from their profile (`POST /v1/reports`). */
    suspend fun report(request: ReportRequest)

    /** Blocks someone from their profile (`POST /v1/blocks`). */
    suspend fun block(target: PublicUid)

    /** The copy of an own photo this phone uploaded, while the server has no URL for it (null: none kept). */
    fun ownPhotoFile(id: Id): File? = null
}

/** A bottom sheet over the deck. */
sealed interface DeckSheet {
    data class OutOfQuota(val action: SwipeAction, val resetsAt: Instant?) : DeckSheet
    data object Filters : DeckSheet
    data class LikeItem(val target: LikeTarget) : DeckSheet

    /** The bolt with spotlights in the wallet and nothing running: a boost or a spotlight. */
    data object BoostChoice : DeckSheet
}

enum class ItemLikeError { Refused, Offline, Failed }

data class ItemLikeState(val sending: Boolean = false, val error: ItemLikeError? = null)

/** The full-screen match moment: who, the new conversation, and this account's own photo. */
data class MatchUi(val card: ProfileCard, val conversationId: Id?, val myPhoto: MatchPhoto?)

/** A one-line message under the deck. */
enum class DeckNotice {
    LikeOffline, LikeFailed, RateLimited, RewindNothing, Offline, BoostStarted, BoostNone, BoostNotShown, BoostFailed, SpotlightStarted, SpotlightNone,
    FiltersFailed, FiltersLimit, SnoozeFailed,
    Reported, Blocked, SafetyFailed,
    Moved,
}

/** [name] is whom it is about (a block), or the city the person is in now. */
data class DeckMessage(val notice: DeckNotice, val id: Long, val at: Instant? = null, val name: String? = null)

data class DeckUiState(
    val deck: DeckState = DeckState(),
    val entitlements: Entitlements? = null,
    val preferences: DiscoveryPreferences? = null,
    val details: ProfileCard? = null,
    val sheet: DeckSheet? = null,
    val itemLike: ItemLikeState = ItemLikeState(),
    val match: MatchUi? = null,
    /** A filter change is being saved (the out-of-cards buttons or the sheet). */
    val saving: Boolean = false,
    val message: DeckMessage? = null,
    /** The account's country (ISO), when known: the filters name it («هر جای ایران»). */
    val country: String? = null,
    /** This account's own face, once read: the end of the deck shows whom the search goes on for. */
    val myPhoto: MatchPhoto? = null,
    /** Nobody is shown this account yet: the end of the deck says so. */
    val photoWait: PhotoWait? = null,
) {
    /**
     * Super likes the account can still send: null when the plan has no limit
     * or while the entitlements are unknown ([entitlements] null tells the two
     * apart).
     */
    val superlikesLeft: Int?
        get() = entitlements?.superlikesLeft()
}

private data class Local(
    val preferences: DiscoveryPreferences? = null,
    val country: String? = null,
    val myPhoto: MatchPhoto? = null,
    val photoWait: PhotoWait? = null,
    val details: ProfileCard? = null,
    val sheet: DeckSheet? = null,
    val itemLike: ItemLikeState = ItemLikeState(),
    val match: MatchUi? = null,
    val saving: Boolean = false,
    val message: DeckMessage? = null,
)

/**
 * The deck screen's state and actions. The deck itself (queue, batching,
 * pages) is [DeckRepository]'s; this adds what one screen needs on top: the
 * open profile, the sheets, the match moment, the filters and their widening.
 */
class DeckViewModel(
    private val deck: DeckRepository,
    private val entitlements: EntitlementRepository,
    private val services: DeckServices,
    photoFetcher: PhotoFetcher,
    /** Opens the packs when no boost is left to start, and the plans for a rewind without the feature. */
    private val paywall: PaywallLauncher = PaywallLauncher.None,
    private val now: () -> Instant = Instant::now,
    /** `limits.quickPassMs`: a pass within it of the card coming on screen is quick; 0 sends none. */
    private val quickPassMs: () -> Int = { 0 },
) : ViewModel() {

    private val local = MutableStateFlow(Local())
    private var messageIds = 0L

    /** The top card on screen and when it came (epoch ms); null while the deck is not in front. */
    private var shown: Pair<PublicUid, Long>? = null

    val state: StateFlow<DeckUiState> = combine(deck.state, entitlements.entitlements, local) { d, e, l ->
        DeckUiState(
            deck = d,
            entitlements = e,
            preferences = l.preferences,
            details = l.details,
            sheet = l.sheet,
            itemLike = l.itemLike,
            match = l.match,
            saving = l.saving,
            message = l.message,
            country = l.country,
            myPhoto = l.myPhoto,
            photoWait = l.photoWait,
        )
    }.stateIn(viewModelScope, SharingStarted.Eagerly, DeckUiState(deck = deck.state.value, entitlements = entitlements.entitlements.value))

    private val ahead = PhotosAhead(photoFetcher)
    private val unmetered = MutableStateFlow(false)

    init {
        viewModelScope.launch { ahead.run() }
        viewModelScope.launch {
            combine(deck.state.map { it.cards }.distinctUntilChanged(), unmetered) { cards, free -> photosAhead(cards, free) }.distinctUntilChanged().collect(ahead::want)
        }
        viewModelScope.launch {
            // The end of the deck offers to widen the filters: it needs their current values.
            deck.state.map { it.status }.distinctUntilChanged().collect { if (it == DeckStatus.Exhausted) loadMe() }
        }
    }

    /** The screen is in front: the deck starts, or checks it is still this account's. */
    fun start() = deck.start()

    /** The app went to the background. */
    fun stop() = deck.onBackground()

    fun retry() {
        deck.retry()
        // The photos may have been approved meanwhile.
        if (local.value.photoWait != null) viewModelScope.launch { loadMeNow() }
    }

    /** What the network costs the reader: more is fetched ahead where it costs nothing. */
    fun network(unmetered: Boolean) {
        this.unmetered.value = unmetered
    }

    /** The network came back while the deck could not load. */
    fun online() {
        if (deck.state.value.status == DeckStatus.Offline) deck.retry()
    }

    /**
     * The top card [id] is on screen (it came on top, or the deck came back to
     * the front). Its open profile is not: a card whose profile was read is
     * never passed quickly.
     */
    fun topShown(id: PublicUid) {
        if (local.value.details?.id == id) return
        if (shown?.first != id) shown = id to now().toEpochMilli()
    }

    /** The deck left the screen: the next time counts from its return. */
    fun topHidden() {
        shown = null
    }

    /** A pass on [card] now is quick: it is the card on screen, shown for less than `quickPassMs`. */
    private fun isQuick(card: ProfileCard): Boolean {
        val limit = quickPassMs()
        val (id, at) = shown ?: return false
        return limit > 0 && id == card.id && now().toEpochMilli() - at < limit
    }

    /** A card was thrown (by a finger, a button or TalkBack). */
    fun swiped(card: ProfileCard, action: SwipeAction) = send(card, action, quick = isQuick(card))

    private fun send(card: ProfileCard, action: SwipeAction, quick: Boolean) {
        when (action) {
            SwipeAction.Pass -> deck.pass(card, quick = quick)
            SwipeAction.Like, SwipeAction.Superlike -> viewModelScope.launch { handle(deck.like(card, action)) }
            SwipeAction.Unknown -> Unit
        }
    }

    fun returnShown(id: String) = deck.returnShown(id)

    fun openDetails(card: ProfileCard) {
        deck.opened(card)
        // The whole profile was read: no pass of it is quick.
        if (shown?.first == card.id) shown = null
        local.update { it.copy(details = card) }
    }

    fun closeDetails() = local.update { it.copy(details = null) }

    /** Pass, like or super like from the open profile: it closes, and the card leaves the deck. */
    fun fromDetails(action: SwipeAction) {
        val card = local.value.details ?: return
        local.update { it.copy(details = null) }
        send(card, action, quick = false)
    }

    fun openItemLike(target: LikeTarget) = local.update { it.copy(sheet = DeckSheet.LikeItem(target), itemLike = ItemLikeState()) }

    /**
     * A like (or, with [action], a super like) on one photo or answer, with
     * its comment. The sheet stays open until the server answered.
     */
    fun sendItemLike(target: LikeTarget, comment: String, action: SwipeAction = SwipeAction.Like) {
        if (local.value.itemLike.sending) return
        local.update { it.copy(itemLike = ItemLikeState(sending = true)) }
        viewModelScope.launch {
            when (val outcome = deck.like(target.card, action, target.item, comment)) {
                LikeOutcome.Sent, LikeOutcome.Kept, is LikeOutcome.Matched -> {
                    local.update { it.copy(sheet = null, details = null, itemLike = ItemLikeState()) }
                    handle(outcome)
                }
                LikeOutcome.CommentRefused -> local.update { it.copy(itemLike = ItemLikeState(error = ItemLikeError.Refused)) }
                LikeOutcome.Offline -> local.update { it.copy(itemLike = ItemLikeState(error = ItemLikeError.Offline)) }
                LikeOutcome.Failed, LikeOutcome.RateLimited -> local.update { it.copy(itemLike = ItemLikeState(error = ItemLikeError.Failed)) }
                is LikeOutcome.OutOfQuota -> local.update { it.copy(sheet = DeckSheet.OutOfQuota(outcome.action, outcome.resetsAt), itemLike = ItemLikeState()) }
            }
        }
    }

    /** Rewind: the last pass comes back, for accounts that have the feature; without it, the plans. */
    fun rewind() {
        viewModelScope.launch {
            val known = entitlements.ensure()
            when {
                known == null -> notice(DeckNotice.Offline)
                !known.features.rewind -> paywall.plans(PaywallEntry.REWIND)
                deck.rewind() == null -> notice(DeckNotice.RewindNothing)
            }
        }
    }

    fun openFilters() {
        local.update { it.copy(sheet = DeckSheet.Filters) }
        loadMe()
    }

    fun dismissSheet() = local.update { it.copy(sheet = null, itemLike = ItemLikeState()) }

    fun dismissMatch() = local.update { it.copy(match = null) }

    fun messageShown(id: Long) = local.update { if (it.message?.id == id) it.copy(message = null) else it }

    /** The person moved to [city]: the deck starts over with the people there, and says so. */
    fun movedTo(city: String) = notice(DeckNotice.Moved, name = city)

    /** Saves [patch] and starts the deck again with it. */
    fun applyFilters(patch: PreferencesPatch) {
        if (local.value.saving) return
        local.update { it.copy(saving = true) }
        viewModelScope.launch {
            try {
                val saved = services.updatePreferences(patch)
                local.update { it.copy(preferences = saved, saving = false, sheet = if (it.sheet == DeckSheet.Filters) null else it.sheet) }
                deck.filtersChanged()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                local.update { it.copy(saving = false) }
                notice(
                    when {
                        e is ApiError.Network -> DeckNotice.Offline
                        e is ApiError.Http && e.status == 429 -> DeckNotice.FiltersLimit
                        else -> DeckNotice.FiltersFailed
                    },
                )
            }
        }
    }

    /** "Search up to N km" at the end of the deck. */
    fun widenDistance() {
        val prefs = local.value.preferences ?: return loadMe()
        applyFilters(Widening.distance(prefs))
    }

    /** «همه رو نشون بده» at the end of the deck: the "active recently" filter lifted. */
    fun widenActive() {
        applyFilters(PreferencesPatch(activeWithinDays = 0))
    }

    /** "Widen ages to A-B" at the end of the deck. */
    fun widenAge() {
        val prefs = local.value.preferences ?: return loadMe()
        applyFilters(Widening.age(prefs))
    }

    /**
     * The bolt: with spotlights in the wallet and nothing running, the choice
     * of the two ([DeckSheet.BoostChoice]); else a boost.
     */
    fun boost() {
        viewModelScope.launch {
            // Not read yet: read first, so a wallet holding spotlights offers the choice.
            val e = entitlements.ensure()
            val running = e?.boostEndsAt?.isAfter(now()) == true
            if (!running && (e?.wallet?.spotlight ?: 0) > 0) {
                local.update { it.copy(sheet = DeckSheet.BoostChoice) }
            } else {
                start(BoostKind.Boost)
            }
        }
    }

    /**
     * 30 minutes of a boost (the plan's monthly ones or the wallet) or a
     * spotlight (the wallet only); one already running answers its own end
     * and kind. None left: the packs of that item, when they are sold
     * ([PaywallLauncher]). A spotlight reads the entitlements again: the
     * wallet's count is what the choice says next time.
     */
    fun start(kind: BoostKind) {
        local.update { if (it.sheet == DeckSheet.BoostChoice) it.copy(sheet = null) else it }
        val spotlight = kind == BoostKind.Spotlight
        viewModelScope.launch {
            try {
                val started = if (spotlight) services.spotlight() else services.boost()
                entitlements.patch { it.copy(boostEndsAt = started.endsAt, boostKind = started.kind) }
                notice(if (started.kind == BoostKind.Spotlight) DeckNotice.SpotlightStarted else DeckNotice.BoostStarted, started.endsAt)
                if (spotlight) entitlements.refresh()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                when {
                    e is ApiError.Http && e.code == ProblemCodes.QUOTA_EXCEEDED && e.problem.canBuy == true ->
                        paywall.packs(if (spotlight) WalletItem.Spotlight else WalletItem.Boost, PaywallEntry.BOOSTS)
                    e is ApiError.Network -> notice(DeckNotice.Offline)
                    e is ApiError.Http && e.code == ProblemCodes.NOT_SHOWN -> notice(DeckNotice.BoostNotShown)
                    e is ApiError.Http && e.code == ProblemCodes.QUOTA_EXCEEDED -> notice(if (spotlight) DeckNotice.SpotlightNone else DeckNotice.BoostNone)
                    // Not started for a reason of the server's: what it took is given back, so nothing says "none left".
                    else -> notice(DeckNotice.BoostFailed)
                }
            }
        }
    }

    /**
     * Reports [card] from their profile, or one of their photos with [photoId]
     * (with [block], blocks them too): the
     * profile closes and they leave the deck once the server has it. A report
     * alone hides nobody on the server, so it also passes them: the pass
     * keeps them out of later pages, and a rewind does not bring them back.
     */
    fun report(card: ProfileCard, reason: ReportReason, details: String?, block: Boolean, photoId: Id? = null) {
        safety(card, DeckNotice.Reported, pass = !block) {
            services.report(profileReport(card.id, reason, details, block, photoId))
        }
    }

    /** Blocks [card] from their profile: the profile closes and they leave the deck. */
    fun block(card: ProfileCard) {
        safety(card, DeckNotice.Blocked) { services.block(card.id) }
    }

    /**
     * A failure leaves the profile open: its notice is drawn over the profile
     * ([DeckUiState.message] while [DeckUiState.details] is up).
     */
    private fun safety(card: ProfileCard, done: DeckNotice, pass: Boolean = false, call: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                call()
                local.update { if (it.details?.id == card.id) it.copy(details = null) else it }
                deck.drop(card, pass = pass)
                notice(done, name = card.name)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                notice(if (e is ApiError.Network) DeckNotice.Offline else DeckNotice.SafetyFailed)
            }
        }
    }

    /** Snooze off, from the snoozed state. */
    fun wakeUp() {
        viewModelScope.launch {
            try {
                services.updateSettings(SettingsPatch(snoozed = false))
                deck.retry()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                notice(if (e is ApiError.Network) DeckNotice.Offline else DeckNotice.SnoozeFailed)
            }
        }
    }

    private suspend fun handle(outcome: LikeOutcome) {
        when (outcome) {
            LikeOutcome.Sent -> Unit
            is LikeOutcome.Matched -> {
                // At once, with this account's photo as soon as it is known. Read again while the
                // known one is not an approved server copy: one in review, or still processing, may be by now.
                local.update { it.copy(match = MatchUi(outcome.card, outcome.conversation?.id, it.myPhoto)) }
                if (!local.value.myPhoto.isFinal) {
                    loadMeNow()
                    local.update { l -> l.copy(match = l.match?.takeIf { it.card.id == outcome.card.id }?.copy(myPhoto = l.myPhoto) ?: l.match) }
                }
            }
            is LikeOutcome.OutOfQuota -> local.update { it.copy(sheet = DeckSheet.OutOfQuota(outcome.action, outcome.resetsAt)) }
            LikeOutcome.Kept, LikeOutcome.Offline -> notice(DeckNotice.LikeOffline)
            LikeOutcome.RateLimited -> notice(DeckNotice.RateLimited)
            LikeOutcome.CommentRefused, LikeOutcome.Failed -> notice(DeckNotice.LikeFailed)
        }
    }

    private fun notice(notice: DeckNotice, at: Instant? = null, name: String? = null) {
        local.update { it.copy(message = DeckMessage(notice, ++messageIds, at, name)) }
    }

    private fun loadMe() {
        if (local.value.preferences != null) return
        viewModelScope.launch { loadMeNow() }
    }

    private suspend fun loadMeNow() {
        try {
            val me = services.me()
            local.update {
                it.copy(
                    preferences = me.preferences ?: it.preferences,
                    myPhoto = me.profile?.photos?.let { photos -> ownMatchPhoto(photos, services::ownPhotoFile) } ?: it.myPhoto,
                    photoWait = me.profile?.photos?.photoWait(),
                    country = me.location?.country ?: it.country,
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            // The screen works without it: generic labels, no own photo in the match moment.
        }
    }
}

/** How the end of the deck widens the filters: one step at a time, within the server's bounds. */
object Widening {
    const val MIN_DISTANCE_KM = 2
    const val MAX_DISTANCE_KM = 300
    const val MIN_AGE = 18
    const val MAX_AGE = 99
    const val AGE_STEP = 3

    /** Twice as far (at least 20 km more), up to [MAX_DISTANCE_KM]; past that, the whole country. */
    fun distance(prefs: DiscoveryPreferences): PreferencesPatch =
        if (prefs.maxDistanceKm >= MAX_DISTANCE_KM) {
            PreferencesPatch(wholeCountry = true)
        } else {
            PreferencesPatch(maxDistanceKm = nextDistance(prefs.maxDistanceKm))
        }

    fun nextDistance(km: Int): Int = maxOf(km * 2, km + 20).coerceAtMost(MAX_DISTANCE_KM)

    /** Whether widening the distance now means "the whole country". */
    fun widensToCountry(prefs: DiscoveryPreferences): Boolean = prefs.maxDistanceKm >= MAX_DISTANCE_KM

    fun age(prefs: DiscoveryPreferences): PreferencesPatch {
        val (min, max) = nextAges(prefs)
        return PreferencesPatch(ageMin = min, ageMax = max)
    }

    fun nextAges(prefs: DiscoveryPreferences): Pair<Int, Int> =
        (prefs.ageMin - AGE_STEP).coerceAtLeast(MIN_AGE) to (prefs.ageMax + AGE_STEP).coerceAtMost(MAX_AGE)

    /** Nothing left to widen: the whole country and every age already. */
    fun ageIsWidest(prefs: DiscoveryPreferences): Boolean = prefs.ageMin <= MIN_AGE && prefs.ageMax >= MAX_AGE
}
