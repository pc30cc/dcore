package app.core.feature.auth

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalUriHandler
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
import app.core.feature.onboarding.StepError
import app.core.feature.onboarding.formatDate
import app.core.feature.profile.mainPhoto
import app.core.feature.settings.PageIcons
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
import app.core.model.OwnProfile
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
import app.core.ui.components.IconTile
import app.core.ui.components.PrimaryButton
import app.core.ui.components.QuietAction
import app.core.ui.components.QuietActions
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SpotArt
import app.core.ui.components.evenLines
import app.core.ui.components.overhangingTarget
import app.core.ui.components.spotHeight
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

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
    /** A read is on its way: «دوباره ببین» waits for it. */
    val checking: Boolean = false,
    val appealSent: Boolean = false,
    /** While the profile waits for its review: where it stands, with the team's message once they decided. */
    val review: ProfileReview? = null,
    /** The reader's own profile, for their photo on the page and what is still missing in it. */
    val profile: OwnProfile? = null,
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

    fun refresh(): Job {
        _state.update { it.copy(loading = it.status == AccountStatus.Unknown, checking = true, error = null) }
        return viewModelScope.launch {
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
                _state.update {
                    it.copy(loading = false, checking = false, status = me.status, action = action, purgeAt = purgeAt, review = me.review, profile = me.profile ?: it.profile)
                }
                gate.accountChanged(AuthUser(me.id, me.status, me.onboardingStep))
                if (action?.revokedAt != null) recheckLifted() else stopLiftedRechecks()
            }.onFailure { e ->
                _state.update { it.copy(loading = false, checking = false, error = if (e is ApiError.Network) StepError.Offline else StepError.Failed) }
                // A failed read (the account's or its moderation history) keeps the round going: the next wait, the same cap.
                if (_state.value.action?.revokedAt != null) recheckLifted()
            }
        }
    }

    /** «دوباره ببین»: reads again, and answers whether the profile still waits for its review (not when the read failed: its line says that). */
    suspend fun stillWaiting(): Boolean {
        refresh().join()
        val now = _state.value
        return now.error == null && (now.review == null || now.review.state == ReviewState.Waiting)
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
        onManage = {
            graph.purchases.leavingForSubscriptions()
            activity?.let { graph.store.info.openSubscriptions(it, null, billing.renewing?.manageUrl) }
        },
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
    val tints = t.tints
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
    StatePage(
        title = brandString(title),
        body = brandString(body),
        wash = if (lifted) tints.mint else tints.rose,
        middle = lifted,
        picture = {
            when {
                lifted -> SpotArt(AppIcons.Shield, tints.mint, near = AppIcons.Heart, nearTint = tints.rose, far = AppIcons.Sparkle, farTint = tints.violet)
                else -> SpotArt(
                    if (banned) AppIcons.Lock else AppIcons.ShieldAlert,
                    tints.rose,
                    near = AppIcons.MessageSolid,
                    nearTint = tints.violet,
                    far = if (banned) AppIcons.Person else AppIcons.Clock,
                    farTint = tints.sand,
                    height = spotHeight() * StateLayout.SMALLER,
                )
            }
        },
        leaving = { LeavingRow(onSignOut, onDelete) },
    ) {
        if (!lifted) {
            if (loading) {
                WaitingFacts(Modifier.padding(top = StatePageLayout.overCard))
            } else if (reason != null || until != null) {
                SettingsGroup(Modifier.padding(top = StatePageLayout.overCard)) {
                    if (reason != null) FactRow(AppIcons.Quote, tints.rose, brandString(R.string.restricted_reason), reason, divider = false)
                    if (until != null) FactRow(AppIcons.Clock, tints.sand, brandString(R.string.restricted_until), until, divider = reason != null)
                }
            }
            when (appeal) {
                AppealState.Open -> AppealCard(appealText, onAppealText, onSend, busy)
                AppealState.Sent -> TeamNote(
                    brandString(R.string.restricted_appeal_title),
                    brandString(R.string.restricted_appeal_open),
                    AppIcons.CheckBold,
                    tints.mint,
                    Modifier.padding(top = StatePageLayout.betweenCards),
                )
                is AppealState.Upheld -> TeamNote(
                    brandString(R.string.restricted_appeal_upheld),
                    appeal.decision.orEmpty(),
                    AppIcons.Message,
                    tints.sand,
                    Modifier.padding(top = StatePageLayout.betweenCards),
                )
                AppealState.None -> Unit
            }
        }
        if (error != null) HelperLine(error, Modifier.padding(top = StateLayout.errorTop), error = true)
        QuietActions(Modifier.padding(top = StateLayout.actionsTop)) {
            // A read that failed, nothing read yet, or a lift the account has not
            // caught up with: asked again from here, not only on the way back to the app.
            if (lifted || error != null || (!loading && reason == null)) {
                QuietAction(brandString(R.string.action_try_again), onRetry, icon = AppIcons.Rotate)
            }
            // Support stays open to a suspended or banned account: a question, or what the appeal cannot say.
            if (onSupport != null && !lifted) QuietAction(brandString(R.string.restricted_contact_support), onSupport, icon = AppIcons.Message)
        }
        if ((subscribed || renewing) && !lifted) PlanDuringThis(renewing, onManage)
    }
}

