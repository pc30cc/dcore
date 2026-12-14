package app.core.feature.auth

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.billing.storePlan
import app.core.brand.AppBrand
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.onboarding.Skeleton
import app.core.feature.onboarding.StepError
import app.core.feature.onboarding.formatDate
import app.core.i18n.AppLanguage
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.model.AccountStatus
import app.core.model.AppealStatus
import app.core.model.AuthUser
import app.core.model.Config
import app.core.model.Entitlements
import app.core.model.ModerationAction
import app.core.model.ModerationHistory
import app.core.model.ModerationKind
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.ProfileReview
import app.core.model.ReviewState
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.store.Store
import app.core.ui.components.AppDialog
import app.core.ui.components.AppTextArea
import app.core.ui.components.HelperLine
import app.core.ui.components.PrimaryButton
import app.core.ui.components.SettingsGroup
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.overhangingTarget
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/** What the restricted, restore and review screens show and do. */
data class AccountStateUi(
    val loading: Boolean = true,
    val error: StepError? = null,
    val status: AccountStatus = AccountStatus.Unknown,
    /**
     * The suspension or ban in force, with its reason; or, while the account
     * still reads restricted just after one was lifted, that lifted one
     * (its [ModerationAction.revokedAt] set).
     */
    val action: ModerationAction? = null,
    /** The refusal that brought the app here, when no action could be read yet. */
    val problem: Problem? = null,
    val purgeAt: Instant? = null,
    val busy: Boolean = false,
    val appealSent: Boolean = false,
    /** While the profile waits for its review: where it stands, with the team's message once they decided. */
    val review: ProfileReview? = null,
)

/**
 * The account's state when it is not "in": suspended or banned (the reason
 * the person sees and the in-app appeal), deleted inside its grace period
 * (restore), or waiting for a profile review (and, once the team asked for
 * changes, sending it again). Only the routes such a session may use are
 * called (`GET /v1/me`, `GET /v1/me/moderation`, `POST /v1/appeals`,
 * `POST /v1/me/restore`, `POST /v1/me/review/resubmit`, logout).
 */
class AccountStateViewModel(private val api: ServerApi, private val gate: AuthGate) : ViewModel() {
    private val _state = MutableStateFlow(AccountStateUi(problem = gate.accountProblem.value))
    val state: StateFlow<AccountStateUi> = _state.asStateFlow()

    init {
        refresh()
        // The team's decision, as it arrives while the screen is in front.
        viewModelScope.launch { gate.reviews.collect { review -> _state.update { it.copy(review = review) } } }
    }

    fun refresh() {
        _state.update { it.copy(loading = it.status == AccountStatus.Unknown, error = null) }
        viewModelScope.launch {
            runCatchingUnlessCancelled {
                val me = api.me().value
                val action = if (me.status.isRestricted) {
                    val read = runCatchingUnlessCancelled { api.moderation() }
                    val history = read.getOrNull()
                    when {
                        history != null -> restrictingAction(history)
                        // `GET /v1/me` lists only the actions in force: it never replaces a lifted one on
                        // screen. The refresh fails instead, so the lifted state, the error line and the
                        // round of re-reads all stay.
                        _state.value.action?.revokedAt != null -> throw checkNotNull(read.exceptionOrNull())
                        else -> me.moderation.firstOrNull { it.restricts() && it.revokedAt == null }
                    }
                } else {
                    null
                }
                Triple(me, action, me.deletion?.purgeAt)
            }.onSuccess { (me, action, purgeAt) ->
                _state.update { it.copy(loading = false, status = me.status, action = action, purgeAt = purgeAt, review = me.review) }
                gate.accountChanged(AuthUser(me.id, me.status, me.onboardingStep))
                if (action?.revokedAt != null) recheckLifted() else stopLiftedRechecks()
            }.onFailure { e ->
                _state.update { it.copy(loading = false, error = if (e is ApiError.Network) StepError.Offline else StepError.Failed) }
                // A failed read (the account's or its moderation history) keeps the round going: the next wait, the same cap.
                if (_state.value.action?.revokedAt != null) recheckLifted()
            }
        }
    }

