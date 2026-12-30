package app.core.feature.referral

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.common.runCatchingUnlessCancelled
import app.core.model.ReferralInfo
import app.core.net.ApiError
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What the invite page has to show. */
@Immutable
internal data class InviteState(
    val loading: Boolean = true,
    val failed: Boolean = false,
    /** It [failed] for want of a connection. */
    val offline: Boolean = false,
    val info: ReferralInfo? = null,
    /** The first name the ticket is made out in; null until the phone knows it. */
    val name: String? = null,
    /** [info]'s link, for a camera. */
    val qr: TicketQr? = null,
)

/**
 * The invitation as [Referrals] knows it: what it learns anywhere (a code
 * given in Settings, a newer count) shows on the page too. [ownName] is the
 * account's first name, from the phone where it has it.
 */
internal class InviteModel(
    private val referrals: Referrals,
    private val ownName: suspend () -> String?,
    private val work: CoroutineDispatcher = Dispatchers.Default,
) : ViewModel() {
    private val _state = MutableStateFlow(InviteState())
    val state: StateFlow<InviteState> = _state.asStateFlow()

    init {
        viewModelScope.launch { referrals.known.filterNotNull().collect(::show) }
    }

    /** Asks anew; what is on the page stays on it meanwhile, and where that fails. */
    fun load() {
        _state.update { it.copy(loading = it.info == null, failed = false, offline = false) }
        if (_state.value.name == null) viewModelScope.launch { readName() }
        viewModelScope.launch {
            val failure = runCatchingUnlessCancelled { referrals.info() }.exceptionOrNull() ?: return@launch
            _state.update { it.copy(loading = false, failed = it.info == null, offline = failure is ApiError.Network) }
        }
    }

    private suspend fun readName() {
        val name = runCatchingUnlessCancelled { ownName() }.getOrNull()?.trim()?.takeIf { it.isNotEmpty() } ?: return
        _state.update { it.copy(name = name) }
    }

    private suspend fun show(info: ReferralInfo) {
        val shown = _state.value
        val qr = shown.qr?.takeIf { shown.info?.link == info.link } ?: withContext(work) { runCatching { TicketQr.of(info.link) }.getOrNull() }
        _state.update { it.copy(loading = false, failed = false, offline = false, info = info, qr = qr) }
    }
}
