package app.core.feature.settings

import androidx.annotation.StringRes
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.R
import app.core.common.Clock
import app.core.common.runCatchingUnlessCancelled
import app.core.billing.RestoreOutcome
import app.core.feature.auth.AuthGate
import app.core.feature.onboarding.StepError
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.RestoreNotice
import app.core.feature.paywall.notice
import app.core.model.Me
import app.core.model.NotificationPrefs
import app.core.model.NotificationPrefsPatch
import app.core.model.ProblemCodes
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** What Settings draws: the account's switches as the server last said, while a write is out the value it asks for. */
data class SettingsUi(
    /** The account as last read: this phone's copy until the server answers. */
    val me: Me? = null,
    /** Why there is no [me] at all: it could not be read, and this phone holds no copy. */
    val unread: StepError? = null,
    val notifications: NotificationPrefs? = null,
    val settings: Settings? = null,
    /** The switches are the account's own (the first read answered): until then they are drawn but cannot be moved. */
    val loaded: Boolean = false,
    /** What the account was signed in with on this phone (E.164 or an address), when it saw the sign-in. */
    val signedInAs: String? = null,
    /** The account's number (E.164) as this phone last saw it, for «شماره‌ی موبایل». */
    val phone: String? = null,
    /** An export being asked for or read. */
    val exporting: Boolean = false,
    /** Restore purchases is asking the store and the server. */
    val restoring: Boolean = false,
    /** What the last restore found, said under its row until the next one. */
    val restoreNotice: RestoreNotice? = null,
)

/** What Settings tells the person once (a snackbar), or a link the screen opens. */
sealed interface SettingsEvent {
    data class Notice(@param:StringRes val text: Int) : SettingsEvent

    /** The data export is ready: open its link. */
    data class Open(val url: String) : SettingsEvent

    /** A plan feature is needed for this: the plans, opened for [entry]. */
    data class NeedsPlan(val entry: PaywallEntry) : SettingsEvent

    /** A new home or a trip was kept: back from the city list to «موقعیت». */
    data object PlaceSaved : SettingsEvent

    /** The phone could not tell where it is: the city list. */
    data object PickCity : SettingsEvent
}

/**
 * Settings' account work: the notification groups (`PATCH
 * /v1/me/notifications`), the privacy switches (`PATCH /v1/me/settings`;
 * incognito needs the plan feature, the server answers
 * `entitlement_required` otherwise), the data export (`GET`/`POST
 * /v1/me/export`, once a week) and signing out here or everywhere. A switch
 * moves at once and goes back if the server refuses it. The switches wait
 * for the account's own values ([SettingsUi.loaded]), drawn as this phone
 * last read them meanwhile; a read that failed is tried again when a sheet
 * with switches opens ([ensureLoaded]), and says why if it fails again. The
 * place (home city and trips) is [place]'s. Restore purchases runs the
 * paywall's restore ([restore]) and keeps its answer as the paywall says it
 * ([RestoreNotice]).
 */
