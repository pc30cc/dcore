package app.core.feature.social

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.common.Clock
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Id
import app.core.model.MyPlans
import app.core.model.NewPlanBody
import app.core.model.PlanLimits
import app.core.model.PlanRequest
import app.core.model.PlanRequestStatus
import app.core.model.PlanStatus
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.model.SocialPlan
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
import java.time.Duration
import java.time.Instant

/** The asks to join one of this account's plans, as its host reads them. */
data class PlanRequestsState(
    val planId: Id,
    val requests: List<PlanRequest> = emptyList(),
    val status: LoadStatus = LoadStatus.Loading,
)

/** A plan text the server refused for contact details: shown under its field until it is edited. */
enum class PlanField { Title, Note, Message }

data class PlanRefusal(val field: PlanField, val planId: Id? = null)

data class PlansUiState(
    val purpose: Int? = null,
    val plans: List<SocialPlan> = emptyList(),
    val status: LoadStatus = LoadStatus.Idle,
    val nextCursor: String? = null,
    val loadingMore: Boolean = false,
    val mine: MyPlans? = null,
    val mineStatus: LoadStatus = LoadStatus.Idle,
    val requests: PlanRequestsState? = null,
    /** Plans being asked to join, withdrawn from or cancelled. */
    val busy: Set<Id> = emptySet(),
    /** Asks being answered (`planId:user`). */
    val deciding: Set<String> = emptySet(),
    val posting: Boolean = false,
    val notice: SocialNotice? = null,
    /** Shown in the sheet (a snackbar would sit under it); see [PlanRefusal]. */
    val refused: PlanRefusal? = null,
)

/**
 * Social plans: others' plans near this account (soonest first, by purpose),
 * this account's own (hosting) and those it asked to join, posting one, and
 * the host's answers. An accepted ask opens the conversation ([chats]).
 */
class SocialPlansModel(private val api: ServerApi, private val clock: Clock) : ViewModel() {
    private val _state = MutableStateFlow(PlansUiState())
    val state: StateFlow<PlansUiState> = _state.asStateFlow()

    private val _chats = Channel<Id>(Channel.BUFFERED)

    /** Conversations an accepted ask opened: the screen opens the thread. */
    val chats: Flow<Id> = _chats.receiveAsFlow()

    private var listJob: Job? = null

    fun choosePurpose(purpose: Int?) {
        if (_state.value.purpose == purpose && _state.value.status != LoadStatus.Idle) return
        _state.update { it.copy(purpose = purpose) }
        refresh()
    }

    fun refresh() {
        listJob?.cancel()
        _state.update { it.copy(status = LoadStatus.Loading, plans = emptyList(), nextCursor = null, loadingMore = false) }
        listJob = viewModelScope.launch {
            val purpose = _state.value.purpose
            repeat(BUILD_TRIES) { attempt ->
                val page = try {
                    api.socialPlans(purpose, null)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (failure: Exception) {
                    _state.update { it.copy(status = if (failure is ApiError.Network) LoadStatus.Offline else LoadStatus.Failed) }
                    return@launch
                }
                if (!page.building) {
                    _state.update { it.copy(plans = page.plans, status = LoadStatus.Ready, nextCursor = page.nextCursor) }
                    return@launch
                }
                if (attempt < BUILD_TRIES - 1) delay(SocialModel.BUILD_WAIT_MS)
            }
            _state.update { it.copy(status = LoadStatus.Failed) }
        }
    }

    fun more() {
        val current = _state.value
        val cursor = current.nextCursor ?: return
        if (current.loadingMore) return
        _state.update { it.copy(loadingMore = true) }
        viewModelScope.launch {
            val page = runCatchingUnlessCancelled { api.socialPlans(current.purpose, cursor) }.getOrNull()
            _state.update { state ->
                if (state.purpose != current.purpose) return@update state
                if (page == null) return@update state.copy(loadingMore = false)
                val known = state.plans.mapTo(HashSet()) { it.id }
                state.copy(plans = state.plans + page.plans.filterNot { it.id in known }, nextCursor = page.nextCursor, loadingMore = false)
            }
        }
    }

    fun loadMine() {
        _state.update { it.copy(mineStatus = if (it.mine == null) LoadStatus.Loading else it.mineStatus) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.myPlans() }
                .onSuccess { mine -> _state.update { it.copy(mine = mine, mineStatus = LoadStatus.Ready) } }
                .onFailure { _state.update { it.copy(mineStatus = if (it.mine == null) LoadStatus.Failed else LoadStatus.Ready) } }
        }
    }

