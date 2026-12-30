package app.core.feature.settings

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.brand.Market
import app.core.common.Clock
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.auth.CodeError
import app.core.feature.auth.CodePage
import app.core.feature.auth.DialCountry
import app.core.feature.auth.NumberPage
import app.core.feature.auth.OtpEffect
import app.core.feature.auth.OtpFlow
import app.core.feature.auth.OtpState
import app.core.feature.auth.OtpSteps
import app.core.feature.auth.PhoneNumbers
import app.core.feature.auth.defaultCountry
import app.core.feature.onboarding.StepOpening
import app.core.i18n.AppLocales
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.OtpChannel
import app.core.model.PhoneStartRequest
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** What the number change draws. */
data class PhoneChangeUi(
    val otp: OtpState,
    /** The number this phone knew before (E.164): the page says it replaces it. Null: the number is added. */
    val current: String? = null,
    /** The number was kept: the cells show it for a moment. */
    val success: Boolean = false,
    /** Kept and shown: the page closes. */
    val done: Boolean = false,
)

/**
 * Adding or changing the account's phone number from Settings: the sign-in's
 * number and code pages ([OtpFlow]) over `POST /v1/me/phone/start` and
 * `/verify`. A number another account holds is refused once its code is
 * right (409 `conflict`): the code is used up and another number is needed
 * ([CodeError.Taken]). The kept number is remembered for Settings.
 */
class PhoneChangeModel(
    private val api: ServerApi,
    private val clock: Clock,
    private val locale: () -> String,
    /** The SMS Retriever's app hash, or null (the Bazaar build, no Play services). */
    private val appHash: () -> String?,
    defaultCountry: DialCountry,
    /** The account's number as this phone knows it. */
    current: suspend () -> String?,
    /** Keeps the new number (Settings, and the sign-in shown when that was a number). */
    private val remember: suspend (String) -> Unit,
    private val market: Market = Market.ofBuild,
) : ViewModel(), OtpSteps {

    private val _state = MutableStateFlow(PhoneChangeUi(otp = OtpFlow.start(defaultCountry, clock.nowMillis())))
    val state: StateFlow<PhoneChangeUi> = _state.asStateFlow()

    private var ticker: Job? = null

    /** The code asked for last, until the server has answered. */
    private var sending: Job? = null

    init {
        viewModelScope.launch {
            val known = runCatchingUnlessCancelled { current() }.getOrNull() ?: return@launch
            val country = PhoneNumbers.international(known)?.first
            _state.update { ui ->
                // The field starts on the known number's country, unless something was typed meanwhile.
                val otp = if (country != null && ui.otp.phoneInput.isEmpty() && !ui.otp.onCodeStep) ui.otp.copy(country = country) else ui.otp
                ui.copy(current = known, otp = otp)
            }
        }
    }

    override fun phoneChanged(input: String) = updateOtp { OtpFlow.phoneChanged(it, input, oneCountry = market.only != null) }

    override fun countryChanged(country: DialCountry) = updateOtp { OtpFlow.countryChanged(it, country) }

    override fun sendCode(channel: OtpChannel?) {
        val (next, effect) = OtpFlow.send(_state.value.otp.copy(nowMillis = clock.nowMillis()), channel)
        updateOtp { next }
        (effect as? OtpEffect.Send)?.let(::runSend)
    }

    override fun resend(channel: OtpChannel?) {
        val (next, effect) = OtpFlow.resend(OtpFlow.tick(_state.value.otp, clock.nowMillis()), channel)
        updateOtp { next }
        (effect as? OtpEffect.Send)?.let(::runSend)
    }

    private fun runSend(effect: OtpEffect.Send) {
        sending = viewModelScope.launch {
            val hash = runCatchingUnlessCancelled { appHash() }.getOrNull()
            val request = PhoneStartRequest(phone = effect.e164, locale = locale(), channel = effect.channel, smsAppHash = hash)
            runCatchingUnlessCancelled { api.startPhoneChange(request) }
                .onSuccess { challenge ->
                    updateOtp { OtpFlow.sent(it, effect.e164, challenge, clock.nowMillis()) }
                    startTicker()
                }
                .onFailure { error ->
                    updateOtp { OtpFlow.sendFailed(it, error, clock.nowMillis()) }
                    // A refusal with a wait: the button counts it down.
                    if (_state.value.otp.sendBlocked) startTicker()
                }
        }
    }

    override fun codeChanged(input: String) {
        if (_state.value.success) return
        val (next, effect) = OtpFlow.codeChanged(OtpFlow.tick(_state.value.otp, clock.nowMillis()), input)
        updateOtp { next }
        (effect as? OtpEffect.Verify)?.let(::runVerify)
    }

    override fun codeReceived(code: String) {
        if (_state.value.otp.verifying) return
        codeChanged(code)
    }

    override fun retryVerify() {
        val (next, effect) = OtpFlow.retryVerify(OtpFlow.tick(_state.value.otp, clock.nowMillis()))
        updateOtp { next }
        (effect as? OtpEffect.Verify)?.let(::runVerify)
    }

    private fun runVerify(effect: OtpEffect.Verify) {
        val e164 = _state.value.otp.challenge?.e164 ?: return
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.verifyPhoneChange(effect.challengeId, effect.code) }
                .onSuccess { finished(e164) }
                .onFailure { error ->
                    val now = clock.nowMillis()
                    // A refusal is said under the code it is for, not under the next number's.
                    updateOtp { if (it.challenge?.id == effect.challengeId) OtpFlow.verifyFailed(it, error, now, reason = refusal(error, now)) else it }
                }
        }
    }

    private suspend fun finished(e164: String) {
        runCatchingUnlessCancelled { remember(e164) }
        stopTicker()
        _state.update { it.copy(success = true, current = e164, otp = it.otp.copy(verifying = false)) }
        // Long enough to see the code turn green and feel the tick; short enough not to wait for.
        delay(SUCCESS_MS)
        _state.update { it.copy(done = true) }
    }

    /** Back from the code to the number; false on the number (the page closes). */
    override fun back(): Boolean {
        if (!_state.value.otp.onCodeStep || _state.value.success) return false
        // A second code still on its way is for the number being corrected: nobody waits for it here.
        sending?.cancel()
        updateOtp { OtpFlow.changeNumber(it) }
        stopTicker()
        if (_state.value.otp.sendBlocked) startTicker()
        return true
    }

    private fun startTicker() {
        ticker?.cancel()
        ticker = viewModelScope.launch {
            while (isActive) {
                updateOtp { OtpFlow.tick(it, clock.nowMillis()) }
                val otp = _state.value.otp
                if (!otp.onCodeStep && !otp.sendBlocked) break
                delay(TICK_MS)
            }
        }
    }

    private fun stopTicker() {
        ticker?.cancel()
        ticker = null
    }

    private fun updateOtp(transform: (OtpState) -> OtpState) {
        _state.update { it.copy(otp = transform(it.otp)) }
    }

    companion object {
        private const val TICK_MS = 1_000L
        private const val SUCCESS_MS = 450L

        /** The code page's reading of a refusal: the sign-in's, but a number held by another account. */
        internal fun refusal(error: Throwable, nowMillis: Long): CodeError =
            if (error is ApiError.Http && error.code == ProblemCodes.CONFLICT) CodeError.Taken else OtpFlow.codeError(error, nowMillis)
    }
}

