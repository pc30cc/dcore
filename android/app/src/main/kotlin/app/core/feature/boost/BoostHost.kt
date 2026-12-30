package app.core.feature.boost

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.card.rememberNumbers
import app.core.feature.card.rememberTimeOfDay
import app.core.feature.deck.BoostChoiceSheet
import app.core.feature.deck.boostMinutesLeft
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallLauncher
import app.core.i18n.brandString
import app.core.model.BoostKind
import app.core.model.BoostStarted
import app.core.model.Entitlements
import app.core.model.PlanKey
import app.core.model.ProblemCodes
import app.core.model.Quota
import app.core.model.WalletItem
import app.core.net.ApiError
import app.core.sync.EntitlementRepository
import app.core.ui.components.AppDialog
import app.core.ui.components.AppSnackbar
import app.core.ui.components.LocalTabBarSpace
import app.core.ui.components.snackbarBottomPadding
import app.core.ui.theme.Space
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Boosts the account can start: null when the plan has no limit. */
internal fun Entitlements.boostsLeft(): Int? = quotas.boosts.leftWith(wallet.boost)

/** Super likes it can send: null when the plan has no limit. */
internal fun Entitlements.superlikesLeft(): Int? = quotas.superlikes.leftWith(wallet.superlike)

/** First messages it can send: null when the plan has no limit. */
internal fun Entitlements.messagesLeft(): Int? = quotas.dm.leftWith(wallet.dm)

private fun Quota?.leftWith(wallet: Int): Int? = if (this?.unlimited == true) null else (this?.left ?: 0) + wallet

enum class BoostAsk { Confirm, Choice }

sealed interface BoostNews {
    data class Started(val at: Instant, val kind: BoostKind) : BoostNews
    data class None(val kind: BoostKind) : BoostNews
    data object Offline : BoostNews
}

data class BoostUiState(val ask: BoostAsk? = null, val news: BoostNews? = null)

/**
 * Starting a boost from the likes and the profile. One is asked about before
 * it is spent; spotlights in the wallet turn the question into the choice of
 * the two. None left: the packs when they are sold, else the plans to
 * someone without one.
 */
class BoostViewModel(
    private val entitlements: EntitlementRepository,
    private val send: suspend (BoostKind) -> BoostStarted,
    private val paywall: PaywallLauncher,
    private val now: () -> Instant = Instant::now,
) : ViewModel() {
    private val _state = MutableStateFlow(BoostUiState())
    val state: StateFlow<BoostUiState> = _state.asStateFlow()
    private var job: Job? = null

    fun ask() = work {
        // None left by this phone's copy may be an old one (a new month, a gift): the server's is asked for before anything else.
        val known = entitlements.ensure()
        val e = if (known == null || known.nothingToStart()) entitlements.refresh() else known
        val end = e?.boostEndsAt?.takeIf { it.isAfter(now()) }
        when {
            end != null -> _state.update { it.copy(news = BoostNews.Started(end, e.boostKind ?: BoostKind.Boost)) }
            e != null && e.wallet.spotlight > 0 -> _state.update { it.copy(ask = BoostAsk.Choice) }
            e == null -> _state.update { it.copy(news = BoostNews.Offline) }
            e.boostsLeft() != 0 -> _state.update { it.copy(ask = BoostAsk.Confirm) }
            // Nothing to spend: the server's answer says whether there is something to buy.
            else -> run(BoostKind.Boost)
        }
    }

    private fun Entitlements.nothingToStart() = boostsLeft() == 0 && wallet.spotlight == 0 && boostEndsAt?.isAfter(now()) != true

    fun start(kind: BoostKind) {
        dismiss()
        work { run(kind) }
    }

    fun dismiss() = _state.update { it.copy(ask = null) }

    fun newsShown() = _state.update { it.copy(news = null) }

    private fun work(block: suspend () -> Unit) {
        if (job?.isActive == true) return
        job = viewModelScope.launch { block() }
    }

    private suspend fun run(kind: BoostKind) {
        val news = try {
            val started = send(kind)
            entitlements.patch { it.copy(boostEndsAt = started.endsAt, boostKind = started.kind) }
            // The counts on screen say what is left now.
            entitlements.refresh()
            BoostNews.Started(started.endsAt, started.kind)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            val spent = e is ApiError.Http && e.code == ProblemCodes.QUOTA_EXCEEDED
            when {
                spent && (e as ApiError.Http).problem.canBuy == true -> {
                    paywall.packs(if (kind == BoostKind.Spotlight) WalletItem.Spotlight else WalletItem.Boost, PaywallEntry.BOOSTS)
                    null
                }
                spent && entitlements.entitlements.value?.let { PlanKey.isPaid(it.plan) } == false -> {
                    paywall.plans(PaywallEntry.BOOSTS)
                    null
                }
                e is ApiError.Network -> BoostNews.Offline
                else -> BoostNews.None(kind)
            }
        }
        if (news != null) _state.update { it.copy(news = news) }
    }
}

