package app.core.feature.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.card.rememberNumbers
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.Id
import app.core.model.PublicUid
import app.core.model.ReportReason
import app.core.model.WalletItem
import app.core.sync.ChatMessage
import app.core.ui.components.PrimaryButton
import app.core.ui.components.SecondaryButton
import app.core.ui.components.TextAction
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space

/**
 * The thread with someone not matched yet ([peerId], or whoever sent
 * [requestId]): the same screen as any conversation. [onOpenChat] takes over
 * once it is one.
 */
@Composable
fun FirstChatRoute(peerId: PublicUid?, requestId: Id?, onBack: () -> Unit, onOpenChat: (Id) -> Unit) {
    val graph = LocalAppGraph.current
    val vm: FirstChatViewModel = viewModel(key = "first:${peerId ?: requestId}") {
        FirstChatViewModel(peerId, requestId, graph.chat.sync, graph.entitlements, { graph.api.profile(it) })
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    val paywall by rememberUpdatedState(LocalPaywall.current)
    val back by rememberUpdatedState(onBack)
    val open by rememberUpdatedState(onOpenChat)
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.visible(true) }
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { vm.visible(false) }
    LaunchedEffect(vm) { vm.seenRequests.collect { ids -> ids.forEach(graph.push.notifications::clearRequest) } }
    LaunchedEffect(state.left) { if (state.left) back() }
    LaunchedEffect(vm) { vm.opened.collect { open(it) } }
    LaunchedEffect(vm) { vm.outOfMessages.collect { paywall.packs(WalletItem.Dm, PaywallEntry.MESSAGES) } }
    val actions = remember(vm) {
        object : ChatActions {
            override fun back() = back()
            override fun send(text: String) = vm.send(text)
            override fun typed() = Unit
            override fun retry(message: ChatMessage) = vm.retry(message)
            override fun delete(message: ChatMessage) = vm.delete(message)
            override fun sendAnyway(message: ChatMessage) = Unit
            override fun react(message: ChatMessage, emoji: String, current: String?) = Unit
            override fun unsend(message: ChatMessage) = Unit
            override fun copied() = vm.copied()
            override fun nearTop(shownRows: Int) = Unit
            override fun retryOlder() = Unit
            override fun reload() = vm.open()
            override fun openProfile() = vm.openProfile()
            override fun closeProfile() = vm.closeProfile()
            override fun setMuted(muted: Boolean) = Unit
            override fun unmatch() = Unit
            override fun block() = vm.block()
            override fun report(reason: ReportReason, details: String?, block: Boolean, message: ChatMessage?) = vm.report(reason, details, block)
            override fun reportPhoto(photoId: Id, reason: ReportReason, details: String?, block: Boolean) =
                vm.reportPhoto(photoId, reason, details, block)
            override fun noticeShown(id: Long) = vm.noticeShown(id)
            override fun hideCaution(message: ChatMessage) = vm.hideCaution(message)
            override fun acceptFirst() = vm.accept()
            override fun declineFirst() = vm.decline()
            override fun withdrawFirst() = vm.withdraw()
        }
    }
    ChatScreen(
        state = state,
        actions = actions,
        messageMax = config?.limits?.messageMax ?: DEFAULT_MESSAGE_MAX,
        catalog = config?.catalog ?: Catalog(),
    )
}

/**
 * Over the composer: «رد» and «قبول» for theirs (writing an answer accepts
 * too); for the account's own, how many more it can send, with the packs a
 * tap away once few are left.
 */
@Composable
internal fun FirstBar(first: FirstContact, busy: Boolean, actions: ChatActions) {
    val t = AppTheme.template
    val number = rememberNumbers()
    val paywall = LocalPaywall.current
    when {
        first.theirs -> Row(
            Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, top = FirstLayout.top),
            horizontalArrangement = Arrangement.spacedBy(FirstLayout.gap),
        ) {
            SecondaryButton(brandString(R.string.requests_decline), actions::declineFirst, Modifier.weight(1f), enabled = !busy, medium = true)
            PrimaryButton(brandString(R.string.requests_accept), actions::acceptFirst, Modifier.weight(1f), enabled = !busy, medium = true)
        }
        first.full -> Unit
        first.left != null && first.left <= FEW_LEFT -> Row(
            Modifier.fillMaxWidth().heightIn(min = FirstLayout.line).padding(start = Space.gutter, end = Space.gutter, top = FirstLayout.top),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(FirstLayout.gap),
        ) {
            Text(
                if (first.left == 0) brandString(R.string.first_none_left) else brandString(R.string.first_left, number(first.left)),
                style = t.type.bodySm,
                color = t.colors.text2,
                modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
            )
            TextAction(brandString(R.string.request_quota_buy), { paywall.packs(WalletItem.Dm, PaywallEntry.MESSAGES) })
        }
    }
}

/** In the composer's place once the request holds all it may. */
@Composable
internal fun FirstFullBar() {
    val t = AppTheme.template
    Column(Modifier.fillMaxWidth().padding(horizontal = Space.gutter, vertical = FirstLayout.fullPad)) {
        Text(brandString(R.string.request_full), style = t.type.bodySm, color = t.colors.text2, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
    }
}

/** From this many left on, the line over the composer says so. */
private const val FEW_LEFT = 5

private object FirstLayout {
    val top = 8.dp
    val gap = 10.dp
    val line = 40.dp
    val fullPad = 18.dp
}
