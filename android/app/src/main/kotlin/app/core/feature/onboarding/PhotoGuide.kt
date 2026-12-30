package app.core.feature.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.SheetBody
import app.core.ui.components.TextAction
import app.core.ui.theme.AppTheme

/**
 * The line under the editor's photo grid, after the grid's own error: the
 * guide in `--type-body-sm` `--text-2`, «بیشتر» at its end, which opens
 * [PhotoTipsSheet] (TalkBack names the sheet as what a tap does). Sign-up
 * has the drawings in this place ([PhotoExamples]) and the tips behind its
 * title's line. Every text is a string resource read through [brandString],
 * so the panel's overrides reach it.
 */
@Composable
internal fun PhotoGuide(modifier: Modifier = Modifier) {
    val t = AppTheme.template
    var open by rememberSaveable { mutableStateOf(false) }
    Row(
        modifier.fillMaxWidth().testTag(PhotoGuideTags.LINE),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PhotoGuideLayout.gap),
    ) {
        Text(brandString(R.string.photo_guide), style = t.type.bodySm, color = t.colors.text2, modifier = Modifier.weight(1f))
        TextAction(
            brandString(R.string.photo_guide_more),
            { open = true },
            modifier = Modifier.testTag(PhotoGuideTags.MORE),
            onClickLabel = brandString(R.string.photo_guide_title),
        )
    }
    if (open) PhotoTipsSheet(drawings = true, onDismiss = { open = false })
}

/** The guide's sheet: its title, the [drawings] when they are wanted, the tips one under the other between `--line` hairlines, «باشه» to close. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PhotoTipsSheet(drawings: Boolean, onDismiss: () -> Unit) {
    val t = AppTheme.template
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.photo_guide_title), action = brandString(R.string.action_ok), onAction = onDismiss) {
            if (drawings) PhotoExamples(Modifier.padding(bottom = PhotoGuideLayout.tipPad))
            PHOTO_TIPS.forEachIndexed { index, tip ->
                Text(
                    brandString(tip),
                    style = t.type.body,
                    color = t.colors.text,
                    modifier = Modifier.fillMaxWidth().topHairline(index > 0).padding(vertical = PhotoGuideLayout.tipPad),
                )
            }
        }
    }
}

/** The tips, in the order the sheet lists them. */
internal val PHOTO_TIPS: List<Int> = listOf(
    R.string.photo_guide_tip_face,
    R.string.photo_guide_tip_plain,
    R.string.photo_guide_tip_alone,
    R.string.photo_guide_tip_recent,
    R.string.photo_guide_tip_doing,
)

internal object PhotoGuideTags {
    const val LINE = "photos.guide"
    const val MORE = "photos.guide.more"
}

private object PhotoGuideLayout {
    val gap = 4.dp
    val tipPad = 12.dp
}