/** What a screen draws its boost button from: [minutesLeft] while one runs, and [ask] for a tap. */
class BoostButton(val minutesLeft: Int?, val spotlight: Boolean, val ask: () -> Unit) {
    /** «بوستت تا ۱۳ دقیقه‌ی دیگه روشنه» while one runs, else [otherwise]. */
    @Composable
    fun label(otherwise: String): String {
        val number = rememberNumbers()
        return minutesLeft?.let { brandString(if (spotlight) R.string.deck_spotlight_active else R.string.deck_boost_active, number(it)) } ?: otherwise
    }
}

/** [content] with a boost to start from it: its question, its sheet and what came of it. */
@Composable
fun BoostHost(modifier: Modifier = Modifier, content: @Composable BoxScope.(BoostButton) -> Unit) {
    val graph = LocalAppGraph.current
    val vm: BoostViewModel = viewModel { BoostViewModel(graph.entitlements, graph.api::boost, graph.paywall) }
    val state by vm.state.collectAsStateWithLifecycle()
    val entitlements by graph.entitlements.entitlements.collectAsStateWithLifecycle()
    val time = rememberTimeOfDay()
    val snackbar = remember { SnackbarHostState() }
    val news = state.news
    val text = when (news) {
        is BoostNews.Started -> brandString(if (news.kind == BoostKind.Spotlight) R.string.deck_spotlight_started else R.string.deck_boost_started, time(news.at))
        is BoostNews.None -> brandString(if (news.kind == BoostKind.Spotlight) R.string.deck_spotlight_none else R.string.deck_boost_none)
        BoostNews.Offline -> brandString(R.string.error_offline)
        null -> null
    }
    LaunchedEffect(news) {
        if (text != null) {
            // Left halfway, it was still said: it does not come up again on the way back.
            try {
                snackbar.showSnackbar(text)
            } finally {
                vm.newsShown()
            }
        }
    }
    Box(modifier.fillMaxSize()) {
        content(BoostButton(boostMinutesLeft(entitlements?.boostEndsAt), entitlements?.boostKind == BoostKind.Spotlight, vm::ask))
        val above = if (LocalTabBarSpace.current != null) Modifier.padding(bottom = snackbarBottomPadding) else Modifier.navigationBarsPadding().padding(bottom = Space.gutter)
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).then(above).padding(horizontal = Space.gutter)) {
            AppSnackbar(it.visuals.message)
        }
    }
    when (state.ask) {
        BoostAsk.Confirm -> AppDialog(
            title = brandString(R.string.deck_boost),
            body = brandString(R.string.deck_boost_choice_boost_line),
            confirm = brandString(R.string.ui_boost),
            onConfirm = { vm.start(BoostKind.Boost) },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = vm::dismiss,
            destructive = false,
        )
        BoostAsk.Choice -> BoostChoiceSheet(entitlements?.wallet?.spotlight ?: 0, rememberNumbers(), vm::start, vm::dismiss)
        null -> Unit
    }
}
