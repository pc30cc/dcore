package app.core.feature.referral

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.onboarding.Gap
import app.core.feature.onboarding.OnboardingLayout
import app.core.feature.onboarding.OnboardingPage
import app.core.feature.onboarding.StepOpening
import app.core.feature.settings.PageIcons
import app.core.i18n.brandString
import app.core.model.ReferralInfo
import app.core.ui.components.PrimaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.evenLines
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.delay

/**
 * «کد دعوت داری؟», the last question of sign-up, just ahead of its rules
 * («آخرین قدم»), for whoever a friend sent here. A code that came with a link
 * is in the field already and saved by itself. Nobody is held up: without a
 * code it is one touch on, a code that does not get through is kept and sent
 * later, and where invites are closed, or no code can be given, [onDone] is
 * called at once.
 */
@Composable
fun InviteCodeStep(onDone: () -> Unit) {
    val graph = LocalAppGraph.current
    val model: CodeModel = viewModel(factory = viewModelFactory { initializer { CodeModel(graph.referrals, createSavedStateHandle(), graph.appScope) } })
    val state by model.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    // Null for the moment the phone needs to know it again after its process was gone.
    val open = config?.let { it.referral.enabled }
    var left by remember { mutableStateOf(false) }
    val leave = {
        if (!left) {
            left = true
            onDone()
        }
    }
    LaunchedEffect(open) {
        when (open) {
            true -> model.arrive(onNothing = leave)
            false -> leave()
            null -> Unit
        }
    }
    InviteCodeQuestion(
        state = state,
        onWrite = model::write,
        onPaste = model::paste,
        onSend = { model.send(keeps = true) },
        onNone = {
            model.drop()
            leave()
        },
        onDone = leave,
    )
}

@Composable
internal fun InviteCodeQuestion(
    state: CodeState,
    onWrite: (String) -> Unit,
    onPaste: (String) -> Unit,
    onSend: () -> Unit,
    onNone: () -> Unit,
    onDone: () -> Unit,
) {
    val done = state.saved || state.over
    // An answer that takes long is not waited for: the code is on the phone too, and is sent on by itself.
    var long by remember { mutableStateOf(false) }
    LaunchedEffect(state.sending) {
        long = false
        if (state.sending) {
            delay(LONG_MS)
            long = true
        }
    }
    OnboardingPage(
        title = brandString(if (state.saved) R.string.invite_claimed else R.string.invite_code_label),
        // The photograph of the rules, which follow: the way in to them begins here.
        opening = StepOpening(brandString(R.string.invite_ticket_label), R.drawable.signup_rules),
        subtitle = if (state.saved) giftToCome(state.info) else brandString(R.string.invite_code_body),
        actions = {
            // A code that waits on the phone is taken care of: the way on comes first, and does not forget it.
            if (done || state.kept) {
                PrimaryButton(brandString(R.string.onboarding_continue), onDone)
            } else {
                PrimaryButton(brandString(R.string.invite_code_apply), onSend, enabled = state.whole, loading = state.sending)
            }
            if (done) return@OnboardingPage
            Gap(Space.xs)
            if (state.kept) {
                TextAction(brandString(R.string.action_try_again), onSend, kind = TextActionKind.Neutral)
            } else if (long) {
                TextAction(brandString(R.string.onboarding_continue), onDone, kind = TextActionKind.Neutral)
            } else {
                TextAction(brandString(R.string.invite_code_skip), onNone, kind = TextActionKind.Neutral, enabled = !state.sending)
            }
        },
    ) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            Gap(OnboardingLayout.nameTop)
            InviteCodeField(state, onWrite, onSend)
            UnderCode(state, onPaste) { WhatItBrings(state.info) }
        }
    }
}

/** «این بلیت یه بوست هدیه داره», where it has one. */
@Composable
private fun WhatItBrings(info: ReferralInfo?) {
    val t = AppTheme.template
    val gift = info?.rewards?.invitee?.let { rewardText(it) } ?: return
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
        Icon(PageIcons.Gift, contentDescription = null, tint = t.tints.sand.ink, modifier = Modifier.size(GIFT))
        Text(brandString(R.string.invite_ticket_gift, gift), style = t.type.bodySm.evenLines(), color = t.colors.text2)
    }
}

private val GIFT = 18.dp

/** How long somebody waits for the answer before the way on is theirs again. */
private const val LONG_MS = 4_000L
