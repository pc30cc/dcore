package app.core.feature.referral

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.settings.SettingsLayout
import app.core.i18n.brandString
import app.core.model.ReferralInfo
import app.core.model.ReferralQualify
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.HelperLine
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.SettingsRow
import app.core.ui.components.SheetBody
import app.core.ui.components.Unfolding
import app.core.ui.components.evenLines
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import java.time.Instant

/**
 * «کد دعوت داری؟» in Settings, as a row under others: there while invites
 * are open and this person may still give the code of whoever invited them,
 * and gone, without a question to the server, once they have or the days
 * for it are over.
 */
@Composable
fun InviteCodeRow() {
    val graph = LocalAppGraph.current
    val config by graph.config.config.collectAsStateWithLifecycle()
    val open = config?.referral?.enabled == true
    val referrals = graph.referrals
    val info by referrals.known.collectAsStateWithLifecycle()
    LaunchedEffect(referrals, open) { if (open) referrals.mayClaim() }
    var asking by rememberSaveable { mutableStateOf(false) }
    // It stays under its own sheet, which still has something to say: the good news, or that invites were closed meanwhile.
    Unfolding(open && info?.claimUntil?.isAfter(rememberMinuteNow()) == true || asking) {
        SettingsRow(
            brandString(R.string.invite_code_label),
            icon = InviteIcons.Ticket,
            tint = AppTheme.template.tints.rose,
            divider = true,
            minHeight = SettingsLayout.row,
            onClick = { asking = true },
        )
    }
    if (asking) InviteCodeSheet(onClose = { asking = false })
}

/** The field for a friend's code on a sheet, over the invite page and over Settings. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun InviteCodeSheet(onClose: () -> Unit) {
    val graph = LocalAppGraph.current
    val model: CodeModel = viewModel(factory = viewModelFactory { initializer { CodeModel(graph.referrals, createSavedStateHandle(), graph.appScope) } })
    val state by model.state.collectAsStateWithLifecycle()
    // Once for each time it is opened, not again for a turn of the phone.
    var opened by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        if (!opened) model.open()
        opened = true
    }
    AppBottomSheet(onDismissRequest = onClose, dismissible = !state.sending) {
        InviteCodeBody(state, model::write, model::paste, onSend = { model.send() })
    }
}

/** What stands on the sheet: the coupon with what there is to say about it, and one button, which closes the sheet once there is nothing left to give. */
@Composable
internal fun InviteCodeBody(state: CodeState, onWrite: (String) -> Unit, onPaste: (String) -> Unit, onSend: () -> Unit) {
    val close = LocalSheetClose.current
    val done = state.saved || state.over
    SheetBody(
        title = brandString(if (state.saved) R.string.invite_claimed else R.string.invite_code_label),
        body = if (state.saved) giftToCome(state.info) else brandString(R.string.invite_code_body),
        action = brandString(if (done) R.string.action_ok else R.string.invite_code_apply),
        onAction = { if (done) close {} else onSend() },
        actionEnabled = done || state.whole,
        actionLoading = state.sending,
    ) {
        Column(Modifier.fillMaxWidth().padding(top = Space.sm), horizontalAlignment = Alignment.CenterHorizontally) {
            InviteCodeField(state, onWrite, onSend, ready = true)
            UnderCode(state, onPaste) { state.info?.claimUntil?.let { HelperLine(untilWhen(it)) } }
        }
    }
}

/** «عکست که تأیید بشه، یه بوست می‌گیری», where the code brings its new owner something. */
@Composable
internal fun giftToCome(info: ReferralInfo?): String? {
    val gift = info?.rewards?.invitee?.let { rewardText(it) } ?: return null
    return brandString(if (info.qualify == ReferralQualify.Verified) R.string.invite_claimed_face else R.string.invite_claimed_photo, gift)
}

/** «تا ۱۴ دی وقت داری ثبتش کنی.» */
@Composable
internal fun untilWhen(until: Instant): String {
    val clock = rememberChatClock()
    return brandString(R.string.invite_code_until, clock.day(clock.date(until), rememberToday(rememberMinuteNow())))
}

/** Under the coupon: what went wrong, else the [hint]; and the way to paste while the code is not whole. */
@Composable
internal fun UnderCode(state: CodeState, onPaste: (String) -> Unit, hint: @Composable () -> Unit) {
    val problem = state.problem?.let { brandString(it.words) }
    Row(
        Modifier.widthIn(max = TicketLayout.widest).fillMaxWidth().heightIn(min = Space.minTouch),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.sm),
    ) {
        Box(Modifier.weight(1f).padding(vertical = Space.sm)) {
            when {
                state.saved -> Said(brandString(R.string.invite_claimed), giftToCome(state.info))
                problem != null && state.kept -> KeptLine("$problem ${brandString(R.string.invite_code_later)}")
                problem != null -> HelperLine(problem, error = true)
                else -> hint()
            }
        }
        if (!state.whole && !state.saved && !state.over) PasteAction(onPaste)
    }
}

/** What became of a code that did not get through: nobody's fault, so not in red, but news all the same, and read aloud. */
@Composable
private fun KeptLine(text: String) {
    val t = AppTheme.template
    Text(text, style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
}

/** The title over the coupon changes once a code is saved, which a screen reader does not say by itself: this makes it. */
@Composable
private fun Said(vararg lines: String?) {
    val text = lines.filterNotNull().joinToString(". ")
    Spacer(
        Modifier.fillMaxWidth().height(1.dp).semantics {
            liveRegion = LiveRegionMode.Polite
            contentDescription = text
        },
    )
}
