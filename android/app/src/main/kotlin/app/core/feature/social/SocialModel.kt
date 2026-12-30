package app.core.feature.social

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Id
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.model.ReportRequest
import app.core.model.SocialCard
import app.core.model.SocialLimits
import app.core.model.SocialMap
import app.core.model.SocialMapCell
import app.core.model.SocialPeoplePage
import app.core.model.SocialProfile
import app.core.model.SocialProfileBody
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant

/** Where a list of people comes from: near this account, one cell of the map, or the people who waved. */
sealed interface SocialList {
    data object Nearby : SocialList

    data class Cell(val cell: SocialMapCell) : SocialList

    data object Waves : SocialList
}

/** A list's first page: not asked yet, on its way, read, or not read (no connection, or another failure). */
enum class LoadStatus { Idle, Loading, Ready, Offline, Failed }

data class PeopleState(
    val list: SocialList = SocialList.Nearby,
    val cards: List<SocialCard> = emptyList(),
    val status: LoadStatus = LoadStatus.Idle,
    val nextCursor: String? = null,
    val loadingMore: Boolean = false,
    /** The page after these did not come; the end of the list offers to ask again. */
    val moreFailed: Boolean = false,
    /** Read again while the people stay where they are (a pull). */
    val refreshing: Boolean = false,
)

/** Something to say once (a snackbar line). */
enum class SocialNotice {
    /** [LineContact]: refused for contact details; [LineRejected]: refused by the text check. */
    LineRejected, LineContact, Closed, Offline, WavesUsedUp, Failed, Waved, PersonGone, Reported, ReportedAndBlocked, Blocked,
    PlanPosted, PlanTime, PlansUsedUp, PlanCity, PlanCancelled, PlanAsked, PlanFull, PlanGone, PlanChanged, PlanAsksUsedUp, PlansClosed,
}

data class SocialUiState(
    /** Null until read; `on` false shows the door. */
    val profile: SocialProfile? = null,
    val profileFailed: Boolean = false,
    /** It failed for want of a connection. */
    val profileOffline: Boolean = false,
    val saving: Boolean = false,
    /** The profile written last was taken: its settings close ([SocialModel.savedSeen]). */
    val saved: Boolean = false,
    /** The mode was closed by the panel while this screen was open. */
    val closed: Boolean = false,
    val purpose: Int? = null,
    val map: SocialMap? = null,
    /** Whether the map could be read at all; one that is there stays while the next box is not. */
    val mapStatus: LoadStatus = LoadStatus.Idle,
    val people: PeopleState = PeopleState(),
    /** A cell's people (a sheet over the map). */
    val cellPeople: PeopleState? = null,
    val waves: PeopleState = PeopleState(list = SocialList.Waves),
    val waving: Set<PublicUid> = emptySet(),
    val waved: Set<PublicUid> = emptySet(),
    /** Someone this account just waved back to: the two have met, and their chat waits for that to be seen ([SocialModel.metSeen]). */
    val met: SocialCard? = null,
    /** When the day's waves are there again, once they are used up. */
    val wavesAgain: Instant? = null,
    val notice: SocialNotice? = null,
) {
    /** Whose hand has been waved at, as it looks at once: one that was refused is given back. */
    val saidHello: Set<PublicUid> get() = waved + waving
}

/**
 * Social mode's screen: the account's social profile (the door until it is
 * on), the map's counts for the visible box, the people near or in a cell,
 * the waves received, and waving. A wave back that opens a conversation is
 * handed to [chats].
 */
class SocialModel(private val api: ServerApi) : ViewModel() {
    private val _state = MutableStateFlow(SocialUiState())
    val state: StateFlow<SocialUiState> = _state.asStateFlow()

    private val _chats = Channel<Id>(Channel.BUFFERED)

    /** Conversations opened by a wave back: the screen opens the thread. */
    val chats: Flow<Id> = _chats.receiveAsFlow()

    private var mapJob: Job? = null
    private var peopleJob: Job? = null
    private var cellJob: Job? = null

    /** Whose wave was hidden here: a page the server wrote before it knew does not bring them back. */
    private val hidden = mutableSetOf<PublicUid>()

    fun load() {
        _state.update { it.copy(profileFailed = false) }
        viewModelScope.launch {
            val profile = runCatchingUnlessCancelled { api.socialProfile() }
            profile.onSuccess { read -> _state.update { it.copy(profile = read) } }
            profile.onFailure { failure ->
                _state.update { it.copy(profileFailed = it.profile == null, profileOffline = failure is ApiError.Network).ended(failure.modeEnd()) }
            }
        }
    }