/**
 * «شماره‌ی موبایل», over Settings: the number page (its title and one line
 * saying the new number replaces the old one for signing in, or is added),
 * then the code page, both as sign-in shows them, photograph and all; back
 * from the code goes to the number, back from the number closes. Closes by
 * itself once the number is kept.
 */
@Composable
fun PhoneChangeRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    // The language the code's text is asked in is the app's; what is drawn follows the screen's configuration.
    val requestLanguage = AppLocales.current(context)
    val language = screenLanguage()
    val model: PhoneChangeModel = viewModel(
        factory = viewModelFactory {
            initializer {
                val app = context.applicationContext
                PhoneChangeModel(
                    api = graph.api,
                    clock = graph.clock,
                    locale = { requestLanguage.tag },
                    appHash = { graph.auth.smsCodes.appHash(app) },
                    defaultCountry = defaultCountry(app, requestLanguage),
                    current = graph.preferences::phone,
                    remember = graph.preferences::rememberPhone,
                )
            }
        },
    )
    val state by model.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.done) { if (state.done) onBack() }
    BackHandler(enabled = state.otp.onCodeStep && !state.success) { model.back() }

    val reduced = LocalReducedMotion.current
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    AnimatedContent(
        targetState = state.otp.onCodeStep,
        transitionSpec = {
            if (reduced) {
                fadeIn(tween(Motion.REDUCED_MS)) togetherWith fadeOut(tween(Motion.REDUCED_MS))
            } else {
                // The code page comes in from the end side, as a pushed screen does.
                val sign = (if (rtl) -1 else 1) * (if (targetState) 1 else -1)
                (slideInHorizontally(Motion.screen) { it * sign / 4 } + fadeIn(tween(Motion.MEDIUM_MS))) togetherWith
                    (slideOutHorizontally(Motion.screen) { -it * sign / 4 } + fadeOut(tween(Motion.SHORT_MS)))
            }
        },
        label = "phoneChange",
    ) { onCode ->
        if (onCode) {
            CodePage(state.otp, model, language, success = state.success, hero = false, opening = StepOpening(brandString(R.string.auth_code_kicker), R.drawable.signup_code))
        } else {
            NumberPage(
                otp = state.otp,
                steps = model,
                language = language,
                title = brandString(if (state.current != null) R.string.phone_change_title else R.string.auth_phone_title),
                lead = brandString(if (state.current != null) R.string.phone_change_lead else R.string.phone_add_lead),
                onBack = onBack,
                hero = false,
                opening = StepOpening(brandString(if (state.current != null) R.string.phone_change_kicker else R.string.phone_add_kicker), R.drawable.signup_phone),
            )
        }
    }
}