    /** Posts a plan; true when it was taken. */
    fun post(purpose: Int, title: String, note: String, startsAt: Instant, capacity: Int, done: (Boolean) -> Unit = {}) {
        if (_state.value.posting) return
        val body = NewPlanBody(
            purpose = purpose,
            title = title.replace('\n', ' ').trim().take(PlanLimits.TITLE_MAX),
            note = note.trim().take(PlanLimits.NOTE_MAX).takeIf { it.isNotEmpty() },
            startsAt = startsAt,
            capacity = capacity.coerceIn(1, PlanLimits.CAPACITY_MAX),
        )
        if (body.title.isEmpty() || !startsInTime(startsAt)) {
            _state.update { it.copy(notice = SocialNotice.PlanTime) }
            done(false)
            return
        }
        _state.update { it.copy(posting = true, refused = null) }
        viewModelScope.launch {
            val posted = runCatchingUnlessCancelled { api.createPlan(body) }
            posted.onSuccess { plan ->
                _state.update { state ->
                    val mine = state.mine ?: MyPlans()
                    state.copy(
                        posting = false,
                        mine = mine.copy(hosting = (mine.hosting + plan).sortedBy { it.startsAt }),
                        notice = SocialNotice.PlanPosted,
                    )
                }
            }
            posted.onFailure { failure ->
                if (failure.refusesContact()) {
                    val field = if (failure.pointerName() == "note") PlanField.Note else PlanField.Title
                    _state.update { it.copy(posting = false, refused = PlanRefusal(field)) }
                    done(false)
                    return@launch
                }
                val notice = when {
                    failure.code() == SocialModel.LINE_REJECTED -> SocialNotice.LineRejected
                    failure.isTooMany() -> SocialNotice.PlansUsedUp
                    failure.code() == ProblemCodes.FIELD_INVALID -> SocialNotice.PlanTime
                    failure is ApiError.Network -> SocialNotice.Offline
                    else -> SocialNotice.Failed
                }
                _state.update { it.copy(posting = false, notice = notice) }
            }
            done(posted.isSuccess)
        }
    }

    /** Cancels this account's [plan]: those going are told by the server. */
    fun cancel(plan: SocialPlan) {
        if (plan.id in _state.value.busy) return
        _state.update { it.copy(busy = it.busy + plan.id) }
        viewModelScope.launch {
            val done = runCatchingUnlessCancelled { api.cancelPlan(plan.id) }
            _state.update { state ->
                val next = state.copy(busy = state.busy - plan.id, requests = state.requests?.takeUnless { it.planId == plan.id })
                if (done.isSuccess) next.replace(plan.copy(status = PlanStatus.Cancelled, pending = 0)).copy(notice = SocialNotice.PlanCancelled)
                else next.copy(notice = done.exceptionOrNull().offlineOr())
            }
        }
    }

    /** Asks to join [plan], with an optional [message] for its host. */
    fun ask(plan: SocialPlan, message: String) {
        if (plan.id in _state.value.busy || !plan.canAsk) return
        _state.update { it.copy(busy = it.busy + plan.id, refused = null) }
        val text = message.trim().take(PlanLimits.MESSAGE_MAX).takeIf { it.isNotEmpty() }
        viewModelScope.launch {
            val asked = runCatchingUnlessCancelled { api.requestPlan(plan.id, text) }
            asked.onSuccess {
                _state.update { state ->
                    val pending = plan.copy(myRequest = PlanRequestStatus.Pending)
                    val mine = state.mine
                    state.copy(
                        busy = state.busy - plan.id,
                        notice = SocialNotice.PlanAsked,
                        mine = mine?.copy(joined = (mine.joined.filterNot { it.id == plan.id } + pending).sortedBy { it.startsAt }),
                    ).replace(pending)
                }
            }
            asked.onFailure { failure ->
                _state.update { state ->
                    val next = state.copy(busy = state.busy - plan.id)
                    when {
                        failure.refusesContact() -> next.copy(refused = PlanRefusal(PlanField.Message, plan.id))
                        failure.code() == ProblemCodes.PLAN_FULL ->
                            next.replace(plan.copy(status = PlanStatus.Full, going = plan.capacity)).copy(notice = SocialNotice.PlanFull)
                        failure.code() == ProblemCodes.ALREADY_REQUESTED -> next.replace(plan.copy(myRequest = PlanRequestStatus.Pending))
                        failure.code() == ProblemCodes.NOT_FOUND -> next.copy(plans = next.plans.filterNot { it.id == plan.id }, notice = SocialNotice.PlanGone)
                        failure.isTooMany() -> next.copy(notice = SocialNotice.PlanAsksUsedUp)
                        else -> next.copy(notice = failure.offlineOr())
                    }
                }
            }
        }
    }

    /** Takes back this account's waiting ask to join [plan]. */
    fun withdraw(plan: SocialPlan) {
        if (plan.id in _state.value.busy || !plan.canWithdraw) return
        _state.update { it.copy(busy = it.busy + plan.id) }
        viewModelScope.launch {
            val done = runCatchingUnlessCancelled { api.withdrawPlanRequest(plan.id) }
            _state.update { state ->
                val next = state.copy(busy = state.busy - plan.id)
                if (done.isSuccess) {
                    val mine = next.mine
                    next.replace(plan.copy(myRequest = null))
                        .copy(mine = mine?.copy(joined = mine.joined.filterNot { it.id == plan.id }))
                } else {
                    next.copy(notice = done.exceptionOrNull().offlineOr())
                }
            }
        }
    }

