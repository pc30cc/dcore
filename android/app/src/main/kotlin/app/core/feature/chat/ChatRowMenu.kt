package app.core.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.Conversation
import app.core.model.ConversationState
import app.core.ui.components.AppDialog
import app.core.ui.components.LocalOverTabs
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme

/** Whom a row of the list is about, whichever kind of row it is. */
private val ChatRow.name: String
    get() = when (this) {
        is ChatRow.Talk -> conversation.peer.name
        is ChatRow.First -> talk.peer.name
    }

/** What was chosen in a row's menu and wants a second word. */
private enum class RowQuestion { Report, Block, Unmatch }

/** The menu of the list's rows: which one is up, and what was asked about it. */
internal class RowMenuState(val lift: Lift) {
    internal var row by mutableStateOf<ChatRow?>(null)

    /** The row was picked up from the tray of photos, not from the list. */
    internal var round by mutableStateOf(false)

    /** Picks [row] up, from where it lies now. */
    fun open(row: ChatRow, spot: LiftSpot, round: Boolean = false) {
        if (this.row != null || !lift.take(row.key, spot)) return
        this.round = round
        this.row = row
    }
}

@Composable
internal fun rememberRowMenu(): RowMenuState {
    val lift = rememberLift()
    return remember(lift) { RowMenuState(lift) }
}

/**
 * A row's menu (its sounds, a report, a block, the end of the match), with
 * the question that follows the ones that cannot be taken back. The menu
 * lies over the whole main screen, its tab bar too, where the list is on one.
 */
@Composable
internal fun RowMenu(menu: RowMenuState, catalog: Catalog, actions: ConversationsActions) {
    var asked by remember { mutableStateOf<Pair<ChatRow, RowQuestion>?>(null) }
    val latest by rememberUpdatedState(actions)
    val row = menu.row
    val up: (@Composable () -> Unit)? = remember(row) {
        row?.let { { LiftedRow(menu, it, latest) { question -> asked = it to question } } }
    }
    val over = LocalOverTabs.current
    if (over != null) {
        SideEffect { if (up != null) over.content = up }
        DisposableEffect(over, up) { onDispose { if (up != null) over.content = null } }
    } else {
        up?.invoke()
    }
    val (whom, question) = asked ?: return
    RowQuestionDialog(whom, question, catalog, actions) { asked = null }
}

@Composable
private fun LiftedRow(menu: RowMenuState, row: ChatRow, actions: ConversationsActions, ask: (RowQuestion) -> Unit) {
    val t = AppTheme.template
    val lines = buildList {
        if (row is ChatRow.Talk && row.conversation.lastMessage != null && row.conversation.state != ConversationState.Ended) {
            val muted = row.conversation.muted
            add(LiftAction(brandString(if (muted) R.string.chat_unmute else R.string.chat_mute), if (muted) AppIcons.Speaker else AppIcons.SpeakerOff) { actions.setMuted(row.conversation, !muted) })
        }
        add(LiftAction(brandString(R.string.chat_report), ChatIcons.Flag) { ask(RowQuestion.Report) })
        add(LiftAction(brandString(R.string.chat_block), ChatIcons.Block, danger = true) { ask(RowQuestion.Block) })
        if (row is ChatRow.Talk && row.conversation.state != ConversationState.Ended) {
            add(LiftAction(brandString(R.string.chat_unmatch), ChatIcons.HeartBroken, danger = true) { ask(RowQuestion.Unmatch) })
        }
    }
    LiftedMenu(
        lift = menu.lift,
        title = brandString(R.string.chat_row_actions),
        actions = lines,
        onClosed = { menu.row = null },
        ground = if (menu.round) null else LiftGround(if (t.dark) t.colors.surface2 else t.colors.surface1, 22.dp, 8.dp),
    )
}

@Composable
private fun RowQuestionDialog(row: ChatRow, question: RowQuestion, catalog: Catalog, actions: ConversationsActions, onDone: () -> Unit) {
    when (question) {
        RowQuestion.Report -> ReportSheet(
            name = row.name,
            catalog = catalog,
            withMessage = false,
            onDismiss = onDone,
            onSend = { reason, details, block ->
                when (row) {
                    is ChatRow.Talk -> actions.report(row.conversation, reason, details, block)
                    is ChatRow.First -> actions.report(row.talk, reason, details, block)
                }
                onDone()
            },
            // Nothing written yet: there are no messages to send along.
            evidenceNote = if (row is ChatRow.Talk && row.conversation.lastMessage == null) brandString(R.string.report_profile_note) else null,
        )
        RowQuestion.Block -> AppDialog(
            title = brandString(R.string.chat_block_title, row.name),
            body = brandString(R.string.chat_block_body),
            confirm = brandString(R.string.chat_block),
            onConfirm = {
                actions.block(if (row is ChatRow.First) row.talk.peer.id else (row as ChatRow.Talk).conversation.peer.id)
                onDone()
            },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = onDone,
        )
        RowQuestion.Unmatch -> AppDialog(
            title = brandString(R.string.chat_unmatch_title),
            body = brandString(R.string.chat_unmatch_body),
            confirm = brandString(R.string.chat_unmatch_confirm),
            onConfirm = {
                (row as? ChatRow.Talk)?.let { actions.unmatch(it.conversation) }
                onDone()
            },
            dismiss = brandString(R.string.chat_unmatch_keep),
            onDismiss = onDone,
        )
    }
}

/** A match nobody has written to yet, as the row its menu is about. */
internal fun trayRow(match: Conversation): ChatRow = ChatRow.Talk(match)