class SettingsModel(
    private val api: ServerApi,
    private val gate: AuthGate,
    private val clock: Clock,
    private val signedInAs: suspend () -> String? = { null },
    /** Where the Offers writes run: the app's holder, so they outlive this screen (a model of its own without one). */
    offers: OffersConsent? = null,
    /** The home or a trip changed: the deck is for another place now. */
    onPlaceChanged: () -> Unit = {},
    /** Snooze went on or off: the deck is shown or paused now. */
    private val onSnoozeChanged: () -> Unit = {},
    private val phone: suspend () -> String? = { null },
    /** The paywall's restore: every purchase the store holds, sent to the server. */
    private val restore: suspend () -> RestoreOutcome,
) : ViewModel() {
    private val _state = MutableStateFlow(SettingsUi())
    val state: StateFlow<SettingsUi> = _state.asStateFlow()
    private val _events = Channel<SettingsEvent>(Channel.BUFFERED)
    val events: Flow<SettingsEvent> = _events.receiveAsFlow()

    private var reading: Job? = null

    /** An open sheet waits for the account: when it cannot be read, the person is told why the switches stand still. */
    private var awaited = false

    /** «موقعیت»: see [PlaceSettings]. Declared before `init`, which reads the account. */
    val place = PlaceSettings(api, viewModelScope, emit = { _events.trySend(it) }, onChanged = onPlaceChanged)

    // The Offers switch: its writes, and the value the server last said (the account's read, or a consent
    // write's answer). Declared before `init`, which reads the account.
    private val offersConsent = offers ?: OffersConsent(api, viewModelScope)
    private var offersSaved = false

    // Moved by each write of a switch, going out and answered: a read that was out meanwhile says what the switches were before.
    private var writes = 0
    private var writing = 0

    init {
        readIdentity()
        load()
    }

    /**
     * The tab came to the front: the account is read again (it may have changed on another phone or on another
     * screen), and what the last restore said is gone. The model lives as long as the tabs do.
     */
    fun opened() {
        readIdentity()
        place.opened()
        load()
        _state.update { if (it.restoring) it else it.copy(restoreNotice = null) }
    }

    /** Back from the number change: what the account signs in with may have changed. */
    fun readIdentity() {
        viewModelScope.launch {
            val identity = runCatchingUnlessCancelled { signedInAs() }.getOrNull()
            val number = runCatchingUnlessCancelled { phone() }.getOrNull()
            _state.update { it.copy(signedInAs = identity, phone = number) }
        }
    }

    fun load() {
        if (reading?.isActive == true) return
        val asked = writes
        _state.update { it.copy(unread = null) }
        reading = viewModelScope.launch {
            if (_state.value.me == null) runCatchingUnlessCancelled { api.cachedMe() }.getOrNull()?.let(::remembered)
            runCatchingUnlessCancelled { api.me().value }.onSuccess { me ->
                val current = asked == writes && writing == 0
                if (current) me.notifications?.let { offersSaved = it.offers }
                place.read(me.location)
                awaited = false
                _state.update {
                    it.copy(
                        me = me,
                        notifications = if (current || it.notifications == null) me.notifications ?: it.notifications else it.notifications,
                        settings = if (current || it.settings == null) me.profile?.settings ?: it.settings else it.settings,
                        loaded = true,
                    )
                }
            }.onFailure { e ->
                val offline = e is ApiError.Network
                if (_state.value.me == null) _state.update { it.copy(unread = if (offline) StepError.Offline else StepError.Failed) }
                if (awaited) {
                    awaited = false
                    _events.send(SettingsEvent.Notice(if (offline) R.string.error_offline else R.string.error_generic))
                }
            }
        }
    }

    /** This phone's own copy of the account, shown until the server answers; the switches still wait for the answer. */
    private fun remembered(me: Me) {
        me.location?.let(place::read)
        _state.update { it.copy(me = me, notifications = it.notifications ?: me.notifications, settings = it.settings ?: me.profile?.settings) }
    }

    private suspend fun <T> written(write: suspend () -> T): Result<T> {
        writes += 1
        writing += 1
        return try {
            runCatchingUnlessCancelled { write() }
        } finally {
            writing -= 1
        }
    }

    /** A sheet with switches is opening: read the account again if the first read never answered, and say why if it cannot be. */
    fun ensureLoaded() {
        if (_state.value.loaded) return
        awaited = true
        load()
    }

    /**
     * One notification switch (or several, as [patch] names them): shown at
     * once, then as saved. Offers is not this write's (it keeps what its
     * switch shows now); a failure puts back only what [patch] moved.
     */
    fun setNotifications(patch: NotificationPrefsPatch) {
        val before = _state.value.notifications ?: NotificationPrefs()
        _state.update { it.copy(notifications = (it.notifications ?: before).moved(patch)) }
        viewModelScope.launch {
            written { api.updateNotifications(patch) }
                .onSuccess { saved -> _state.update { it.copy(notifications = saved.copy(offers = it.notifications?.offers ?: saved.offers)) } }
                .onFailure { e ->
                    _state.update { it.copy(notifications = (it.notifications ?: before).movedBack(patch, before)) }
                    _events.send(SettingsEvent.Notice(failureText(e)))
                }
        }
    }

    private fun NotificationPrefs.moved(p: NotificationPrefsPatch) = copy(
        messages = p.messages ?: messages,
        matches = p.matches ?: matches,
        likes = p.likes ?: likes,
        calls = p.calls ?: calls,
        previews = p.previews ?: previews,
    )

    private fun NotificationPrefs.movedBack(p: NotificationPrefsPatch, before: NotificationPrefs) = copy(
        messages = if (p.messages != null) before.messages else messages,
        matches = if (p.matches != null) before.matches else matches,
        likes = if (p.likes != null) before.likes else likes,
        calls = if (p.calls != null) before.calls else calls,
        previews = if (p.previews != null) before.previews else previews,
    )

    /**
     * «پیشنهادها»: the marketing consent (`PUT /v1/me/consents/marketing_push`,
     * version [MARKETING_CONSENT_VERSION]), which the server keeps the offers
     * notifications in step with; no notifications PATCH is sent for it. The
     * switch moves at once and then shows what the server recorded; a refusal
     * puts it back and says why. Writes go out one at a time, in the order of
     * the taps, and only the last tap's answer is shown. They run in
     * [OffersConsent], so closing Settings does not stop one that is out.
     */
    fun setOffers(on: Boolean) {
        _state.update { it.copy(notifications = (it.notifications ?: NotificationPrefs()).copy(offers = on)) }
        writes += 1
        offersConsent.set(on) { result, last ->
            writes += 1
            result
                .onSuccess { recorded ->
                    offersSaved = recorded
                    if (last) _state.update { it.copy(notifications = (it.notifications ?: NotificationPrefs()).copy(offers = recorded)) }
                }
                .onFailure { e ->
                    if (!last) return@onFailure
                    val saved = offersSaved
                    _state.update { it.copy(notifications = (it.notifications ?: NotificationPrefs()).copy(offers = saved)) }
                    // Never waits: this runs in OffersConsent's lock, possibly after the screen (and its reader) is gone.
                    _events.trySend(SettingsEvent.Notice(failureText(e)))
                }
        }
    }

    /** One privacy switch; [patch] names it. */
    fun setPrivacy(patch: SettingsPatch) {
        val before = _state.value.settings ?: Settings()
        _state.update {
            it.copy(
                settings = before.copy(
                    incognito = patch.incognito ?: before.incognito,
                    hideAge = patch.hideAge ?: before.hideAge,
                    hideDistance = patch.hideDistance ?: before.hideDistance,
                    showOnline = patch.showOnline ?: before.showOnline,
                    showBirthday = patch.showBirthday ?: before.showBirthday,
                    snoozed = patch.snoozed ?: before.snoozed,
                ),
            )
        }
        viewModelScope.launch {
            written { api.updateSettings(patch) }
                .onSuccess { saved ->
                    _state.update { it.copy(settings = saved) }
                    if (patch.snoozed != null) onSnoozeChanged()
                }
                .onFailure { e ->
                    _state.update { it.copy(settings = before) }
                    if ((e as? ApiError.Http)?.code == ProblemCodes.ENTITLEMENT_REQUIRED) {
                        _events.send(SettingsEvent.NeedsPlan(PaywallEntry.INCOGNITO))
                    } else {
                        _events.send(SettingsEvent.Notice(failureText(e)))
                    }
                }
        }
    }

    private val dataExport = DataExport(api, clock)

    /** The data export: see [DataExport]. */
    fun export() {
        if (_state.value.exporting) return
        _state.update { it.copy(exporting = true) }
        viewModelScope.launch {
            val event = dataExport.run()
            _state.update { it.copy(exporting = false) }
            _events.send(event)
        }
    }

    /**
     * Restore purchases: once at a time; the answer is the paywall's line
     * ([RestoreOutcome.notice]), and a failure that is not the store's own
     * answer reads as [RestoreNotice.FAILED].
     */
    fun restorePurchases() {
        if (_state.value.restoring) return
        _state.update { it.copy(restoring = true, restoreNotice = null) }
        viewModelScope.launch {
            val notice = runCatchingUnlessCancelled { restore() }.map { it.notice() }.getOrDefault(RestoreNotice.FAILED)
            _state.update { it.copy(restoring = false, restoreNotice = notice) }
        }
    }

    private var signingOut = false

    /**
     * Once: a second tap while the first sign-out is on its way does nothing.
     * [everywhere] that the server could not take keeps the person signed in
     * and says why.
     */
    fun signOut(everywhere: Boolean = false) {
        if (signingOut) return
        signingOut = true
        viewModelScope.launch {
            try {
                gate.signOut(allSessions = everywhere)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _events.send(SettingsEvent.Notice(if (e is ApiError.Network) R.string.error_offline else R.string.error_generic))
            } finally {
                signingOut = false
            }
        }
    }

    @StringRes
    private fun failureText(e: Throwable): Int = if (e is ApiError.Network) R.string.error_offline else R.string.settings_save_failed
}

/** The version of the Offers switch's words that `marketing_push` is recorded under (the server's `MARKETING_CONSENT_VERSION`). */
const val MARKETING_CONSENT_VERSION: Int = 1