    fun appeal(body: String) {
        val action = _state.value.action ?: return
        if (body.isBlank() || _state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.appeal(action.id, body.trim()) }
                .onSuccess { appeal -> _state.update { it.copy(busy = false, appealSent = true, action = action.copy(appeal = appeal)) } }
                .onFailure { e ->
                    val code = (e as? ApiError.Http)?.code
                    if (code == ProblemCodes.NOT_APPEALABLE) {
                        // Lifted or decided meanwhile: read again where it stands.
                        _state.update { it.copy(busy = false) }
                        refresh()
                        return@onFailure
                    }
                    val already = code == ProblemCodes.APPEAL_OPEN
                    _state.update {
                        it.copy(busy = false, appealSent = already, error = if (already) null else if (e is ApiError.Network) StepError.Offline else StepError.Failed)
                    }
                }
        }
    }

    /**
     * The profile goes back for review after the changes the team asked for.
     * Decided meanwhile (approved, or not accepted): read where it stands.
     */
    fun resubmit() {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.resubmitReview() }
                .onSuccess { review -> _state.update { it.copy(busy = false, review = review) } }
                .onFailure { e ->
                    if ((e as? ApiError.Http)?.code == ProblemCodes.CONFLICT) {
                        _state.update { it.copy(busy = false) }
                        refresh()
                        return@onFailure
                    }
                    _state.update { it.copy(busy = false, error = if (e is ApiError.Network) StepError.Offline else StepError.Failed) }
                }
        }
    }

    fun restore() {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.restoreAccount() }
                .onSuccess { user ->
                    _state.update { it.copy(busy = false) }
                    gate.signedIn(user)
                }
                .onFailure { e -> _state.update { it.copy(busy = false, error = if (e is ApiError.Network) StepError.Offline else StepError.Failed) } }
        }
    }

    private var liftedRecheck: Job? = null
    private var liftedRechecks = 0

    /**
     * Lifted while the account still reads restricted: read again after each
     * of [LIFTED_RECHECK_MS], one at a time (a failed read counts as one),
     * then only on a tap or a resume.
     */
    private fun recheckLifted() {
        if (liftedRecheck?.isActive == true) return
        val wait = LIFTED_RECHECK_MS.getOrNull(liftedRechecks) ?: return
        liftedRechecks++
        liftedRecheck = viewModelScope.launch {
            delay(wait)
            liftedRecheck = null
            refresh()
        }
    }

    private fun stopLiftedRechecks() {
        liftedRecheck?.cancel()
        liftedRecheck = null
        liftedRechecks = 0
    }

    private var signingOut = false

    /** Once: a second tap while the first sign-out is on its way does nothing. */
    fun signOut() {
        if (signingOut) return
        signingOut = true
        viewModelScope.launch {
            try {
                gate.signOut()
            } finally {
                signingOut = false
            }
        }
    }
}

/** Anything but a warning: a suspension, a ban, or a kind this build does not know yet. */
private fun ModerationAction.restricts(): Boolean = kind != ModerationKind.Warning

/**
 * What the restricted screen shows from `GET /v1/me/moderation`: the
 * suspension or ban in force; else, when the newest of them in the history
 * was lifted, that one (the account reads restricted until its state
 * catches up); else nothing, and the refusal's own reason stands.
 */
internal fun restrictingAction(read: ModerationHistory): ModerationAction? =
    read.active.firstOrNull { it.restricts() && it.revokedAt == null }
        ?: read.history.filter { it.restricts() }.maxByOrNull { it.startsAt }?.takeIf { it.revokedAt != null }

/**
 * «از حسابت خارج می‌شی؟» before a state screen signs out, as Settings asks:
 * the footer sits right under the thumb (above the keyboard while an appeal
 * is written), and a stray tap would throw the draft and the session away.
 */
@Composable
private fun rememberSignOut(signOut: () -> Unit): () -> Unit {
    var asking by rememberSaveable { mutableStateOf(false) }
    if (asking) {
        AppDialog(
            title = brandString(R.string.dialog_sign_out_title),
            body = null,
            confirm = brandString(R.string.dialog_sign_out_confirm),
            onConfirm = {
                asking = false
                signOut()
            },
            dismiss = brandString(R.string.dialog_sign_out_stay),
            onDismiss = { asking = false },
            destructive = false,
        )
    }
    return { asking = true }
}

@Composable
private fun accountModel(): AccountStateViewModel {
    val graph = LocalAppGraph.current
    return viewModel(factory = viewModelFactory { initializer { AccountStateViewModel(graph.api, graph.auth) } })
}