/** The appeal: the reader's own words and the button that sends them. With nothing written yet the button takes them to the field. */
@Composable
private fun AppealCard(text: String, onText: (String) -> Unit, onSend: () -> Unit, busy: Boolean) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    val field = remember { FocusRequester() }
    Column(Modifier.padding(top = StatePageLayout.betweenCards).fillMaxWidth().templateCard(shape).padding(Space.lg)) {
        Text(brandString(R.string.restricted_appeal_title), style = t.type.h3.evenLines(), color = t.colors.text, modifier = Modifier.padding(bottom = StateLayout.labelBottom))
        AppTextArea(
            value = text,
            onValueChange = onText,
            maxLength = APPEAL_MAX,
            placeholder = brandString(R.string.restricted_appeal_hint),
            enabled = !busy,
            modifier = Modifier.focusRequester(field),
        )
        PrimaryButton(
            brandString(R.string.restricted_appeal_send),
            { if (text.isBlank()) runCatching { field.requestFocus() } else onSend() },
            Modifier.padding(top = StateLayout.buttonTop),
            loading = busy,
            medium = true,
        )
    }
}

/** What the restriction means for a plan bought in this store: that it still renews, with its store page, and how to ask for the money back. */
@Composable
private fun PlanDuringThis(renewing: Boolean, onManage: () -> Unit) {
    val t = AppTheme.template
    SettingsGroup(Modifier.padding(top = StateLayout.actionsTop)) {
        Row(Modifier.fillMaxWidth().padding(vertical = StatePageLayout.factPad), horizontalArrangement = Arrangement.spacedBy(Space.md)) {
            IconTile(AppIcons.Crown, t.tints.sand, size = StatePageLayout.factIcon)
            Column(Modifier.weight(1f)) {
                if (renewing) {
                    Text(brandString(R.string.restricted_billing), style = t.type.bodyStrong.evenLines(), color = t.colors.text)
                    Text(
                        brandString(R.string.manage_subscription),
                        style = t.type.link,
                        color = t.colors.primary,
                        modifier = Modifier.padding(top = StateLayout.linkTop, bottom = StateLayout.linkBottom).overhangingTarget(onManage),
                    )
                }
                Text(brandString(R.string.restricted_refund), style = t.type.bodySm.evenLines(), color = t.colors.text2)
            }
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
    val clock = LocalAppGraph.current.clock
    val purgeAt = state.purgeAt ?: state.problem?.restorableUntil
    RestorePage(
        until = purgeAt?.let { formatDate(it.atZone(ZoneId.systemDefault()).toLocalDate(), language) },
        daysLeft = purgeAt?.let { at -> remember(at) { daysUntil(at, clock.now()) } },
        busy = state.busy,
        error = stepErrorTextLocal(state.error),
        onRestore = model::restore,
        onSignOut = rememberSignOut(model::signOut),
    )
}

/** The days left before [at], the one that has begun counted whole. */
internal fun daysUntil(at: Instant, now: Instant): Int {
    val left = java.time.Duration.between(now, at)
    if (left.isNegative) return 0
    return ((left.seconds + DAY_SECONDS - 1) / DAY_SECONDS).toInt()
}

private const val DAY_SECONDS = 24 * 60 * 60L

/**
 * The page of an account on its way out, drawn from its parts: the days left
 * as a ring that is running out ([daysLeft]; a drawn picture while they are
 * not known), the last day everything can come back ([until]), and the
 * button that brings it back.
 */
@Composable
fun RestorePage(until: String?, daysLeft: Int?, busy: Boolean, error: String?, onRestore: () -> Unit, onSignOut: () -> Unit) {
    val tints = AppTheme.template.tints
    StatePage(
        title = brandString(R.string.restore_title),
        body = until?.let { brandString(R.string.restore_body_date, it) } ?: brandString(R.string.restore_body),
        middle = true,
        picture = {
            if (daysLeft != null) {
                DaysRing(daysLeft, of = DeleteAccountModel.GRACE_DAYS.toInt())
            } else {
                SpotArt(AppIcons.Rotate, tints.violet, near = AppIcons.Heart, nearTint = tints.rose, far = AppIcons.Clock, farTint = tints.sand)
            }
        },
        action = { PrimaryButton(brandString(R.string.restore_action), onClick = onRestore, loading = busy) },
        leaving = { LeavingRow(onSignOut, onDelete = null) },
    ) {
        if (error != null) HelperLine(error, Modifier.padding(top = StateLayout.errorTop), error = true)
    }
}

/**
 * Sign-up is done; new profiles are looked at before they are shown. While
 * it waits: the reader's own photo in a ring that turns, what happens now in
 * three steps, their profile to make fuller meanwhile, and «دوباره ببین»,
 * which says so when nothing has changed yet. When the team asked for
 * changes: their message, «ویرایش پروفایل», and once they have been to the
 * editor «برای بررسی بفرست». When it was not accepted: the reason. Read
 * again whenever the app comes back, and moved at once by the team's
 * decision while in front; signing out and deleting the account stay at the
 * bottom in every state, and «پیام به پشتیبانی» ([onSupport]) is always
 * there, to ask about it.
 */
@Composable
fun ReviewRoute(onEdit: () -> Unit = {}, onDelete: () -> Unit = {}, onSupport: (() -> Unit)? = null) {
    val model = accountModel()
    val state by model.state.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.refresh() }
    val askSignOut = rememberSignOut(model::signOut)
    // The changes are made in the editor: back from it, sending them is the next thing to do.
    var edited by rememberSaveable(state.review?.decidedAt) { mutableStateOf(false) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val still = brandString(R.string.review_still)
    ReviewPage(
        review = state.review,
        loading = state.loading,
        busy = state.busy,
        error = stepErrorTextLocal(state.error),
        onCheck = { scope.launch(start = CoroutineStart.UNDISPATCHED) { if (model.stillWaiting()) snackbar.showSnackbar(still) } },
        onEdit = {
            edited = true
            onEdit()
        },
        onResubmit = model::resubmit,
        onSignOut = askSignOut,
        onDelete = onDelete,
        onSupport = onSupport,
        profile = state.profile,
        checking = state.checking,
        edited = edited,
        snackbar = snackbar,
    )
}

/**
 * The review screen drawn from its parts: see [ReviewRoute]. Before the
 * first answer ([review] null while [loading]) it cannot tell which of the
 * three it is, so its line and its card wait as shapes; with no review in
 * the answer (an older server) it reads as waiting.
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
    /** The reader's own profile: its photo is the page's picture, and how full it is decides what is offered meanwhile. */
    profile: OwnProfile? = null,
    /** A read the person asked for is on its way. */
    checking: Boolean = false,
    /** They have been to the editor since the team asked for changes. */
    edited: Boolean = false,
    snackbar: SnackbarHostState? = null,
) {
    val tints = AppTheme.template.tints
    val state = review?.state
    val message = review?.message?.takeIf { it.isNotBlank() }
    val unread = review == null && loading
    val waiting = state != ReviewState.NeedsChanges && state != ReviewState.Rejected
    val fuller = profile != null && profile.completeness < WHOLE
    StatePage(
        title = brandString(
            when (state) {
                ReviewState.NeedsChanges -> R.string.review_changes_title
                ReviewState.Rejected -> R.string.review_rejected_title
                else -> R.string.review_title
            },
        ),
        body = if (unread) {
            null
        } else {
            brandString(
                when (state) {
                    ReviewState.NeedsChanges -> R.string.review_changes_body
                    ReviewState.Rejected -> R.string.review_rejected_body
                    else -> R.string.review_body
                },
            )
        },
        wash = when (state) {
            ReviewState.NeedsChanges -> tints.sand
            ReviewState.Rejected -> tints.rose
            else -> tints.violet
        },
        // The team's decision can arrive while the screen is open: its new title is announced.
        liveTitle = true,
        snackbar = snackbar,
        picture = {
            when (state) {
                ReviewState.NeedsChanges -> StatePortrait(profile?.mainPhoto, AppIcons.Pencil, tints.sand, turning = false)
                ReviewState.Rejected -> StatePortrait(profile?.mainPhoto, AppIcons.CloseBold, tints.rose, turning = false)
                else -> StatePortrait(profile?.mainPhoto, AppIcons.Clock, tints.violet, turning = true)
            }
        },
        action = when {
            unread -> null
            state == ReviewState.NeedsChanges -> {
                {
                    // One thing to do at a time: the changes first, then sending them. The other stays within reach.
                    if (edited) {
                        PrimaryButton(brandString(R.string.review_resubmit), onClick = onResubmit, loading = busy)
                        SecondaryButton(brandString(R.string.me_edit), onEdit, Modifier.padding(top = StateLayout.betweenButtons))
                    } else {
                        PrimaryButton(brandString(R.string.me_edit), onClick = onEdit)
                        SecondaryButton(brandString(R.string.review_resubmit), onResubmit, Modifier.padding(top = StateLayout.betweenButtons), enabled = !busy)
                    }
                }
            }
            state == ReviewState.Rejected -> onSupport?.let { support -> { PrimaryButton(brandString(R.string.restricted_contact_support), onClick = support) } }
            fuller -> {
                { PrimaryButton(brandString(R.string.review_fuller), onClick = onEdit) }
            }
            else -> {
                { PrimaryButton(brandString(R.string.review_check), onClick = onCheck, loading = checking || loading) }
            }
        },
        leaving = { LeavingRow(onSignOut, onDelete) },
    ) {
        when {
            unread -> WaitingSteps(Modifier.padding(top = StatePageLayout.overCard))
            waiting -> StepsCard(reviewSteps(), Modifier.padding(top = StatePageLayout.overCard))
            message != null -> TeamNote(
                brandString(if (state == ReviewState.NeedsChanges) R.string.review_changes_label else R.string.restricted_reason),
                message,
                if (state == ReviewState.NeedsChanges) AppIcons.Quote else AppIcons.ShieldAlert,
                if (state == ReviewState.NeedsChanges) tints.sand else tints.rose,
                Modifier.padding(top = StatePageLayout.overCard),
            )
        }
        if (error != null) HelperLine(error, Modifier.padding(top = StateLayout.errorTop), error = true)
        if (!unread) {
            QuietActions(Modifier.padding(top = StateLayout.actionsTop)) {
                if (waiting && fuller) QuietAction(brandString(R.string.review_check), onCheck, icon = AppIcons.Rotate, enabled = !checking && !loading)
                if (onSupport != null && state != ReviewState.Rejected) QuietAction(brandString(R.string.restricted_contact_support), onSupport, icon = AppIcons.Message)
            }
        }
    }
}

/** What happens to a new profile, and where it is now. */
@Composable
private fun reviewSteps(): List<StateStep> = listOf(
    StateStep(AppIcons.Check, brandString(R.string.review_step_sent), stands = StepStands.Done),
    StateStep(AppIcons.Eye, brandString(R.string.review_step_look), brandString(R.string.review_step_look_line), StepStands.Now),
    StateStep(AppIcons.Discover, brandString(R.string.review_step_open), brandString(R.string.review_step_open_line)),
)

/** A profile with nothing left to add. */
private const val WHOLE = 100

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
    // Not kept over a new activity: the question it stands for is not either, and the button would turn for ever.
    var checking by remember { mutableStateOf(false) }
    MaintenancePage(
        message = message,
        checking = checking,
        onRetry = {
            checking = true
            scope.launch {
                try {
                    val fresh = graph.config.refresh()
                    if (fresh != null && !fresh.maintenance.enabled) graph.auth.maintenanceOver()
                } finally {
                    checking = false
                }
            }
        },
        onDelete = deleteUrl?.let { url -> { runCatching { uri.openUri(url) } } },
    )
}

