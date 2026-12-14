package app.core.feature.main

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.brand.AppBrand
import app.core.common.runCatchingUnlessCancelled
import app.core.i18n.brandString
import app.core.model.ConsentKind
import app.core.model.EXPLICIT_CONSENT_VERSION
import app.core.model.LegalLinks
import app.core.model.LegalVersions
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.components.HelperLine
import app.core.ui.components.PrimaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.raised
import app.core.ui.theme.AppTheme
import app.core.ui.components.AppDialog
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The texts whose version can be raised after sign-up (`Me.consentsDue`). */
internal val UPDATABLE_TEXTS = listOf(ConsentKind.Terms, ConsentKind.Privacy, ConsentKind.Guidelines)

/** The version of [kind] the server asks for now. */
internal fun LegalVersions.of(kind: ConsentKind): Int = when (kind) {
    ConsentKind.Terms -> terms
    ConsentKind.Privacy -> privacy
    ConsentKind.Guidelines -> guidelines
    else -> EXPLICIT_CONSENT_VERSION
}

data class TermsUpdateState(
    /** The updated texts not accepted yet, in [UPDATABLE_TEXTS]' order. */
    val due: List<ConsentKind> = emptyList(),
    val saving: Boolean = false,
    val failure: TermsFailure? = null,
)

enum class TermsFailure { Offline, Failed }

/**
 * Reads `consentsDue` from `GET /v1/me` (a conditional read, nothing when
 * unchanged) each time the main screens come to the front; «موافقم» accepts
 * each due text at the version the configuration names
 * (`PUT /v1/me/consents/:kind`), then reads again: a version raised in the
 * meantime keeps the card up.
 */
class TermsUpdateModel(private val api: ServerApi, private val versions: () -> LegalVersions) : ViewModel() {

    private val _state = MutableStateFlow(TermsUpdateState())
    val state: StateFlow<TermsUpdateState> = _state.asStateFlow()

    private var reading: Job? = null

    fun check() {
        if (reading?.isActive == true || _state.value.saving) return
        reading = viewModelScope.launch { read() }
    }

    private suspend fun read() {
        // A failed read changes nothing: the card stays as it was, the next resume asks again.
        runCatchingUnlessCancelled { api.me().value }.onSuccess { me ->
            _state.update { it.copy(due = UPDATABLE_TEXTS.filter { kind -> kind in me.consentsDue }) }
        }
    }

    fun accept() {
        val due = _state.value.due
        if (_state.value.saving || due.isEmpty()) return
        _state.update { it.copy(saving = true, failure = null) }
        viewModelScope.launch {
            reading?.cancel()
            val current = versions()
            runCatchingUnlessCancelled { due.forEach { kind -> api.setConsent(kind, current.of(kind), accepted = true) } }
                .onSuccess {
                    _state.update { it.copy(due = emptyList()) }
                    read()
                }
                .onFailure { e -> _state.update { it.copy(failure = if (e is ApiError.Network) TermsFailure.Offline else TermsFailure.Failed) } }
            _state.update { it.copy(saving = false) }
        }
    }
}

/** Over the main screens while an updated text waits to be accepted. */
@Composable
internal fun TermsUpdateGate(onDeleteAccount: () -> Unit) {
    val graph = LocalAppGraph.current
    val model: TermsUpdateModel = viewModel { TermsUpdateModel(graph.api) { graph.config.config.value?.legal?.versions ?: LegalVersions() } }
    val state by model.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.check() }
    if (state.due.isEmpty()) return
    val uri = LocalUriHandler.current
    TermsUpdateDialog(
        state = state,
        legal = config?.legal ?: LegalLinks(),
        onOpen = { url -> runCatching { uri.openUri(url) } },
        onAccept = model::accept,
        onDeleteAccount = onDeleteAccount,
    )
}

/**
 * «قوانین‌مون رو به‌روز کردیم»: what changed, each text a link to read it,
 * «موافقم», and the way out (deleting the account, which always works). Back
 * and taps outside do not close it.
 */