/**
 * Suspended or banned (m19): the title (no date in it), one line, a card
 * with the reason and, for a suspension, until when; the appeal (a field and
 * its button) while one can be sent, else where it stands (sent or
 * decided); the one line a store subscription that keeps renewing needs,
 * with «مدیریت اشتراک», and for any subscription of this store how to ask
 * it for the money back (the restriction does not cancel it); and at the
 * bottom «خروج از حساب» and «حذف حساب»
 * (the in-app deletion, [onDelete]).
 * A lift the account has not caught up with yet shows none of that, only
 * its own title and line and a way to read again.
 */
@Composable
fun RestrictedRoute(onDelete: () -> Unit = {}, onSupport: (() -> Unit)? = null) {
    val model = accountModel()
    val state by model.state.collectAsStateWithLifecycle()
    val language = screenLanguage()
    val graph = LocalAppGraph.current
    val activity = LocalActivity.current
    val entitlements by graph.entitlements.entitlements.collectAsStateWithLifecycle()
    LaunchedEffect(graph) { graph.entitlements.ensure() }
    var appealText by rememberSaveable { mutableStateOf("") }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.refresh() }
    // A suspension that ends while the screen is in front is read again then.
    val endsAt = state.action?.endsAt
    LaunchedEffect(endsAt) {
        val wait = endsAt?.let { java.time.Duration.between(Instant.now(), it).toMillis() } ?: return@LaunchedEffect
        if (wait > 0) {
            delay(wait + ENDED_GRACE_MS)
            model.refresh()
        }
    }
    val askSignOut = rememberSignOut(model::signOut)

    val action = state.action
    // Lifted while the account still reads restricted: the model reads again
    // until the gate catches up; the page says so in place of the restriction.
    val lifted = action?.revokedAt != null
    val banned = action?.kind == ModerationKind.Ban || state.status == AccountStatus.Banned ||
        (action == null && state.problem?.code == ProblemCodes.ACCOUNT_BANNED)
    val reason = action?.reasonText?.takeIf { it.isNotBlank() } ?: state.problem?.reasonText
    val until = if (lifted) null else action?.endsAt ?: state.problem?.until
    val appealable = !lifted && (action != null && action.appeal == null && !state.appealSent) && (state.problem?.appealable != false)
    val appealOpen = state.appealSent || action?.appeal?.status == AppealStatus.Open
    val billing = storeBillingOf(entitlements, graph.purchases.store)

    RestrictedPage(
        banned = banned,
        lifted = lifted,
        reason = reason,
        until = if (banned) null else until?.let { untilText(it, language) },
        loading = state.loading && reason == null,
        appeal = when {
            lifted -> AppealState.None
            appealOpen -> AppealState.Sent
            action?.appeal?.status == AppealStatus.Upheld -> AppealState.Upheld(action.appeal.decisionText)
            appealable -> AppealState.Open
            else -> AppealState.None
        },
        appealText = appealText,
        onAppealText = { appealText = it },
        onSend = { model.appeal(appealText) },
        busy = state.busy,
        error = stepErrorTextLocal(state.error),
        onRetry = model::refresh,
        renewing = billing.renewing != null,
        subscribed = billing.subscribed,
        onManage = { activity?.let { graph.store.info.openSubscriptions(it, null, billing.renewing?.manageUrl) } },
        onSignOut = askSignOut,
        onDelete = onDelete,
        onSupport = onSupport,
    )
}

/** A store subscription of this build's store that keeps renewing (the restricted screen says so); null otherwise. */
internal fun renewingStorePlan(entitlements: Entitlements?, store: Store): Entitlements? =
    entitlements?.takeIf { it.storePlan(store) && it.autoRenew != false }

/** A store subscription of this build's store, renewing or not (the restricted screen says how to ask for a refund); null otherwise. */
internal fun paidStorePlan(entitlements: Entitlements?, store: Store): Entitlements? =
    entitlements?.takeIf { it.storePlan(store) }

/** What the restricted screen says about this store's subscription: the renewal line ([renewing]) and the refund line ([subscribed]). */
internal data class StoreBilling(val renewing: Entitlements?, val subscribed: Boolean)

internal fun storeBillingOf(entitlements: Entitlements?, store: Store): StoreBilling =
    StoreBilling(renewing = renewingStorePlan(entitlements, store), subscribed = paidStorePlan(entitlements, store) != null)