    /** Saves the profile; true when it was taken. */
    fun save(on: Boolean, purposes: List<Int>, line: String, onMap: Boolean, done: (Boolean) -> Unit = {}) {
        if (_state.value.saving) return
        val body = SocialProfileBody(
            on = on,
            purposes = purposes.distinct().take(SocialLimits.PURPOSES_MAX),
            line = line.trim().take(SocialLimits.LINE_MAX).takeIf { it.isNotEmpty() },
            onMap = onMap,
        )
        _state.update { it.copy(saving = true, saved = false) }
        viewModelScope.launch {
            val saved = runCatchingUnlessCancelled { send(body) }
            saved.onSuccess { profile ->
                _state.update { it.copy(saving = false, saved = true, profile = profile, map = if (profile.on && profile.onMap == it.profile?.onMap) it.map else null) }
                if (profile.on) refreshPeople()
            }
            saved.onFailure { failure ->
                val notice = when {
                    failure.refusesContact() -> SocialNotice.LineContact
                    failure.problemCode() == ProblemCodes.LINE_REJECTED -> SocialNotice.LineRejected
                    failure.modeEnd() == ModeEnd.Closed -> SocialNotice.Closed
                    else -> failure.plainNotice()
                }
                _state.update { it.copy(saving = false, notice = notice).ended(failure.modeEnd()) }
            }
            done(saved.isSuccess)
        }
    }

    /** Turned off with a line the rules would not take any more, it goes without the line: nobody is kept in for it. */
    private suspend fun send(body: SocialProfileBody): SocialProfile = try {
        api.updateSocialProfile(body)
    } catch (refused: ApiError.Http) {
        if (body.on || body.line == null || refused.problemCode() != ProblemCodes.LINE_REJECTED) throw refused
        api.updateSocialProfile(body.copy(line = null))
    }

    /** The people nearby (and the open cell's) narrowed to [purpose]; null is everyone. Those nobody has looked at yet are read when somebody does. */
    fun choosePurpose(purpose: Int?) {
        if (_state.value.purpose == purpose) return
        _state.update { it.copy(purpose = purpose) }
        if (_state.value.people.status != LoadStatus.Idle) refreshPeople()
        _state.value.cellPeople?.list?.let { if (it is SocialList.Cell) openCell(it.cell) }
    }

    /** The map moved: its counts for the new box, after it has been still a moment. */
    fun mapMoved(west: Double, south: Double, east: Double, north: Double) {
        mapJob?.cancel()
        _state.update { if (it.map == null) it.copy(mapStatus = LoadStatus.Loading) else it }
        mapJob = viewModelScope.launch {
            delay(MAP_SETTLE_MS)
            runCatchingUnlessCancelled { api.socialMap(west, south, east, north) }
                .onSuccess { map -> _state.update { it.copy(map = map, mapStatus = LoadStatus.Ready) } }
                .onFailure { failure -> _state.update { it.copy(mapStatus = if (it.map == null) failure.failedStatus() else LoadStatus.Ready).ended(failure.modeEnd()) } }
        }
    }

    /** Reads the people nearby from the first; the ones shown stay until then when [keep]. */
    fun refreshPeople(keep: Boolean = false, says: SocialNotice? = null) {
        peopleJob?.cancel()
        val before = _state.value.people
        val stays = keep && before.cards.isNotEmpty()
        _state.update { it.copy(people = if (stays) before.copy(refreshing = true) else PeopleState(SocialList.Nearby, status = LoadStatus.Loading)) }
        peopleJob = viewModelScope.launch {
            val page = firstPage(cell = null)
            _state.update { now ->
                // Not read again: the people that were there stay, and the page says why.
                if (stays && page.status != LoadStatus.Ready) now.copy(people = now.people.copy(refreshing = false), notice = if (now.over) null else page.status.notice()) else now.copy(people = page, notice = says?.takeIf { page.status == LoadStatus.Ready } ?: now.notice)
            }
        }
    }

    fun morePeople() = more({ it.people }, { s, p -> s.copy(people = p) }) { cursor -> api.socialPeople(null, _state.value.purpose, cursor) }