@Composable
internal fun TermsUpdateDialog(
    state: TermsUpdateState,
    legal: LegalLinks,
    onOpen: (String) -> Unit,
    onAccept: () -> Unit,
    onDeleteAccount: () -> Unit,
) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.dialog)
    Dialog(
        onDismissRequest = {},
        properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false, usePlatformDefaultWidth = false),
    ) {
        Box(Modifier.fillMaxWidth().padding(horizontal = TermsLayout.margin), contentAlignment = Alignment.Center) {
            Column(
                Modifier
                    .widthIn(max = TermsLayout.maxWidth)
                    .fillMaxWidth()
                    .raised(shape)
                    .background(t.colors.surfaceDialog, shape)
                    .padding(TermsLayout.padding),
                verticalArrangement = Arrangement.spacedBy(TermsLayout.gap),
            ) {
                Text(brandString(R.string.terms_update_title), style = t.type.h3, color = t.colors.text, modifier = Modifier.semantics { heading() })
                Text(brandString(R.string.terms_update_body), style = t.type.bodySm, color = t.colors.text2)
                Column {
                    state.due.forEach { kind ->
                        val (label, url) = linkOf(kind, legal) ?: return@forEach
                        TextAction(brandString(label), { onOpen(url) }, kind = TextActionKind.Primary)
                    }
                }
                state.failure?.let { failure ->
                    HelperLine(brandString(if (failure == TermsFailure.Offline) R.string.error_offline else R.string.error_generic), error = true)
                }
                PrimaryButton(brandString(R.string.terms_update_agree), onAccept, Modifier.fillMaxWidth(), loading = state.saving)
                TextAction(
                    brandString(R.string.terms_update_delete),
                    onDeleteAccount,
                    modifier = Modifier.align(Alignment.CenterHorizontally),
                    kind = TextActionKind.Neutral,
                )
            }
        }
    }
}

/** The label and the page of an updated text: the configuration's address, else the build's. */
private fun linkOf(kind: ConsentKind, legal: LegalLinks): Pair<Int, String>? = when (kind) {
    ConsentKind.Terms -> R.string.settings_terms to legal.termsUrl.ifBlank { AppBrand.Legal.termsUrl }
    ConsentKind.Privacy -> R.string.settings_privacy_policy to legal.privacyUrl.ifBlank { AppBrand.Legal.privacyUrl }
    ConsentKind.Guidelines -> R.string.onboarding_rules_title to legal.guidelinesUrl.ifBlank { AppBrand.Legal.guidelinesUrl }
    else -> null
}?.takeIf { it.second.isNotBlank() }

/** The card on the design's phone (dp). */
private object TermsLayout {
    val margin = 32.dp
    val maxWidth = 360.dp
    val padding = 24.dp
    val gap = 8.dp
}

/**
 * A warning from the team, as it arrives while the app is open: its reason,
 * then "See details" (the account's status page, where it can be appealed) or OK.
 * Shown once; the status page keeps every one.
 */
@Composable
internal fun WarningNotice(onDetails: () -> Unit) {
    val auth = LocalAppGraph.current.auth
    val warning by auth.warning.collectAsStateWithLifecycle()
    val action = warning ?: return
    WarningDialog(
        reason = action.reasonText,
        onDetails = {
            auth.warningSeen()
            onDetails()
        },
        onDismiss = auth::warningSeen,
    )
}

@Composable
internal fun WarningDialog(reason: String, onDetails: () -> Unit, onDismiss: () -> Unit) {
    AppDialog(
        title = brandString(R.string.standing_warning_notice),
        body = reason.takeIf { it.isNotBlank() },
        confirm = brandString(R.string.standing_details),
        onConfirm = onDetails,
        dismiss = brandString(R.string.action_ok),
        onDismiss = onDismiss,
        destructive = false,
    )
}
