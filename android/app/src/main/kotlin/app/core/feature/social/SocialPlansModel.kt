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
    /** The page after these did not come; the end of the list offers to ask again. */
    val moreFailed: Boolean = false,
    /** Read again while the plans stay where they are (a pull). */
    val refreshing: Boolean = false,
    val mine: MyPlans? = null,
    val mineStatus: LoadStatus = LoadStatus.Idle,
    val requests: PlanRequestsState? = null,
    /** Plans being asked to join, withdrawn from or cancelled. */
    val busy: Set<Id> = emptySet(),
    /** Asks being answered (`planId:user`). */
    val deciding: Set<String> = emptySet(),
    val posting: Boolean = false,
    /** The plan written last was taken: its sheet leaves and begins anew ([SocialPlansModel.postSeen]). */
    val posted: Boolean = false,
    /** When the day's asks are there again, once they are used up. */
    val asksAgain: Instant? = null,
    val notice: SocialNotice? = null,
    /** Shown in the sheet (a snackbar would sit under it); see [PlanRefusal]. */
    val refused: PlanRefusal? = null,
    /** An answer said that the mode itself is not there any more; the page takes it from here ([SocialPlansModel.endSeen]). */
    val ended: ModeEnd? = null,
    /** The plans are closed; whether the rest of the mode is too, the page asks itself. */
    val closed: Boolean = false,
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
    private var mineJob: Job? = null

    /** How many times something was changed from here: a read that began before the last of them is already old ([current]). */
    private var changes = 0

    /** Posted, and no answer came: it may be there all the same. */
    private var unsure: NewPlanBody? = null

    fun choosePurpose(purpose: Int?) {
        if (_state.value.purpose == purpose && _state.value.status != LoadStatus.Idle) return
        _state.update { it.copy(purpose = purpose) }
        refresh()
    }

    /** Reads the plans from the first; the ones shown stay until then when [keep]. */
    fun refresh(keep: Boolean = false) {
        listJob?.cancel()
        val stays = keep && _state.value.plans.isNotEmpty()
        _state.update {
            if (stays) it.copy(refreshing = true) else it.copy(status = LoadStatus.Loading, plans = emptyList(), nextCursor = null, loadingMore = false, moreFailed = false, refreshing = false)
        }
        listJob = viewModelScope.launch {
            val failed = readFirst()
            if (failed != null) {
                _state.update { state ->
                    when {
                        !stays -> state.copy(status = failed)
                        state.ended != null -> state.copy(refreshing = false)
                        // Not read again: the plans that were there stay, and the page says why.
                        else -> state.copy(refreshing = false, notice = if (failed == LoadStatus.Offline) SocialNotice.Offline else SocialNotice.Failed)
                    }
                }
            }
        }
    }

    /** The first page into the state, asking again while the server prepares it; what it was not read for otherwise. */
    private suspend fun readFirst(): LoadStatus? {
        val purpose = _state.value.purpose
        repeat(BUILD_TRIES) { attempt ->
            val page = try {
                current { api.socialPlans(purpose, null) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                _state.update { it.ending(failure) }
                return failure.failedStatus()
            }
            if (!page.building) {
                _state.update { it.copy(plans = page.plans, status = LoadStatus.Ready, nextCursor = page.nextCursor, loadingMore = false, moreFailed = false, refreshing = false) }
                return null
            }
            if (attempt < BUILD_TRIES - 1) delay(SocialModel.BUILD_WAIT_MS)
        }
        return LoadStatus.Failed
    }

    fun more() {
        val current = _state.value
        val cursor = current.nextCursor ?: return
        if (current.loadingMore) return
        _state.update { it.copy(loadingMore = true, moreFailed = false) }
        viewModelScope.launch {
            val page = runCatchingUnlessCancelled { api.socialPlans(current.purpose, cursor) }.getOrNull()
            _state.update { state ->
                if (state.purpose != current.purpose || state.nextCursor != cursor) return@update state
                if (page == null) return@update state.copy(loadingMore = false, moreFailed = true)
                val known = state.plans.mapTo(HashSet()) { it.id }
                state.copy(plans = state.plans + page.plans.filterNot { it.id in known }, nextCursor = page.nextCursor, loadingMore = false)
            }
        }
    }

    fun loadMine() {
        _state.update { it.copy(mineStatus = if (it.mine == null) LoadStatus.Loading else it.mineStatus) }
        mineJob?.cancel()
        mineJob = viewModelScope.launch {
            runCatchingUnlessCancelled { current { api.myPlans() } }
                .onSuccess { mine -> _state.update { it.copy(mine = mine, mineStatus = LoadStatus.Ready).answeredSince(mine) } }
                .onFailure { failure -> _state.update { it.copy(mineStatus = if (it.mine == null) failure.failedStatus() else LoadStatus.Ready).ending(failure) } }
        }
    }

    /** What [read] answers, asked once more where something was changed from here while it was on its way. */
    private suspend fun <T> current(read: suspend () -> T): T {
        val before = changes
        val answer = read()
        return if (changes == before) answer else read()
    }

    /**
     * Posts a plan; true when it was taken. The server would take the same
     * one twice, so after an answer that was lost it is looked for among the
     * own plans before it is sent again.
     */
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
        _state.update { it.copy(posting = true, posted = false, refused = null) }
        viewModelScope.launch {
            val posted = runCatchingUnlessCancelled { thereAlready(body) ?: api.createPlan(body) }
            unsure = body.takeIf { posted.exceptionOrNull()?.leavesUnsure() == true || (posted.isFailure && unsure == body) }
            posted.onSuccess { plan ->
                changes++
                _state.update { state ->
                    val mine = state.mine ?: MyPlans()
                    state.copy(
                        posting = false,
                        posted = true,
                        mine = mine.copy(hosting = (mine.hosting.filterNot { it.id == plan.id } + plan).sortedBy { it.startsAt }),
                        notice = SocialNotice.PlanPosted,
                    )
                }
            }
            posted.onFailure { failure -> _state.update { it.copy(posting = false).postFailed(failure) } }
            done(posted.isSuccess)
        }
    }

    /** [body]'s own plan where the server has it already: known here, or read again when its answer was lost. */
    private suspend fun thereAlready(body: NewPlanBody): SocialPlan? {
        fun MyPlans.same() = hosting.firstOrNull { it.status != PlanStatus.Cancelled && it.purpose == body.purpose && it.title == body.title && it.startsAt == body.startsAt }
        return _state.value.mine?.same() ?: if (unsure == body) api.myPlans().same() else null
    }

    /** No answer, or one the server gives after it may have done what it was asked. */
    private fun Throwable.leavesUnsure(): Boolean = this !is ApiError.Http || status >= 500

    /** The posted plan's sheet is gone. */
    fun postSeen() = _state.update { it.copy(posted = false) }

    private fun PlansUiState.postFailed(failure: Throwable): PlansUiState {
        if (failure.modeEnd() != null) return ending(failure)
        if (failure.refusesContact()) return copy(refused = PlanRefusal(if (failure.refusedField() == "note") PlanField.Note else PlanField.Title))
        return copy(
            notice = when {
                failure.problemCode() == ProblemCodes.LINE_REJECTED -> SocialNotice.LineRejected
                failure.problemCode() == ProblemCodes.LOCATION_REQUIRED -> SocialNotice.PlanCity
                failure.isTooMany() -> SocialNotice.PlansUsedUp
                failure.problemCode() == ProblemCodes.FIELD_INVALID -> SocialNotice.PlanTime
                else -> failure.plainNotice()
            },
        )
    }

    /** Cancels this account's [plan]: those going are told by the server. */
    fun cancel(plan: SocialPlan) {
        if (plan.id in _state.value.busy) return
        _state.update { it.copy(busy = it.busy + plan.id) }
        viewModelScope.launch {
            val done = runCatchingUnlessCancelled { api.cancelPlan(plan.id) }
            if (done.isSuccess) changes++
            _state.update { state ->
                val next = state.copy(busy = state.busy - plan.id, requests = state.requests?.takeUnless { it.planId == plan.id })
                val failure = done.exceptionOrNull() ?: return@update next.replace(plan.copy(status = PlanStatus.Cancelled, pending = 0)).copy(notice = SocialNotice.PlanCancelled)
                if (failure.modeEnd() != null) next.ending(failure) else next.copy(notice = failure.plainNotice())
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
                changes++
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
            asked.onFailure { failure -> _state.update { it.copy(busy = it.busy - plan.id).askFailed(plan, failure) } }
        }
    }

    private fun PlansUiState.askFailed(plan: SocialPlan, failure: Throwable): PlansUiState = when {
        failure.modeEnd() != null -> ending(failure)
        failure.refusesContact() -> copy(refused = PlanRefusal(PlanField.Message, plan.id))
        failure.problemCode() == ProblemCodes.LINE_REJECTED -> copy(notice = SocialNotice.LineRejected)
        failure.problemCode() == ProblemCodes.PLAN_FULL -> replace(plan.copy(status = PlanStatus.Full, going = plan.capacity)).copy(notice = SocialNotice.PlanFull)
        failure.problemCode() == ProblemCodes.ALREADY_REQUESTED -> replace(plan.copy(myRequest = PlanRequestStatus.Pending))
        failure.problemCode() == ProblemCodes.NOT_FOUND -> copy(plans = plans.filterNot { it.id == plan.id }, notice = SocialNotice.PlanGone)
        failure.isTooMany() -> copy(asksAgain = failure.comesBack(), notice = SocialNotice.PlanAsksUsedUp)
        else -> copy(notice = failure.plainNotice())
    }

    /** Takes back this account's waiting ask to join [plan]. */
    fun withdraw(plan: SocialPlan) {
        if (plan.id in _state.value.busy || !plan.canWithdraw) return
        _state.update { it.copy(busy = it.busy + plan.id) }
        viewModelScope.launch {
            val done = runCatchingUnlessCancelled { api.withdrawPlanRequest(plan.id) }
            if (done.isSuccess) changes++
            val failure = done.exceptionOrNull()
            _state.update { state ->
                val next = state.copy(busy = state.busy - plan.id)
                if (failure != null) return@update next.answerFailed(failure)
                val mine = next.mine
                next.replace(plan.copy(myRequest = null))
                    .copy(mine = mine?.copy(joined = mine.joined.filterNot { it.id == plan.id }))
            }
            if (failure?.isBehind() == true) readAgain()
        }
    }

    /** An answer to an ask, or taking one back, that did not go through. */
    private fun PlansUiState.answerFailed(failure: Throwable): PlansUiState = when {
        failure.modeEnd() != null -> ending(failure)
        failure.isBehind() -> copy(notice = SocialNotice.PlanChanged)
        else -> copy(notice = failure.plainNotice())
    }

    /** Something came in between: an answer given elsewhere, an ask taken back, a plan called off. */
    private fun Throwable.isBehind(): Boolean = problemCode() == ProblemCodes.CONFLICT || problemCode() == ProblemCodes.NOT_FOUND

    /** What is shown is behind what happened: the plans and the own ones once more, quietly. */
    private fun readAgain() {
        loadMine()
        listJob?.cancel()
        listJob = viewModelScope.launch { readFirst() }
    }

    /** Opens the asks to join this account's [plan]. */
    fun openRequests(plan: SocialPlan) {
        _state.update { it.copy(requests = it.requests?.takeIf { open -> open.planId == plan.id && open.status == LoadStatus.Ready } ?: PlanRequestsState(plan.id)) }
        viewModelScope.launch {
            val read = runCatchingUnlessCancelled { current { api.planRequests(plan.id) } }
            _state.update { state ->
                val open = state.requests?.takeIf { it.planId == plan.id } ?: return@update state
                read.fold(
                    { state.copy(requests = PlanRequestsState(plan.id, it.requests.sortedWith(PENDING_FIRST), LoadStatus.Ready)) },
                    { state.copy(requests = if (open.status == LoadStatus.Ready) open else open.copy(status = it.failedStatus())).ending(it) },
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
                changes++
                _state.update { state -> state.copy(deciding = state.deciding - key).answered(plan, user, accept) }
                result.chat?.let { _chats.send(it.conversationId) }
            }
            answer.onFailure { failure ->
                _state.update { state ->
                    val next = state.copy(deciding = state.deciding - key)
                    if (failure.problemCode() == ProblemCodes.PLAN_FULL) {
                        next.replace((state.find(plan.id) ?: plan).copy(status = PlanStatus.Full)).copy(notice = SocialNotice.PlanFull)
                    } else {
                        next.answerFailed(failure)
                    }
                }
                if (failure.isBehind()) {
                    readAgain()
                    openRequests(plan)
                }
            }
        }
    }

    /** [user]'s ask answered: its row, and [plan]'s places and waiting asks with it. */
    private fun PlansUiState.answered(plan: SocialPlan, user: PublicUid, accept: Boolean): PlansUiState {
        val current = find(plan.id) ?: plan
        val going = if (accept) (current.going + 1).coerceAtMost(current.capacity) else current.going
        val updated = current.copy(
            going = going,
            pending = ((current.pending ?: 1) - 1).coerceAtLeast(0),
            status = if (going >= current.capacity) PlanStatus.Full else current.status,
        )
        val status = if (accept) PlanRequestStatus.Accepted else PlanRequestStatus.Declined
        val open = requests
        val rows = if (open?.planId != plan.id) {
            open
        } else {
            open.copy(requests = open.requests.map { if (it.user.id == user) it.copy(status = status) else it }.sortedWith(PENDING_FIRST))
        }
        return copy(requests = rows).replace(updated)
    }

    /** Somebody blocked or reported leaves: their plans every list, and their ask the plan it is looked at with. */
    fun removePerson(id: PublicUid) = _state.update { state ->
        val open = state.requests
        val waited = open?.requests.orEmpty().any { it.user.id == id && it.status == PlanRequestStatus.Pending }
        fun SocialPlan.withoutAsk() = if (waited && this.id == open?.planId) copy(pending = ((pending ?: 1) - 1).coerceAtLeast(0)) else this
        state.copy(
            plans = state.plans.filterNot { it.host.id == id },
            mine = state.mine?.let { mine -> mine.copy(hosting = mine.hosting.map { it.withoutAsk() }, joined = mine.joined.filterNot { it.host.id == id }) },
            requests = open?.copy(requests = open.requests.filterNot { it.user.id == id }),
        )
    }

    fun noticeShown() = _state.update { it.copy(notice = null) }

    /** The page took over that the mode is not there ([PlansUiState.ended]). */
    fun endSeen() = _state.update { it.copy(ended = null) }

    /** Whether a plan may start at [at]: from [PlanLimits.LEAD_MINUTES] to [PlanLimits.DAYS_AHEAD] days from now. */
    fun startsInTime(at: Instant): Boolean {
        val now = clock.now()
        return !at.isBefore(now.plus(Duration.ofMinutes(PlanLimits.LEAD_MINUTES))) && !at.isAfter(now.plus(Duration.ofDays(PlanLimits.DAYS_AHEAD.toLong())))
    }

    /** The text in [PlansUiState.refused] was edited, or its sheet closed. */
    fun clearRefusal() {
        if (_state.value.refused != null) _state.update { it.copy(refused = null) }
    }

    private companion object {
        const val BUILD_TRIES = SocialModel.BUILD_TRIES
        val PENDING_FIRST: Comparator<PlanRequest> = compareBy<PlanRequest> { it.status != PlanRequestStatus.Pending }.thenByDescending { it.createdAt }
    }
}

/** The plan with [id] as it is known now, wherever it is listed: this account's own first, for they say who asked and what was answered. */
internal fun PlansUiState.find(id: Id): SocialPlan? =
    mine?.hosting?.firstOrNull { it.id == id } ?: mine?.joined?.firstOrNull { it.id == id } ?: plans.firstOrNull { it.id == id }

/** A host's answer reaches this account's own plans first: the same plan in the list near them says so too. */
private fun PlansUiState.answeredSince(mine: MyPlans): PlansUiState {
    if (mine.joined.isEmpty()) return this
    val joined = mine.joined.associateBy { it.id }
    return copy(
        plans = plans.map { plan ->
            val known = joined[plan.id] ?: return@map plan
            plan.copy(myRequest = known.myRequest, going = known.going, status = known.status)
        },
    )
}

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

private fun PlansUiState.ending(failure: Throwable): PlansUiState = failure.modeEnd()?.let { copy(ended = it, closed = closed || it == ModeEnd.Closed) } ?: this
