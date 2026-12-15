package app.core.feature.social

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Id
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.model.SocialCard
import app.core.model.SocialLimits
import app.core.model.SocialMap
import app.core.model.SocialMapCell
import app.core.model.SocialProfile
import app.core.model.SocialProfileBody
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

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
)

/** Something to say once (a snackbar line). */
enum class SocialNotice {
    /** [LineContact]: refused for contact details; [LineRejected]: refused by the text check. */
    LineRejected, LineContact, Closed, Offline, WavesUsedUp, Failed, Waved,
    PlanPosted, PlanTime, PlansUsedUp, PlanCancelled, PlanAsked, PlanFull, PlanGone, PlanAsksUsedUp,
}

data class SocialUiState(
    /** Null until read; `on` false shows the set-up. */
    val profile: SocialProfile? = null,
    val profileFailed: Boolean = false,
    val saving: Boolean = false,
    /** The mode was closed by the panel while this screen was open. */
    val closed: Boolean = false,
    val purpose: Int? = null,
    val map: SocialMap? = null,
    val people: PeopleState = PeopleState(),
    /** A cell's people (a sheet over the map). */
    val cellPeople: PeopleState? = null,
    val waves: PeopleState = PeopleState(list = SocialList.Waves),
    val waving: Set<PublicUid> = emptySet(),
    val waved: Set<PublicUid> = emptySet(),
    val notice: SocialNotice? = null,
)

