package app.core.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.model.Id
import app.core.model.LikeItem
import app.core.model.MessageCaution
import app.core.model.MessageRequest
import app.core.model.ReportReason
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme

/**
 * The word of care under a received message («اذیتت کرد؟»): a card in the
 * transcript, never a dialog. Harsh words and money offer a report with
 * this message as the evidence; every kind can be put away for good. The
 * same card sits under a message request's text and a like's comment.
 * Its actions wrap onto a second line when [maxWidth] is too narrow for both.
 */
@Composable
internal fun CautionCard(caution: MessageCaution, maxWidth: Dp, onReport: () -> Unit, onHide: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Column(
        modifier
            .padding(top = CautionLayout.top)
            .widthIn(max = maxWidth)
            .background(t.colors.surface2, RoundedCornerShape(t.radii.md))
            .padding(start = CautionLayout.padH, end = CautionLayout.padH, top = CautionLayout.padTop)
            .testTag(cautionTag(caution)),
    ) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(CautionLayout.iconGap)) {
            Icon(AppIcons.ShieldAlert, contentDescription = null, tint = t.colors.text2, modifier = Modifier.padding(top = CautionLayout.iconTop).size(CautionLayout.icon))
            Text(brandString(cautionText(caution)), style = t.type.bodySm, color = t.colors.text)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(CautionLayout.actionGap)) {
            if (cautionReports(caution)) {
                TextAction(brandString(R.string.chat_caution_report), onReport, kind = TextActionKind.Destructive)
            }
            TextAction(
                brandString(if (caution == MessageCaution.Harsh) R.string.chat_caution_fine else R.string.chat_caution_ok),
                onHide,
                kind = TextActionKind.Neutral,
            )
        }
    }
}

internal fun cautionText(caution: MessageCaution): Int = when (caution) {
    MessageCaution.Harsh -> R.string.chat_caution_harsh
    MessageCaution.Money -> R.string.chat_caution_money
    MessageCaution.Link -> R.string.chat_caution_link
    MessageCaution.Contact, MessageCaution.Unknown -> R.string.chat_caution_contact
}

/** Harsh words and money talk can be reported from the card. */
internal fun cautionReports(caution: MessageCaution): Boolean = caution == MessageCaution.Harsh || caution == MessageCaution.Money

/** The reason the report sheet opens with: money talk is a scam's, anything else harassment's. */
internal fun cautionReason(caution: MessageCaution): ReportReason =
    if (caution == MessageCaution.Money) ReportReason.Scam else ReportReason.Harassment

internal fun cautionTag(caution: MessageCaution): String = "chat.caution.${caution.wire.ifEmpty { "unknown" }}"

/** A caution the client can draw: null for none and for a value this build cannot name. */
internal fun MessageCaution?.drawable(): MessageCaution? = this?.takeIf { it != MessageCaution.Unknown }

/**
 * Keys of the cautions put away outside a thread, as stored per account
 * (`caution_hidden_keys`). A like's key carries its comment's hash, so a new
 * comment from the same person is a new key.
 */
internal object CautionKeys {
    fun request(id: Id): String = "request:$id"

    fun like(item: LikeItem): String? {
        val liker = item.liker?.id ?: return null
        val comment = item.comment?.takeIf { it.isNotBlank() } ?: return null
        return "like:$liker:${comment.hashCode()}"
    }
}

/** The caution drawn under a received request's text, unless it was put away. */
internal fun MessageRequest.shownCaution(hidden: Set<String>): MessageCaution? =
    caution.drawable()?.takeIf { CautionKeys.request(id) !in hidden }

/** The caution drawn under an open like's comment, unless it was put away. */
internal fun LikeItem.shownCaution(hidden: Set<String>): MessageCaution? {
    val key = CautionKeys.like(this) ?: return null
    return caution.drawable()?.takeIf { key !in hidden }
}

private object CautionLayout {
    val top = 6.dp
    val padH = 12.dp
    val padTop = 10.dp
    val icon = 18.dp
    val iconTop = 1.dp
    val iconGap = 8.dp
    val actionGap = 4.dp
}