/** Where the appeal stands. */
sealed interface AppealState {
    /** One can be written and sent. */
    data object Open : AppealState

    /** Sent; the answer comes here. */
    data object Sent : AppealState

    /** Answered: the decision stands, with what the team wrote. */
    data class Upheld(val decision: String?) : AppealState

    /** Nothing to appeal (or not yet read). */
    data object None : AppealState
}

/**
 * The restricted screen drawn from its parts: see [RestrictedRoute]. While
 * [lifted] (the action is lifted and the account has not caught up yet) it
 * draws none of the restriction: its own title and line, the way to read
 * again, and the footer; [reason], [until], [appeal], [renewing] and
 * [subscribed] are not shown then.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RestrictedPage(
    banned: Boolean,
    lifted: Boolean,
    reason: String?,
    until: String?,
    loading: Boolean,
    appeal: AppealState,
    appealText: String,
    onAppealText: (String) -> Unit,
    onSend: () -> Unit,
    busy: Boolean,
    error: String?,
    onRetry: () -> Unit,
    renewing: Boolean,
    onManage: () -> Unit,
    onSignOut: () -> Unit,
    onDelete: () -> Unit,
    /** «پیام به پشتیبانی»: the support requests (null: not offered). */
    onSupport: (() -> Unit)? = null,
    /** A subscription of this store, renewing or not: the line on asking the store for a refund. */
    subscribed: Boolean = renewing,
) {
    val t = AppTheme.template
    val title = when {
        lifted -> R.string.restricted_lifted_title
        banned -> R.string.restricted_banned_title
        else -> R.string.restricted_suspended_title
    }
    val body = when {
        lifted -> R.string.restricted_lifted
        banned -> R.string.restricted_body_banned
        else -> R.string.restricted_body
    }
    AuthPage(
        title = brandString(title),
        onBack = null,
        hero = false,
        titleTop = 0.dp,
        actions = {
            Row(horizontalArrangement = Arrangement.spacedBy(StateLayout.footerGap)) {
                TextAction(brandString(R.string.action_sign_out), onSignOut, kind = TextActionKind.Neutral)
                TextAction(brandString(R.string.settings_delete), onDelete, kind = TextActionKind.Destructive)
            }
        },
    ) {
        Sub(brandString(body))
        if (!lifted) {
            if (loading) {
                Skeleton(Modifier.padding(top = StateLayout.cardTop).fillMaxWidth().height(StateLayout.skeleton))
            } else if (reason != null || until != null) {
                SettingsGroup(Modifier.padding(top = StateLayout.cardTop)) {
                    if (reason != null) Fact(brandString(R.string.restricted_reason), reason, divider = false)
                    if (until != null) Fact(brandString(R.string.restricted_until), until, divider = reason != null)
                }
            }
        }
        if (!lifted) when (appeal) {
            AppealState.Open -> {
                Text(
                    brandString(R.string.restricted_appeal_title),
                    style = t.type.section,
                    color = t.colors.text2,
                    modifier = Modifier.padding(top = StateLayout.labelTop, bottom = StateLayout.labelBottom),
                )
                val field = remember { FocusRequester() }
                AppTextArea(
                    value = appealText,
                    onValueChange = onAppealText,
                    maxLength = APPEAL_MAX,
                    placeholder = brandString(R.string.restricted_appeal_hint),
                    enabled = !busy,
                    modifier = Modifier.focusRequester(field),
                )
                // Nothing written yet: the button takes the person to the field.
                PrimaryButton(
                    brandString(R.string.restricted_appeal_send),
                    { if (appealText.isBlank()) runCatching { field.requestFocus() } else onSend() },
                    Modifier.padding(top = StateLayout.buttonTop),
                    loading = busy,
                )
            }
            AppealState.Sent -> Line(brandString(R.string.restricted_appeal_open), Modifier.padding(top = StateLayout.labelTop))
            is AppealState.Upheld -> {
                Line(brandString(R.string.restricted_appeal_upheld), Modifier.padding(top = StateLayout.labelTop))
                appeal.decision?.takeIf { it.isNotBlank() }?.let { Text(it, style = t.type.body, color = t.colors.text, modifier = Modifier.padding(top = StateLayout.decisionTop)) }
            }
            AppealState.None -> Unit
        }
        if (error != null) HelperLine(error, Modifier.padding(top = StateLayout.errorTop), error = true)
        // A read that failed, nothing read yet, or a lift the account has not
        // caught up with: asked again from here, not only on the way back to the app.
        if (lifted || error != null || (!loading && reason == null)) {
            TextAction(
                brandString(R.string.action_try_again),
                onRetry,
                Modifier.padding(top = if (lifted && error == null) StateLayout.liftedRetryTop else StateLayout.retryTop),
            )
        }
        // Support stays open to a suspended or banned account: a question, or what the appeal cannot say.
        if (onSupport != null && !lifted) {
            TextAction(brandString(R.string.restricted_contact_support), onSupport, Modifier.padding(top = StateLayout.retryTop))
        }
        if (renewing && !lifted) {
            FlowRow(
                Modifier.padding(top = StateLayout.billingTop),
                horizontalArrangement = Arrangement.spacedBy(StateLayout.manageGap),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Text(brandString(R.string.restricted_billing), style = t.type.bodySm, color = t.colors.text2)
                Text(brandString(R.string.manage_subscription), style = t.type.link, color = t.colors.primary, modifier = Modifier.overhangingTarget(onManage))
            }
        }
        if ((subscribed || renewing) && !lifted) {
            Text(
                brandString(R.string.restricted_refund),
                style = t.type.bodySm,
                color = t.colors.text2,
                modifier = Modifier.padding(top = if (renewing) StateLayout.refundTop else StateLayout.billingTop),
            )
        }
    }
}