/**
 * Social mode's screen: the account's social profile (the set-up until it is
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

    fun load() {
        _state.update { it.copy(profileFailed = false) }
        viewModelScope.launch {
            val profile = runCatchingUnlessCancelled { api.socialProfile() }
            profile.onSuccess { read -> _state.update { it.copy(profile = read) } }
            profile.onFailure { failure -> _state.update { it.copy(profileFailed = it.profile == null, closed = failure.isClosed()) } }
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
        _state.update { it.copy(saving = true) }
        viewModelScope.launch {
            val saved = runCatchingUnlessCancelled { api.updateSocialProfile(body) }
            saved.onSuccess { profile ->
                _state.update { it.copy(saving = false, profile = profile, map = if (profile.on && profile.onMap == it.profile?.onMap) it.map else null) }
                if (profile.on) refreshPeople()
            }
            saved.onFailure { failure ->
                val notice = when {
                    failure.refusesContact() -> SocialNotice.LineContact
                    failure.problemCode() == LINE_REJECTED -> SocialNotice.LineRejected
                    failure.isClosed() -> SocialNotice.Closed
                    failure is ApiError.Network -> SocialNotice.Offline
                    else -> SocialNotice.Failed
                }
                _state.update { it.copy(saving = false, notice = notice, closed = it.closed || failure.isClosed()) }
            }
            done(saved.isSuccess)
        }
    }

    fun choosePurpose(purpose: Int?) {
        if (_state.value.purpose == purpose) return
        _state.update { it.copy(purpose = purpose) }
        refreshPeople()
        _state.value.cellPeople?.list?.let { if (it is SocialList.Cell) openCell(it.cell) }
    }

    /** The map moved: its counts for the new box, after it has been still a moment. */
    fun mapMoved(west: Double, south: Double, east: Double, north: Double) {
        mapJob?.cancel()
        mapJob = viewModelScope.launch {
            delay(MAP_SETTLE_MS)
            runCatchingUnlessCancelled { api.socialMap(west, south, east, north) }
                .onSuccess { map -> _state.update { it.copy(map = map) } }
                .onFailure { failure -> if (failure.isOff()) markOff() }
        }
    }

    fun refreshPeople() {
        peopleJob?.cancel()
        _state.update { it.copy(people = PeopleState(SocialList.Nearby, status = LoadStatus.Loading)) }
        peopleJob = viewModelScope.launch {
            val page = firstPage(cell = null)
            _state.update { it.copy(people = page) }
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

    fun loadWaves() {
        _state.update { it.copy(waves = it.waves.copy(status = if (it.waves.cards.isEmpty()) LoadStatus.Loading else it.waves.status)) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.socialWaves(null) }
                .onSuccess { page -> _state.update { it.copy(waves = PeopleState(SocialList.Waves, page.cards, LoadStatus.Ready, page.nextCursor)) } }
                .onFailure { failure -> _state.update { it.copy(waves = it.waves.copy(status = if (it.waves.cards.isEmpty()) failure.failedStatus() else LoadStatus.Ready)) } }
        }
    }

    fun moreWaves() = more({ it.waves }, { s, p -> s.copy(waves = p) }) { cursor -> api.socialWaves(cursor) }

    /** Hides [card]'s wave: it leaves the list at once and comes back only if the server refused. */
    fun hideWave(card: SocialCard) {
        _state.update { it.copy(waves = it.waves.copy(cards = it.waves.cards - card)) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.hideWave(card.id) }.onFailure {
                _state.update { it.copy(notice = SocialNotice.Failed) }
                loadWaves()
            }
        }
    }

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
                        notice = if (answer.chat == null) SocialNotice.Waved else state.notice,
                    )
                }
                answer.chat?.let { _chats.send(it.conversationId) }
            }
            result.onFailure { failure ->
                val code = failure.problemCode()
                _state.update { state ->
                    when {
                        code == ALREADY_WAVED -> state.copy(waving = state.waving - card.id, waved = state.waved + card.id)
                        code == ProblemCodes.NOT_FOUND -> state.copy(
                            waving = state.waving - card.id,
                            people = state.people.copy(cards = state.people.cards.filterNot { it.id == card.id }),
                            cellPeople = state.cellPeople?.let { p -> p.copy(cards = p.cards.filterNot { it.id == card.id }) },
                        )
                        failure is ApiError.Http && failure.status == 429 -> state.copy(waving = state.waving - card.id, notice = SocialNotice.WavesUsedUp)
                        failure.isOff() -> state.copy(waving = state.waving - card.id, profile = state.profile?.copy(on = false))
                        failure is ApiError.Network -> state.copy(waving = state.waving - card.id, notice = SocialNotice.Offline)
                        else -> state.copy(waving = state.waving - card.id, notice = SocialNotice.Failed)
                    }
                }
            }
        }
    }

    /** A blocked or reported person leaves every list here. */
    fun removePerson(id: PublicUid) {
        _state.update { state ->
            state.copy(
                people = state.people.copy(cards = state.people.cards.filterNot { it.id == id }),
                cellPeople = state.cellPeople?.let { p -> p.copy(cards = p.cards.filterNot { it.id == id }) },
                waves = state.waves.copy(cards = state.waves.cards.filterNot { it.id == id }),
            )
        }
    }

    fun noticeShown() = _state.update { it.copy(notice = null) }

    /** The first page of a list, asking again while the server prepares it. */
    private suspend fun firstPage(cell: SocialMapCell?): PeopleState {
        val list = cell?.let { SocialList.Cell(it) } ?: SocialList.Nearby
        repeat(BUILD_TRIES) { attempt ->
            val page = try {
                api.socialPeople(cell?.id, _state.value.purpose, null)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (failure.isOff()) markOff()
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
        fetch: suspend (String) -> app.core.model.SocialPeoplePage,
    ) {
        val current = read(_state.value)
        val cursor = current.nextCursor ?: return
        if (current.loadingMore) return
        _state.update { write(it, read(it).copy(loadingMore = true)) }
        viewModelScope.launch {
            val page = runCatchingUnlessCancelled { fetch(cursor) }.getOrNull()
            _state.update { state ->
                val now = read(state)
                if (now.list != current.list) return@update state
                val known = now.cards.mapTo(HashSet()) { it.id }
                write(
                    state,
                    if (page == null) {
                        now.copy(loadingMore = false)
                    } else {
                        now.copy(cards = now.cards + page.cards.filterNot { it.id in known }, nextCursor = page.nextCursor, loadingMore = false)
                    },
                )
            }
        }
    }

    private fun markOff() = _state.update { it.copy(profile = it.profile?.copy(on = false)) }

    private fun Throwable.problemCode(): String? = (this as? ApiError.Http)?.problem?.code

    private fun Throwable.refusesContact(): Boolean = (this as? ApiError.Http)?.problem?.let { it.code == LINE_REJECTED && it.refusesContact } == true

    /** How a list that could not be read says so: offline when there was no connection, else failed. */
    private fun Throwable.failedStatus(): LoadStatus = if (this is ApiError.Network) LoadStatus.Offline else LoadStatus.Failed

    private fun Throwable.isOff(): Boolean = this is ApiError.Http && status == 409 && problem.code == SOCIAL_OFF

    private fun Throwable.isClosed(): Boolean = this is ApiError.Http && status == 409 && problem.code == SOCIAL_DISABLED

    companion object {
        const val SOCIAL_OFF = ProblemCodes.SOCIAL_OFF
        const val SOCIAL_DISABLED = ProblemCodes.SOCIAL_DISABLED
        const val ALREADY_WAVED = ProblemCodes.ALREADY_WAVED
        const val LINE_REJECTED = ProblemCodes.LINE_REJECTED
        const val BUILD_TRIES = 5
        const val BUILD_WAIT_MS = 1_200L
        const val MAP_SETTLE_MS = 350L
    }
}
