@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.support

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.model.CatalogEntry
import app.core.model.Id
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppTextArea
import app.core.ui.components.AppTextField
import app.core.ui.components.ChoiceChip
import app.core.ui.components.ChoiceKind
import app.core.ui.components.HelperLine
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.SheetBody
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space

/**
 * «درخواست جدید»: the topic as chips (one of the configuration's, in its order;
 * «ایمنی» says where reporting someone is), an optional subject, the
 * message, and «بفرست». Nothing closes it while it sends; a refusal is said
 * under the message, in place.
 */
@Composable
internal fun NewRequestSheet(
    state: NewRequestState,
    catalog: List<CatalogEntry>,
    onCategory: (String) -> Unit,
    onSubject: (String) -> Unit,
    onBody: (String) -> Unit,
    onSend: () -> Unit,
    onDismiss: () -> Unit,
    onOpened: (Id) -> Unit,
) {
    val t = AppTheme.template
    val categories = supportCategories(catalog)
    AppBottomSheet(onDismissRequest = onDismiss, dismissible = !state.sending) {
        // It is with the team: the sheet leaves, then their talk opens.
        val close = LocalSheetClose.current
        LaunchedEffect(state.opened) { state.opened?.let { id -> close { onOpened(id) } } }
        SheetBody(
            title = brandString(R.string.support_new),
            action = brandString(R.string.support_send),
            onAction = onSend,
            actionEnabled = state.canSend,
            actionLoading = state.sending,
        ) {
            Text(brandString(R.string.support_topic), style = t.type.section, color = t.colors.text2)
            FlowRow(
                Modifier.fillMaxWidth().padding(top = SheetLayout.chipsTop).selectableGroup(),
                horizontalArrangement = Arrangement.spacedBy(Space.sm),
            ) {
                for (entry in categories) {
                    ChoiceChip(entry.label, selected = entry.key == state.category, onClick = { onCategory(entry.key) }, kind = ChoiceKind.Single, enabled = !state.sending)
                }
            }
            if (state.category == SAFETY_CATEGORY) {
                HelperLine(brandString(R.string.support_safety_hint), Modifier.padding(top = SheetLayout.hintTop))
            }
            AppTextField(
                value = state.subject,
                onValueChange = onSubject,
                label = brandString(R.string.support_subject),
                maxLength = NewRequestModel.SUBJECT_MAX,
                enabled = !state.sending,
                modifier = Modifier.padding(top = SheetLayout.fieldTop),
            )
            Text(
                brandString(R.string.support_message),
                style = t.type.section,
                color = t.colors.text2,
                modifier = Modifier.padding(top = SheetLayout.fieldTop, bottom = SheetLayout.labelGap),
            )
            AppTextArea(
                value = state.body,
                onValueChange = onBody,
                maxLength = NewRequestModel.BODY_MAX,
                placeholder = brandString(R.string.support_message_hint),
                enabled = !state.sending,
            )
            state.error?.let { error -> HelperLine(newRequestErrorText(error), Modifier.padding(top = SheetLayout.hintTop), error = true) }
        }
    }
}

@Composable
private fun newRequestErrorText(error: NewRequestError): String = brandString(
    when (error) {
        NewRequestError.Limit -> R.string.support_limit
        NewRequestError.RateLimited -> R.string.support_new_rate_limited
        NewRequestError.Offline -> R.string.error_offline
        NewRequestError.Failed -> R.string.support_failed
    },
)

private object SheetLayout {
    val chipsTop = 4.dp
    val hintTop = 8.dp
    val fieldTop = 20.dp
    val labelGap = 8.dp
}