/** The maintenance screen drawn from its parts: see [MaintenanceScreen]. No [onDelete], no deletion link. */
@Composable
fun MaintenancePage(message: String?, checking: Boolean, onRetry: () -> Unit, onDelete: (() -> Unit)?) {
    val tints = AppTheme.template.tints
    StatePage(
        title = brandString(R.string.maintenance_title),
        body = message?.takeIf { it.isNotBlank() } ?: brandString(R.string.maintenance_body),
        wash = tints.sand,
        middle = true,
        picture = { SpotArt(PageIcons.Tools, tints.sand, near = AppIcons.Sparkle, nearTint = tints.violet, far = AppIcons.Heart, farTint = tints.rose) },
        action = { PrimaryButton(brandString(R.string.action_try_again), loading = checking, onClick = onRetry) },
        leaving = onDelete?.let { delete -> { LeavingRow(onSignOut = null, onDelete = delete) } },
    )
}

@Composable
private fun stepErrorTextLocal(error: StepError?): String? = when (error) {
    null -> null
    StepError.Offline -> brandString(R.string.error_offline)
    else -> brandString(R.string.error_generic)
}

/** The state screens on the design's phone (dp). */
private object StateLayout {
    /** The picture of a page that has much to say under it. */
    const val SMALLER = 0.78f
    val labelBottom: Dp = 10.dp
    val buttonTop: Dp = 12.dp
    val betweenButtons: Dp = 8.dp
    val errorTop: Dp = 12.dp
    val actionsTop: Dp = 12.dp

    /** The link under the renewal line (its 48 dp target overhangs these). */
    val linkTop: Dp = 6.dp
    val linkBottom: Dp = 10.dp
}
