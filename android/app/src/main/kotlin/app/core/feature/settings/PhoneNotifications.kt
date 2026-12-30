package app.core.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space

/** Whether the phone keeps the app's notifications away; read again whenever the app comes back to the front, since that is changed outside it. */
@Composable
internal fun notificationsBlocked(): Boolean {
    val context = LocalContext.current
    val manager = remember(context) { NotificationManagerCompat.from(context) }
    var blocked by remember(manager) { mutableStateOf(!manager.areNotificationsEnabled()) }
    LifecycleResumeEffect(manager) {
        blocked = !manager.areNotificationsEnabled()
        onPauseOrDispose {}
    }
    return blocked
}

/**
 * Said where the person counts on a notification that the phone would not
 * show (over their switches, under a reminder): that they are off on the
 * phone, what that costs here ([line]), and with a tap the way to the
 * phone's own settings ([onAllow]).
 */
@Composable
internal fun NotificationsOffNote(line: String, onAllow: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val tint = t.tints.sand
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(t.radii.card))
            .background(tint.fill)
            .clickable(role = Role.Button, onClick = onAllow)
            .padding(horizontal = Space.lg, vertical = Space.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Icon(PageIcons.BellOff, contentDescription = null, tint = tint.ink, modifier = Modifier.size(NoteLayout.icon))
        Column(Modifier.weight(1f)) {
            Text(brandString(R.string.settings_notify_blocked), style = t.type.bodyStrong.evenLines(), color = t.colors.text)
            Text(line, style = t.type.bodySm.evenLines(), color = t.colors.text2)
        }
        Icon(AppIcons.ChevronEnd, contentDescription = null, tint = tint.ink, modifier = Modifier.size(NoteLayout.chevron))
    }
}

private object NoteLayout {
    val icon = 24.dp
    val chevron = 20.dp
}