    /** Opens the asks to join this account's [plan]. */
    fun openRequests(plan: SocialPlan) {
        _state.update { it.copy(requests = PlanRequestsState(plan.id)) }
        viewModelScope.launch {
            val read = runCatchingUnlessCancelled { api.planRequests(plan.id) }
            _state.update { state ->
                if (state.requests?.planId != plan.id) return@update state
                state.copy(
                    requests = read.fold(
                        { PlanRequestsState(plan.id, it.requests.sortedWith(PENDING_FIRST), LoadStatus.Ready) },
                        { PlanRequestsState(plan.id, status = LoadStatus.Failed) },
                    ),
                )
            }
        }
    }

    fun closeRequests() = _state.update { it.copy(requests = null) }

    /** Accepts or declines [user]'s ask to join [plan]; an accept opens their conversation. */
    fun decide(plan: SocialPlan, user: PublicUid, accept: Boolean) {
        val key = "${plan.id}:$user"
        if (key in _state.value.deciding) return
        _state.update { it.copy(deciding = it.deciding + key) }
        viewModelScope.launch {
            val answer = runCatchingUnlessCancelled { api.decidePlanRequest(plan.id, user, accept) }
            answer.onSuccess { result ->
                _state.update { state ->
                    val current = state.find(plan.id) ?: plan
                    val going = if (accept) (current.going + 1).coerceAtMost(current.capacity) else current.going
                    val updated = current.copy(
                        going = going,
                        pending = ((current.pending ?: 1) - 1).coerceAtLeast(0),
                        status = if (going >= current.capacity) PlanStatus.Full else current.status,
                    )
                    state.copy(
                        deciding = state.deciding - key,
                        requests = state.requests?.let { open ->
                            if (open.planId != plan.id) {
                                open
                            } else {
                                val status = if (accept) PlanRequestStatus.Accepted else PlanRequestStatus.Declined
                                open.copy(requests = open.requests.map { if (it.user.id == user) it.copy(status = status) else it }.sortedWith(PENDING_FIRST))
                            }
                        },
                    ).replace(updated)
                }
                result.chat?.let { _chats.send(it.conversationId) }
            }
            answer.onFailure { failure ->
                _state.update { state ->
                    val next = state.copy(deciding = state.deciding - key)
                    if (failure.code() == ProblemCodes.PLAN_FULL) {
                        next.replace((state.find(plan.id) ?: plan).copy(status = PlanStatus.Full)).copy(notice = SocialNotice.PlanFull)
                    } else {
                        next.copy(notice = failure.offlineOr())
                    }
                }
            }
        }
    }

    /** A blocked or reported host's plans leave the list. */
    fun removeHost(id: PublicUid) = _state.update { state -> state.copy(plans = state.plans.filterNot { it.host.id == id }) }

    fun noticeShown() = _state.update { it.copy(notice = null) }

    /** Whether a plan may start at [at]: from [PlanLimits.LEAD_MINUTES] to [PlanLimits.DAYS_AHEAD] days from now. */
    fun startsInTime(at: Instant): Boolean {
        val now = clock.now()
        return !at.isBefore(now.plus(Duration.ofMinutes(PlanLimits.LEAD_MINUTES))) && !at.isAfter(now.plus(Duration.ofDays(PlanLimits.DAYS_AHEAD.toLong())))
    }

    private fun PlansUiState.find(id: Id): SocialPlan? =
        plans.firstOrNull { it.id == id } ?: mine?.hosting?.firstOrNull { it.id == id } ?: mine?.joined?.firstOrNull { it.id == id }

    /** [plan] in place of the plan with its id, wherever it is listed. */
    private fun PlansUiState.replace(plan: SocialPlan): PlansUiState = copy(
        plans = plans.map { if (it.id == plan.id) plan else it },
        mine = mine?.let { m ->
            m.copy(
                hosting = m.hosting.map { if (it.id == plan.id) plan else it },
                joined = m.joined.map { if (it.id == plan.id) plan else it },
            )
        },
    )

    /** The text in [PlansUiState.refused] was edited, or its sheet closed. */
    fun clearRefusal() {
        if (_state.value.refused != null) _state.update { it.copy(refused = null) }
    }

    private fun Throwable.code(): String? = (this as? ApiError.Http)?.problem?.code

    private fun Throwable.refusesContact(): Boolean =
        (this as? ApiError.Http)?.problem?.let { it.code == SocialModel.LINE_REJECTED && it.refusesContact } == true

    /** The refused field's name: `/note` gives `note`. */
    private fun Throwable.pointerName(): String? =
        (this as? ApiError.Http)?.problem?.refusedPointer?.trim('/')?.substringAfterLast('/')?.takeIf { it.isNotEmpty() }

    private fun Throwable.isTooMany(): Boolean = this is ApiError.Http && status == 429

    private fun Throwable?.offlineOr(): SocialNotice = if (this is ApiError.Network) SocialNotice.Offline else SocialNotice.Failed

    private companion object {
        const val BUILD_TRIES = SocialModel.BUILD_TRIES
        val PENDING_FIRST: Comparator<PlanRequest> = compareBy<PlanRequest> { it.status != PlanRequestStatus.Pending }.thenByDescending { it.createdAt }
    }
}
