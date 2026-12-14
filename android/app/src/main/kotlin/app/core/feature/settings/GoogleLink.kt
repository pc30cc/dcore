package app.core.feature.settings

import android.app.Activity
import androidx.annotation.StringRes
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.R
import app.core.model.ProblemCodes
import app.core.model.SignInMethods
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.store.ExternalSignIn
import app.core.store.ExternalSignInResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the «حساب گوگل» row says after an action. */
enum class GoogleLinkMessage(@StringRes val text: Int) {
    Linked(R.string.google_link_done),
    Unlinked(R.string.google_unlink_done),
    InUse(R.string.google_link_in_use),
    OtherLinked(R.string.google_link_other),
    Banned(R.string.google_link_banned),
    NeedsPhone(R.string.google_unlink_needs_phone),
    NoAccount(R.string.google_link_no_account),
    Offline(R.string.error_offline),
    Failed(R.string.google_link_failed),
}

data class GoogleLinkUi(
    /** The account's ways in; null until read (or when the read failed: the row shows no value). */
    val methods: SignInMethods? = null,
    val busy: Boolean = false,
    val confirmUnlink: Boolean = false,
    val message: GoogleLinkMessage? = null,
)

/**
 * Settings → «حساب» → «حساب گوگل» (Play build only: [signIn] is the store's
 * Google sign-in, unavailable on Bazaar): reads the account's ways in when
 * the page opens, adds the Google account the person picks (the sign-in's
 * Credential Manager flow bound to a fresh server nonce), and removes it
 * after a confirmation while a number remains.
 */
class GoogleLinkModel(
    private val api: ServerApi,
    private val signIn: ExternalSignIn,
) : ViewModel() {

    private val _state = MutableStateFlow(GoogleLinkUi())
    val state: StateFlow<GoogleLinkUi> = _state.asStateFlow()

    /** Whether this build offers the row at all. */
    val offered: Boolean get() = signIn.available

    /** Reads the account's ways in (the page opened); a failure leaves the row without a value. */
    fun read() = load(quiet = true)

    private fun load(quiet: Boolean) {
        if (!offered) return
        viewModelScope.launch {
            val failure = try {
                val methods = api.signInMethods()
                _state.update { it.copy(methods = methods) }
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                if (e is ApiError.Network) GoogleLinkMessage.Offline else GoogleLinkMessage.Failed
            }
            if (failure != null && !quiet) _state.update { it.copy(message = failure) }
        }
    }

    /**
     * The row was tapped: add Google when it is not there, else ask before
     * removing it. Before the account's ways in are known nothing is decided:
     * they are read again (and a failure said).
     */
    fun tapped(activity: Activity) {
        val s = _state.value
        if (s.busy) return
        if (s.message != null) _state.update { it.copy(message = null) }
        val methods = s.methods
        when {
            methods == null -> load(quiet = false)
            !methods.google -> link(activity)
            methods.phone == null -> _state.update { it.copy(message = GoogleLinkMessage.NeedsPhone) }
            else -> _state.update { it.copy(confirmUnlink = true) }
        }
    }

    fun cancelUnlink() = _state.update { it.copy(confirmUnlink = false) }

    fun messageShown() = _state.update { it.copy(message = null) }

    private fun link(activity: Activity) {
        _state.update { it.copy(busy = true) }
        viewModelScope.launch {
            val message: GoogleLinkMessage? = try {
                val nonce = api.googleNonce()
                when (val picked = signIn.signIn(activity, nonce.nonce)) {
                    is ExternalSignInResult.Token -> {
                        api.linkGoogle(picked.idToken, nonce.nonceId)
                        _state.update { it.copy(methods = it.methods?.copy(google = true)) }
                        load(quiet = true)
                        GoogleLinkMessage.Linked
                    }
                    ExternalSignInResult.Cancelled -> null
                    ExternalSignInResult.NoAccount -> GoogleLinkMessage.NoAccount
                    else -> GoogleLinkMessage.Failed
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                linkFailure(e)
            }
            _state.update { it.copy(busy = false, message = message ?: it.message) }
        }
    }

    fun unlink() {
        _state.update { it.copy(confirmUnlink = false, busy = true) }
        viewModelScope.launch {
            val message = try {
                api.unlinkGoogle()
                _state.update { it.copy(methods = it.methods?.copy(google = false)) }
                GoogleLinkMessage.Unlinked
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                when {
                    e is ApiError.Network -> GoogleLinkMessage.Offline
                    e is ApiError.Http && e.code == ProblemCodes.CONFLICT && e.problem.reason == LAST_METHOD -> GoogleLinkMessage.NeedsPhone
                    else -> GoogleLinkMessage.Failed
                }
            }
            _state.update { it.copy(busy = false, message = message) }
        }
    }

    private fun linkFailure(e: ApiError): GoogleLinkMessage = when {
        e is ApiError.Network -> GoogleLinkMessage.Offline
        e is ApiError.Http && e.code == ProblemCodes.CONFLICT && e.problem.reason == IN_USE -> GoogleLinkMessage.InUse
        e is ApiError.Http && e.code == ProblemCodes.CONFLICT && e.problem.reason == OTHER_LINKED -> GoogleLinkMessage.OtherLinked
        e is ApiError.Http && e.code == ProblemCodes.PHONE_BANNED -> GoogleLinkMessage.Banned
        else -> GoogleLinkMessage.Failed
    }

    private companion object {
        /** The `conflict` reasons of `POST`/`DELETE /v1/me/google`. */
        const val IN_USE = "google_in_use"
        const val OTHER_LINKED = "google_already_linked"
        const val LAST_METHOD = "last_sign_in_method"
    }
}
