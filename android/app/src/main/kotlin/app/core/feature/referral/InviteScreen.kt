package app.core.feature.referral

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.auth.brandPlural
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.ReferralInfo
import app.core.model.ReferralReward
import app.core.model.WalletItem
import app.core.ui.components.AppBarTitle
import app.core.ui.components.AppTextField
import app.core.ui.components.EmptyState
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.PrimaryButton
import app.core.ui.components.PushedAppBar
import app.core.ui.components.RowEnd
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The Invite screen's state: the account's link and counts, and the code being typed. */
data class InviteState(
    val loading: Boolean = true,
    val failed: Boolean = false,
    val info: ReferralInfo? = null,
    val claiming: Boolean = false,
    /** The last claim's answer: null none yet, "" claimed, else the server's refusal code (or [OFFLINE]). */
    val claimResult: String? = null,
) {
    companion object {
        const val OFFLINE = "offline"
    }
}

class InviteModel(private val referrals: Referrals) : ViewModel() {
    private val _state = MutableStateFlow(InviteState())
    val state: StateFlow<InviteState> = _state.asStateFlow()

    fun load() {
        _state.update { it.copy(loading = it.info == null, failed = false) }
        viewModelScope.launch {
            val info = runCatchingUnlessCancelled { referrals.info() }.getOrNull()
            _state.update { if (info != null) it.copy(loading = false, info = info) else it.copy(loading = false, failed = it.info == null) }
        }
    }

    fun claim(code: String) {
        if (_state.value.claiming) return
        _state.update { it.copy(claiming = true, claimResult = null) }
        viewModelScope.launch {
            val outcome = referrals.claim(code)
            val result = when (outcome) {
                ClaimOutcome.Claimed -> ""
                is ClaimOutcome.Refused -> outcome.code
                ClaimOutcome.Offline -> InviteState.OFFLINE
            }
            _state.update { state ->
                // Claimed (or too late, or already invited): the field goes away.
                val closed = result == "" || result == Referrals.TOO_LATE || result == Referrals.CLAIMED
                state.copy(claiming = false, claimResult = result, info = if (closed) state.info?.copy(claimUntil = null) else state.info)
            }
        }
    }
}

/**
 * Invite friends: what both people get, the link with Share (the system's
 * share sheet) and Copy, how many joined and were rewarded, and, while this
 * account may still claim one, a field for the code of whoever invited it.
 */
@Composable
fun InviteRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val model: InviteModel = viewModel(factory = viewModelFactory { initializer { InviteModel(graph.referrals) } })
    val state by model.state.collectAsStateWithLifecycle()
    LaunchedEffect(model) { model.load() }
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val shareTitle = brandString(R.string.invite_share_title)
    val shareText = state.info?.let { brandString(R.string.invite_share_text, it.link) }
    InviteScreen(
        state = state,
        onBack = onBack,
        onRetry = model::load,
        onShare = {
            val text = shareText ?: return@InviteScreen
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
            runCatching { context.startActivity(Intent.createChooser(send, shareTitle)) }
        },
        onCopy = { state.info?.link?.let { clipboard.setText(AnnotatedString(it)) } },
        onClaim = model::claim,
    )
}