/** The line under a title: `--type-body-sm`, `--text-2`. */
@Composable
internal fun Sub(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Text(text, style = t.type.bodySm, color = t.colors.text2, modifier = modifier.padding(top = StateLayout.subTop))
}

/** A quiet line on a state screen (`--type-body-sm`, `--text-2`). */
@Composable
private fun Line(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Text(text, style = t.type.bodySm, color = t.colors.text2, modifier = modifier)
}

/** One fact in the card: its label (`--type-section`, `--text-3`) over its value (`--type-body-strong`). */
@Composable
private fun Fact(label: String, value: String, divider: Boolean) {
    val t = AppTheme.template
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { }) {
        if (divider) HorizontalDivider(thickness = 1.dp, color = t.colors.line)
        Column(Modifier.padding(vertical = StateLayout.factPad)) {
            Text(label, style = t.type.section, color = t.colors.text3, modifier = Modifier.padding(bottom = 2.dp))
            Text(value, style = t.type.bodyStrong, color = t.colors.text)
        }
    }
}

/** «۲۵ آبان ۱۴۰۵، ساعت ۱۸:۰۰» / "November 16, 2026, 6:00 PM": the day and the time of day, here. */
@Composable
internal fun untilText(at: Instant, language: AppLanguage): String {
    val local = at.atZone(ZoneId.systemDefault())
    val date = formatDate(local.toLocalDate(), language)
    val time = if (language == AppLanguage.FA) {
        Numerals.digits(String.format(Locale.ROOT, "%02d:%02d", local.hour, local.minute), language)
    } else {
        DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(Locale.forLanguageTag(language.tag)).format(local)
    }
    return brandString(R.string.restricted_until_value, date, time)
}

/** An appeal's limit: the server's, so nothing it takes is cut from a paste. */
internal const val APPEAL_MAX = 2000

/** How long after a suspension's end it is read again (the server lifts it on its own clock). */
private const val ENDED_GRACE_MS = 5_000L

/**
 * While a lifted action is shown, the waits before each automatic read
 * (each read asks for the moderation history too, so they stop after these).
 */
internal val LIFTED_RECHECK_MS = listOf(3_000L, 10_000L, 30_000L)

/** Deleted, inside the grace period: restore, or sign out and leave it to finish. */
@Composable
fun RestoreRoute() {
    val model = accountModel()
    val state by model.state.collectAsStateWithLifecycle()
    val language = screenLanguage()
    val purgeAt = state.purgeAt ?: state.problem?.restorableUntil
    val askSignOut = rememberSignOut(model::signOut)
    AuthPage(
        title = brandString(R.string.restore_title),
        onBack = null,
        hero = false,
        titleTop = 0.dp,
        actions = {
            PrimaryButton(brandString(R.string.restore_action), onClick = model::restore, loading = state.busy)
            TextAction(brandString(R.string.action_sign_out), askSignOut, kind = TextActionKind.Neutral, modifier = Modifier.padding(top = StateLayout.actionGap))
        },
    ) {
        Sub(purgeAt?.let { brandString(R.string.restore_body_date, formatDate(it.atZone(ZoneId.systemDefault()).toLocalDate(), language)) } ?: brandString(R.string.restore_body))
        stepErrorTextLocal(state.error)?.let { HelperLine(it, Modifier.padding(top = StateLayout.errorTop), error = true) }
    }
}

