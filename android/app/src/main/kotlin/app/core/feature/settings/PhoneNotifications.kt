package app.core.feature.settings

import android.content.Context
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import app.core.R
import app.core.i18n.brandString
import app.core.push.PushChannels
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint

/** Whether the phone keeps the app's notifications away. */
@Composable
internal fun notificationsBlocked(): Boolean = ofThePhone { !NotificationManagerCompat.from(it).areNotificationsEnabled() }

/** The kinds of notification ([PushChannels]) that are turned off one by one in the phone's own settings. */
@Composable
internal fun channelsOff(): Set<String> = ofThePhone { context ->
    val phone = NotificationManagerCompat.from(context)
    PushChannels.ALL.filterTo(mutableSetOf()) { phone.getNotificationChannelCompat(it)?.importance == NotificationManagerCompat.IMPORTANCE_NONE }
}

/** What [read] finds on the phone; read again whenever the app comes back to the front, since that is changed outside it. */
@Composable
internal fun <T> ofThePhone(read: (Context) -> T): T {
    val context = LocalContext.current
    var found by remember(context) { mutableStateOf(read(context)) }
    LifecycleResumeEffect(context) {
        found = read(context)
        onPauseOrDispose {}
    }
    return found
}

/**
 * Said where the person counts on a notification that the phone would not
 * show (over their switches, under a reminder): that they are off on the
 * phone, what that costs here ([line]), and with a tap the way to the
 * phone's own settings ([onAllow]).
 */
@Composable
internal fun NotificationsOffNote(line: String, onAllow: () -> Unit, modifier: Modifier = Modifier) =
    PhoneNote(PageIcons.BellOff, AppTheme.template.tints.sand, brandString(R.string.settings_notify_blocked), line, modifier, onAllow)

/** Something the person should know of this phone: [title] and a [line] under it on a card of its own [tint]; with [onClick], the way to where it is changed. */
@Composable
internal fun PhoneNote(icon: ImageVector, tint: Tint, title: String, line: String, modifier: Modifier = Modifier, onClick: (() -> Unit)? = null) {
    val t = AppTheme.template
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(t.radii.card))
            .background(tint.fill)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier.semantics(mergeDescendants = true) {})
            .padding(horizontal = Space.lg, vertical = Space.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(NoteLayout.icon))
        Column(Modifier.weight(1f)) {
            Text(title, style = t.type.bodyStrong.evenLines(), color = t.colors.text)
            Text(line, style = t.type.bodySm.evenLines(), color = t.colors.text2)
        }
        if (onClick != null) Icon(AppIcons.ChevronEnd, contentDescription = null, tint = tint.ink, modifier = Modifier.size(NoteLayout.chevron))
    }
}

private object NoteLayout {
    val icon = 24.dp
    val chevron = 20.dp
}