    fun openCell(cell: SocialMapCell) {
        cellJob?.cancel()
        _state.update { it.copy(cellPeople = PeopleState(SocialList.Cell(cell), status = LoadStatus.Loading)) }
        cellJob = viewModelScope.launch {
            val page = firstPage(cell = cell)
            _state.update { state -> if (state.cellPeople?.list == SocialList.Cell(cell)) state.copy(cellPeople = page) else state }
        }
    }

    fun closeCell() {
        cellJob?.cancel()
        _state.update { it.copy(cellPeople = null) }
    }

    fun moreInCell() {
        val cell = (_state.value.cellPeople?.list as? SocialList.Cell)?.cell ?: return
        more({ it.cellPeople ?: PeopleState() }, { s, p -> s.copy(cellPeople = p) }) { cursor -> api.socialPeople(cell.id, _state.value.purpose, cursor) }
    }

    /** Reads who waved from the first; the ones shown stay until then. [pulled] by hand, a failure is said too. */
    fun loadWaves(pulled: Boolean = false) {
        _state.update {
            val shown = it.waves.cards.isNotEmpty()
            it.copy(waves = it.waves.copy(status = if (shown) it.waves.status else LoadStatus.Loading, refreshing = shown && pulled))
        }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.socialWaves(null) }
                .onSuccess { page ->
                    _state.update { state ->
                        val waiting = page.cards.filterNot { it.id in hidden || it.id in state.waved }
                        state.copy(waves = PeopleState(SocialList.Waves, waiting, LoadStatus.Ready, page.nextCursor))
                    }
                }
                .onFailure { failure ->
                    _state.update {
                        val shown = it.waves.cards.isNotEmpty()
                        val read = it.copy(waves = it.waves.copy(status = if (shown) LoadStatus.Ready else failure.failedStatus(), refreshing = false))
                        if (shown && pulled) read.failed(failure) else read.ended(failure.modeEnd())
                    }
                }
        }
    }

    fun moreWaves() = more({ it.waves }, { s, p -> s.copy(waves = p) }) { cursor -> api.socialWaves(cursor) }

    /** Hides [card]'s wave: it leaves the list at once and comes back only if the server refused. */
    fun hideWave(card: SocialCard) {
        hidden += card.id
        _state.update { it.copy(waves = it.waves.copy(cards = it.waves.cards - card)) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.hideWave(card.id) }.onFailure { failure ->
                hidden -= card.id
                _state.update { it.failed(failure) }
                loadWaves()
            }
        }
    }

    /** Waves at [card], once: a second touch while it is on its way, or after it, does nothing. A wave back opens their chat. */
    fun wave(card: SocialCard) {
        val current = _state.value
        if (card.id in current.waving || card.id in current.waved) return
        _state.update { it.copy(waving = it.waving + card.id) }
        viewModelScope.launch {
            val result = runCatchingUnlessCancelled { api.wave(card.id) }
            result.onSuccess { answer ->
                _state.update { state ->
                    state.copy(
                        waving = state.waving - card.id,
                        waved = state.waved + card.id,
                        waves = state.waves.copy(cards = state.waves.cards.filterNot { it.id == card.id }),
                        met = if (answer.chat != null) card else state.met,
                        notice = if (answer.chat == null) SocialNotice.Waved else state.notice,
                    )
                }
                answer.chat?.let { _chats.send(it.conversationId) }
            }
            result.onFailure { failure -> _state.update { it.copy(waving = it.waving - card.id).waveFailed(card, failure) } }
        }
    }

    private fun SocialUiState.waveFailed(card: SocialCard, failure: Throwable): SocialUiState = when {
        failure.problemCode() == ProblemCodes.ALREADY_WAVED -> copy(waved = waved + card.id)
        failure.problemCode() == ProblemCodes.NOT_FOUND -> without(card.id).copy(notice = SocialNotice.PersonGone)
        failure.isTooMany() -> copy(wavesAgain = failure.comesBack(), notice = SocialNotice.WavesUsedUp)
        else -> failed(failure)
    }

    /** What could not be done is said, unless the mode itself is gone: then the page that comes says so. */
    private fun SocialUiState.failed(failure: Throwable): SocialUiState =
        failure.modeEnd()?.let { ended(it) } ?: copy(notice = failure.plainNotice())

    /**
     * Tells the team about [card]. Whoever was reported or blocked leaves
     * every list here, and the rest of the page with [gone], once the server
     * has it: what did not get there is said, and they are still there to
     * try again.
     */
    fun report(card: SocialCard, request: ReportRequest, gone: () -> Unit = {}) =
        partWith(card, if (request.block) SocialNotice.ReportedAndBlocked else SocialNotice.Reported, gone) { api.report(request) }

    fun block(card: SocialCard, gone: () -> Unit = {}) = partWith(card, SocialNotice.Blocked, gone) { api.block(card.id) }

    private fun partWith(card: SocialCard, done: SocialNotice, gone: () -> Unit, send: suspend () -> Unit) {
        viewModelScope.launch {
            // It gets there even if the page is left meanwhile.
            val result = runCatchingUnlessCancelled { withContext(NonCancellable) { send() } }
            result.onSuccess {
                _state.update { it.without(card.id).copy(notice = done) }
                gone()
            }
            result.onFailure { failure -> _state.update { it.failed(failure) } }
        }
    }

    private fun SocialUiState.without(id: PublicUid): SocialUiState {
        fun PeopleState.left() = copy(cards = cards.filterNot { it.id == id })
        return copy(people = people.left(), cellPeople = cellPeople?.left(), waves = waves.left())
    }

    /** The settings closed over what was saved. */
    fun savedSeen() = _state.update { it.copy(saved = false) }

    fun noticeShown() = _state.update { it.copy(notice = null) }

    /** The meeting was seen ([SocialUiState.met]): their chat may open. */
    fun metSeen() = _state.update { it.copy(met = null) }

    /** Another part of the page learned that the mode is not there any more. */
    fun modeEnded(end: ModeEnd) = _state.update { it.ended(end) }

    /**
     * The plans were refused as closed. The panel closes them alone too, with
     * the same answer: the people, read now, tell the two apart, and only
     * where they are still there is it said of the plans.
     */
    fun plansClosed() = refreshPeople(keep = true, says = SocialNotice.PlansClosed)

    private fun SocialUiState.ended(end: ModeEnd?): SocialUiState = when (end) {
        ModeEnd.Off -> copy(profile = profile?.copy(on = false))
        ModeEnd.Closed -> copy(closed = true)
        null -> this
    }

    /** The first page of a list, asking again while the server prepares it. */
    private suspend fun firstPage(cell: SocialMapCell?): PeopleState {
        val list = cell?.let { SocialList.Cell(it) } ?: SocialList.Nearby
        repeat(BUILD_TRIES) { attempt ->
            val page = try {
                api.socialPeople(cell?.id, _state.value.purpose, null)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                _state.update { it.ended(failure.modeEnd()) }
                return PeopleState(list, status = failure.failedStatus())
            }
            if (!page.building) return PeopleState(list, page.cards, LoadStatus.Ready, page.nextCursor)
            if (attempt < BUILD_TRIES - 1) delay(BUILD_WAIT_MS)
        }
        return PeopleState(list, status = LoadStatus.Failed)
    }

    private fun more(
        read: (SocialUiState) -> PeopleState,
        write: (SocialUiState, PeopleState) -> SocialUiState,
        fetch: suspend (String) -> SocialPeoplePage,
    ) {
        val current = read(_state.value)
        val cursor = current.nextCursor ?: return
        if (current.loadingMore) return
        _state.update { write(it, read(it).copy(loadingMore = true, moreFailed = false)) }
        viewModelScope.launch {
            val page = runCatchingUnlessCancelled { fetch(cursor) }.getOrNull()
            _state.update { state ->
                val now = read(state)
                if (now.list != current.list || now.nextCursor != cursor) return@update state
                val known = now.cards.mapTo(HashSet()) { it.id }
                write(
                    state,
                    if (page == null) {
                        now.copy(loadingMore = false, moreFailed = true)
                    } else {
                        now.copy(cards = now.cards + page.cards.filterNot { it.id in known }, nextCursor = page.nextCursor, loadingMore = false)
                    },
                )
            }
        }
    }

    /** The mode is not there any more for this account. */
    private val SocialUiState.over: Boolean get() = closed || profile?.on == false

    private fun LoadStatus.notice(): SocialNotice = if (this == LoadStatus.Offline) SocialNotice.Offline else SocialNotice.Failed

    companion object {
        const val BUILD_TRIES = 5
        const val BUILD_WAIT_MS = 1_200L
        const val MAP_SETTLE_MS = 350L
    }
}