/**
 * Sign-up is done; new profiles are looked at before they are shown. While
 * it waits: one line and «دوباره ببین». When the team asked for changes:
 * their message, «ویرایش پروفایل» and «برای بررسی بفرست». When it was not
 * accepted: the reason. Read again whenever the app comes back, and moved
 * at once by the team's decision while in front; signing out and deleting
 * the account stay at the bottom in every state, and «پیام به پشتیبانی»
 * ([onSupport]) under the review's words, to ask about it.
 */
@Composable
fun ReviewRoute(onEdit: () -> Unit = {}, onDelete: () -> Unit = {}, onSupport: (() -> Unit)? = null) {
    val model = accountModel()
    val state by model.state.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.refresh() }
    val askSignOut = rememberSignOut(model::signOut)
    ReviewPage(
        review = state.review,
        loading = state.loading,
        busy = state.busy,
        error = stepErrorTextLocal(state.error),
        onCheck = model::refresh,
        onEdit = onEdit,
        onResubmit = model::resubmit,
        onSignOut = askSignOut,
        onDelete = onDelete,
        onSupport = onSupport,
    )
}

/**
 * The review screen drawn from its parts: see [ReviewRoute]. Before the
 * first answer ([review] null while [loading]) it cannot tell which of the
 * three it is, so its line waits as a shape; with no review in the answer
 * (an older server) it reads as waiting.
 */
@Composable
fun ReviewPage(
    review: ProfileReview?,
    loading: Boolean,
    busy: Boolean,
    error: String?,
    onCheck: () -> Unit,
    onEdit: () -> Unit,
    onResubmit: () -> Unit,
    onSignOut: () -> Unit,
    onDelete: () -> Unit,
    onSupport: (() -> Unit)? = null,
) {
    val state = review?.state
    val message = review?.message?.takeIf { it.isNotBlank() }
    val unread = review == null && loading
    val title = when (state) {
        ReviewState.NeedsChanges -> R.string.review_changes_title
        ReviewState.Rejected -> R.string.review_rejected_title
        else -> R.string.review_title
    }
    val body = when (state) {
        ReviewState.NeedsChanges -> R.string.review_changes_body
        ReviewState.Rejected -> R.string.review_rejected_body
        else -> R.string.review_body
    }
    AuthPage(
        title = brandString(title),
        onBack = null,
        hero = false,
        titleTop = 0.dp,
        // The team's decision can arrive while the screen is open: its new title is announced.
        liveTitle = true,
        actions = {
            val primary = when {
                state == ReviewState.NeedsChanges -> {
                    PrimaryButton(brandString(R.string.review_resubmit), onClick = onResubmit, loading = busy)
                    true
                }
                state == ReviewState.Rejected || unread -> false
                else -> {
                    PrimaryButton(brandString(R.string.review_check), onClick = onCheck, loading = loading)
                    true
                }
            }
            Row(
                Modifier.padding(top = if (primary) StateLayout.actionGap else 0.dp),
                horizontalArrangement = Arrangement.spacedBy(StateLayout.footerGap),
            ) {
                TextAction(brandString(R.string.action_sign_out), onSignOut, kind = TextActionKind.Neutral)
                TextAction(brandString(R.string.settings_delete), onDelete, kind = TextActionKind.Destructive)
            }
        },
    ) {
        if (unread) {
            Skeleton(Modifier.padding(top = StateLayout.subTop).fillMaxWidth().height(StateLayout.lineSkeleton))
        } else {
            Sub(brandString(body))
        }
        val label = when (state) {
            ReviewState.NeedsChanges -> R.string.review_changes_label
            ReviewState.Rejected -> R.string.restricted_reason
            else -> null
        }
        if (label != null && message != null) {
            SettingsGroup(Modifier.padding(top = StateLayout.cardTop)) { Fact(brandString(label), message, divider = false) }
        }
        if (state == ReviewState.NeedsChanges) {
            // A link under the message, its touch target reaching over the space around it.
            Text(
                brandString(R.string.me_edit),
                style = AppTheme.template.type.link,
                color = AppTheme.template.colors.primary,
                modifier = Modifier.padding(top = StateLayout.linkTop).overhangingTarget(onEdit),
            )
        }
        if (error != null) HelperLine(error, Modifier.padding(top = StateLayout.errorTop), error = true)
        // Waiting, asked for changes or not accepted: the person can ask the team why, in the app.
        // A link like the edit one (flush with the text above), clear of the edit link's touch target.
        if (onSupport != null && !unread) {
            Text(
                brandString(R.string.restricted_contact_support),
                style = AppTheme.template.type.link,
                color = AppTheme.template.colors.primary,
                modifier = Modifier
                    .padding(top = if (state == ReviewState.NeedsChanges) StateLayout.linkAfterLink else StateLayout.linkTop)
                    .overhangingTarget(onSupport),
            )
        }
    }
}

