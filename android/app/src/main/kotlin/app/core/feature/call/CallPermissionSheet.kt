package app.core.feature.call

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.SheetBody
import app.core.ui.components.SpotArt
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space

/** What a call still has to be allowed, as its sheet words it. */
internal enum class CallNeed(@StringRes val title: Int, @StringRes val body: Int, val icon: ImageVector) {
    Microphone(R.string.call_need_microphone, R.string.call_need_one_body, AppIcons.Mic),
    Camera(R.string.call_need_camera, R.string.call_need_one_body, AppIcons.Video),
    Both(R.string.call_need_both, R.string.call_need_both_body, AppIcons.Video),
    ;

    companion object {
        /** What the runtime permissions [missing] come to; null when none is. */
        fun of(missing: List<String>): CallNeed? {
            val microphone = CallPermissions.MICROPHONE in missing
            return when {
                CallPermissions.CAMERA in missing -> if (microphone) Both else Camera
                microphone -> Microphone
                else -> null
            }
        }
    }
}

/**
 * Before the phone asks: what the call needs and when it is used, in the
 * app's own words. Once the sheet is away, [onAgree] brings the phone's own
 * question; closed any other way, [onDismiss] and nobody is called.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CallPermissionSheet(need: CallNeed, onAgree: () -> Unit, onDismiss: () -> Unit) {
    var agreed by remember { mutableStateOf(false) }
    AppBottomSheet(onDismissRequest = { if (agreed) onAgree() else onDismiss() }) {
        val close = LocalSheetClose.current
        SheetBody(
            title = brandString(need.title),
            modifier = Modifier.testTag(CallTags.NEEDS),
            body = brandString(need.body),
            action = brandString(R.string.call_need_action),
            onAction = {
                agreed = true
                close {}
            },
        ) {
            val tints = AppTheme.template.tints
            Box(Modifier.fillMaxWidth().padding(vertical = Space.md), contentAlignment = Alignment.Center) {
                SpotArt(need.icon, tints.violet, near = if (need == CallNeed.Both) AppIcons.Mic else AppIcons.Heart, nearTint = tints.rose, far = AppIcons.Lock, farTint = tints.mint)
            }
        }
    }
}