@Composable
fun InviteScreen(
    state: InviteState,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onShare: () -> Unit,
    onCopy: () -> Unit,
    onClaim: (String) -> Unit,
) {
    PagePhotoBox(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            PushedAppBar(onBack = onBack) { AppBarTitle(brandString(R.string.invite_title)) }
            val info = state.info
            when {
                info != null && info.enabled -> InviteBody(info, state, onShare, onCopy, onClaim)
                info != null -> EmptyState(brandString(R.string.invite_closed), Modifier.weight(1f).fillMaxWidth(), photo = R.drawable.empty_requests)
                state.failed -> EmptyState(
                    brandString(R.string.error_generic),
                    Modifier.weight(1f).fillMaxWidth(),
                    action = brandString(R.string.invite_retry),
                    onAction = onRetry,
                )
                else -> Spacer(Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun InviteBody(info: ReferralInfo, state: InviteState, onShare: () -> Unit, onCopy: () -> Unit, onClaim: (String) -> Unit) {
    val t = AppTheme.template
    val language = screenLanguage()
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    var copied by remember { mutableStateOf(false) }
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(start = Space.gutter, end = Space.gutter, top = InviteLayout.top, bottom = bottom + InviteLayout.top),
        verticalArrangement = Arrangement.spacedBy(InviteLayout.gap),
    ) {
        Text(rewardLine(info), style = t.type.h2, color = t.colors.text)
        Text(brandString(R.string.invite_how), style = t.type.body, color = t.colors.text2)
        val shape = RoundedCornerShape(t.radii.field)
        SelectionContainer {
            Text(
                info.link,
                style = t.type.body.copy(textDirection = TextDirection.Ltr),
                color = t.colors.text,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(t.colors.surfaceField, shape)
                    .padding(horizontal = 16.dp, vertical = 14.dp)
                    .testTag(LINK_TAG),
            )
        }
        PrimaryButton(brandString(R.string.invite_share), onShare)
        SecondaryButton(
            brandString(if (copied) R.string.invite_copied else R.string.invite_copy),
            {
                onCopy()
                copied = true
            },
        )
        SettingsGroup {
            SettingsRow(brandString(R.string.invite_joined), value = Numerals.format(info.invited, language), end = RowEnd.None)
            SettingsRow(brandString(R.string.invite_rewarded), value = Numerals.format(info.rewarded, language), end = RowEnd.None, divider = true)
        }
        if (info.claimUntil != null) ClaimField(state, onClaim)
        state.claimResult?.takeIf { it.isEmpty() }?.let {
            Text(brandString(R.string.invite_claimed), style = t.type.bodySm, color = t.colors.text2)
        }
    }
}

@Composable
private fun ClaimField(state: InviteState, onClaim: (String) -> Unit) {
    var code by rememberSaveable { mutableStateOf("") }
    val error = when (state.claimResult) {
        null, "" -> null
        Referrals.SELF -> brandString(R.string.invite_code_self)
        Referrals.CODE_UNKNOWN -> brandString(R.string.invite_code_unknown)
        InviteState.OFFLINE -> brandString(R.string.error_offline)
        else -> brandString(R.string.invite_code_unknown)
    }
    Column(verticalArrangement = Arrangement.spacedBy(InviteLayout.fieldGap)) {
        AppTextField(
            value = code,
            onValueChange = { code = it.take(CODE_FIELD_MAX) },
            label = brandString(R.string.invite_code_label),
            placeholder = brandString(R.string.invite_code_placeholder),
            error = error,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false),
            modifier = Modifier.testTag(CODE_TAG),
        )
        SecondaryButton(
            brandString(R.string.invite_code_apply),
            { onClaim(code) },
            enabled = code.isNotBlank() && !state.claiming,
        )
    }
}

/** «هر دوتون ۱ بوست می‌گیرید», or each side's when they differ. */
@Composable
private fun rewardLine(info: ReferralInfo): String {
    val inviter = info.rewards.inviter?.let { rewardText(it) }
    val invitee = info.rewards.invitee?.let { rewardText(it) }
    return when {
        inviter != null && inviter == invitee -> brandString(R.string.invite_reward_both, inviter)
        inviter != null && invitee != null -> brandString(R.string.invite_reward_each, inviter, invitee)
        inviter != null -> brandString(R.string.invite_reward_you, inviter)
        else -> brandString(R.string.invite_title)
    }
}

@Composable
private fun rewardText(reward: ReferralReward): String? {
    val language = screenLanguage()
    val quantity = reward.quantity.takeIf { it > 0 } ?: return null
    val count = Numerals.format(quantity, language)
    val plural = when (reward.item) {
        WalletItem.Superlike -> R.plurals.packs_quantity_superlike
        WalletItem.Boost -> R.plurals.packs_quantity_boost
        WalletItem.Spotlight -> R.plurals.packs_quantity_spotlight
        WalletItem.Dm -> R.plurals.packs_quantity_dm
        WalletItem.Unknown -> return null
    }
    return brandPlural(plural, quantity, count)
}

const val LINK_TAG = "invite.link"
const val CODE_TAG = "invite.code"
private const val CODE_FIELD_MAX = 16

private object InviteLayout {
    val top = 20.dp
    val gap = 16.dp
    val fieldGap = 8.dp
}