/** Where the web deletion page is: the panel's (`/v1/config`), else the build's brand; null when neither names one. */
internal fun deletionUrl(config: Config?): String? =
    config?.legal?.deleteAccountUrl?.takeIf { it.isNotBlank() } ?: AppBrand.Legal.deleteAccountUrl.takeIf { it.isNotBlank() }

/**
 * The service is down for maintenance: the server's message, a retry, and
 * «حذف حساب», which opens the web deletion page ([deleteUrl]: the panel's,
 * else the brand's), so deleting never waits for the service to return.
 */
@Composable
fun MaintenanceScreen(message: String?, deleteUrl: String?) {
    val graph = LocalAppGraph.current
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    var checking by rememberSaveable { mutableStateOf(false) }
    MaintenancePage(
        message = message,
        checking = checking,
        onRetry = {
            checking = true
            scope.launch {
                val fresh = graph.config.refresh()
                if (fresh != null && !fresh.maintenance.enabled) graph.auth.maintenanceOver()
                checking = false
            }
        },
        onDelete = deleteUrl?.let { url -> { runCatching { uri.openUri(url) } } },
    )
}

/** The maintenance screen drawn from its parts: see [MaintenanceScreen]. No [onDelete], no deletion link. */
@Composable
fun MaintenancePage(message: String?, checking: Boolean, onRetry: () -> Unit, onDelete: (() -> Unit)?) {
    AuthPage(
        title = brandString(R.string.maintenance_title),
        onBack = null,
        hero = false,
        titleTop = 0.dp,
        actions = {
            PrimaryButton(brandString(R.string.action_try_again), loading = checking, onClick = onRetry)
            if (onDelete != null) {
                TextAction(
                    brandString(R.string.settings_delete),
                    onDelete,
                    Modifier.padding(top = StateLayout.actionGap),
                    kind = TextActionKind.Destructive,
                )
            }
        },
    ) {
        Sub(message?.takeIf { it.isNotBlank() } ?: brandString(R.string.maintenance_body))
    }
}

@Composable
private fun stepErrorTextLocal(error: StepError?): String? = when (error) {
    null -> null
    StepError.Offline -> brandString(R.string.error_offline)
    else -> brandString(R.string.error_generic)
}

/** The state screens on the design's phone (dp). */
private object StateLayout {
    val subTop: Dp = 6.dp
    val cardTop: Dp = 22.dp
    val factPad: Dp = 12.dp
    val skeleton: Dp = 120.dp
    /** The line under the title while it is not known yet (`--type-body-sm`, two lines). */
    val lineSkeleton: Dp = 36.dp
    val labelTop: Dp = 24.dp
    val labelBottom: Dp = 8.dp
    val buttonTop: Dp = 14.dp
    val billingTop: Dp = 18.dp
    val footerGap: Dp = 8.dp
    val actionGap: Dp = 4.dp
    val decisionTop: Dp = 4.dp
    val errorTop: Dp = 10.dp
    val retryTop: Dp = 4.dp
    val liftedRetryTop: Dp = 14.dp
    val manageGap: Dp = 6.dp

    /** The refund line under the renewal line. */
    val refundTop: Dp = 8.dp
    /** A link under a card (its 48 dp target overhangs this gap). */
    val linkTop: Dp = 18.dp
    /** A link under another link: their 48 dp touch targets do not overlap. */
    val linkAfterLink: Dp = 28.dp
}
