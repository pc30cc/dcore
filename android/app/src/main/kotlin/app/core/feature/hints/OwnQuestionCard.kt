package app.core.feature.hints

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import app.core.R
import app.core.feature.card.QuoteCard
import app.core.feature.card.answerStyle
import app.core.feature.card.isolate
import app.core.feature.profile.Declined
import app.core.feature.profile.EditMark
import app.core.feature.profile.EditorHeading
import app.core.feature.profile.EditorLayout
import app.core.feature.profile.InviteCard
import app.core.feature.profile.pressable
import app.core.i18n.brandString
import app.core.model.OwnOpener
import app.core.model.TextState
import app.core.ui.components.HelperLine
import app.core.ui.components.TextAction
import app.core.ui.components.evenLines
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme

/**
 * «سؤال شروع من» in the profile editor: what it is for in one line, then the
 * question on the card others see it on and how the team stands to it, or
 * the place for one. Nothing at all while the panel has it off.
 */
@Composable
internal fun OwnQuestionPart(ui: OwnQuestionUi, name: String, onOpen: () -> Unit, onRetry: () -> Unit) {
    if (!ui.on) return
    Column(Modifier.fillMaxWidth()) {
        EditorHeading(brandString(R.string.opener_mine), note = brandString(R.string.opener_why))
        val mine = ui.question
        when {
            mine != null -> OwnQuestionCard(mine, name, onOpen)
            ui.read -> InviteCard(brandString(R.string.opener_add), AppIcons.Pencil, Modifier.fillMaxWidth(), onOpen)
            ui.failed -> {
                HelperLine(brandString(if (ui.offline) R.string.error_offline else R.string.error_generic))
                TextAction(brandString(R.string.action_try_again), onRetry)
            }
            else -> Box(Modifier.fillMaxWidth().height(EditorLayout.invite).skeleton(RoundedCornerShape(AppTheme.template.radii.xl)))
        }
    }
}

@Composable
private fun OwnQuestionCard(mine: OwnOpener, name: String, onOpen: () -> Unit) {
    val t = AppTheme.template
    val tint = t.tints.rose
    QuoteCard(
        question = brandString(R.string.opener_of, isolate(name)),
        answer = mine.text,
        tint = tint,
        modifier = Modifier.pressable(onOpen),
        style = answerStyle(mine.text).evenLines(),
        below = when (mine.status) {
            TextState.Approved -> null
            TextState.Rejected -> ({ Declined(declinedLine(mine.rejectReason)) })
            // Until the team said yes nobody else sees it, nor the one before it.
            TextState.Checking, TextState.Unknown -> ({ Text(brandString(R.string.opener_checking), style = t.type.bodySm, color = t.colors.text2, modifier = Modifier.padding(top = EditorLayout.gap)) })
        },
        corner = { EditMark(tint.ink) },
    )
}

/** Why the team did not take a question, and what to do about it. */
@Composable
internal fun declinedLine(reason: String?): String =
    reason?.trim()?.takeIf { it.isNotEmpty() }?.let { brandString(R.string.opener_rejected, it) } ?: brandString(R.string.opener_rejected_plain)
