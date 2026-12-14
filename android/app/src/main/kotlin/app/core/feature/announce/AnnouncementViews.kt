package app.core.feature.announce

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.i18n.brandString
import app.core.model.Announcement
import app.core.model.PlanKey
import app.core.push.OpenTarget
import app.core.ui.components.AppDialog
import app.core.ui.components.AppIconButton
import app.core.ui.components.TextAction
import app.core.ui.components.raised
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first

/**
 * The banner the panel published for the top of Discover, or nothing. Shown
 * from the copy of the configuration the server sent in this process (never
 * a stored one, whose announcement may have been ended since).
 */
@Composable
fun AnnouncementBannerSlot(modifier: Modifier = Modifier, overPhoto: Boolean = false) {
    val graph = LocalAppGraph.current
    val announcements = graph.announcements
    val config by graph.config.fresh.collectAsStateWithLifecycle()
    val entitlements by graph.entitlements.entitlements.collectAsStateWithLifecycle()
    val dismissed by announcements.dismissed.collectAsStateWithLifecycle()
    LaunchedEffect(announcements) { announcements.load(null) }
    val paid = entitlements?.let { PlanKey.isPaid(it.plan) }
    val item = remember(config, paid, dismissed) { announcements.banner(config, paid, dismissed) } ?: return
    LaunchedEffect(item.id) { announcements.bannerShown(item.id) }
    val link = item.link
    AnnouncementBanner(
        item = item,
        onOpen = link?.let {
            {
                announcements.tapped(item.id)
                graph.push.links.open(OpenTarget.InApp(it.deeplink()))
            }
        },
        onClose = if (item.dismissible) ({ announcements.closed(item.id, banner = true) }) else null,
        overPhoto = overPhoto,
        modifier = modifier,
    )
}

/**
 * A banner: the title (`--type-body-strong`), the text under it
 * (`--type-body-sm`, `--text-2`, at most three lines), the action as a text
 * button when there is one, and a close at the end when it may be closed.
 * On the page it is a `--surface-1` card with a hairline; over a photo it is
 * raised on `--surface-dialog`. A tap anywhere opens the link.
 */
@Composable
fun AnnouncementBanner(
    item: Announcement,
    onOpen: (() -> Unit)?,
    onClose: (() -> Unit)?,
    modifier: Modifier = Modifier,
    overPhoto: Boolean = false,
) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    val surface = if (overPhoto) {
        Modifier.raised(shape).background(t.colors.surfaceDialog, shape)
    } else {
        Modifier.background(t.colors.surface1, shape).border(1.dp, t.colors.line, shape)
    }
    val openLabel = item.action ?: brandString(R.string.announce_open)
    Row(
        modifier
            .fillMaxWidth()
            .then(surface)
            .then(if (onOpen != null) Modifier.clickable(onClickLabel = openLabel, onClick = onOpen) else Modifier)
            .padding(start = BannerLayout.padding, top = BannerLayout.padding, bottom = BannerLayout.padding, end = if (onClose != null) 0.dp else BannerLayout.padding)
            .testTag(BANNER_TAG),
        verticalAlignment = Alignment.Top,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                item.title,
                style = t.type.bodyStrong,
                color = t.colors.text,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics { heading() },
            )
            Text(item.body, style = t.type.bodySm, color = t.colors.text2, maxLines = 3, overflow = TextOverflow.Ellipsis)
            val action = item.action
            if (action != null && onOpen != null) {
                TextAction(action, onOpen, modifier = Modifier.padding(top = 2.dp))
            }
        }
        if (onClose != null) {
            AppIconButton(
                AppIcons.Close,
                brandString(R.string.announce_close),
                onClose,
                size = BannerLayout.close,
                iconSize = BannerLayout.closeIcon,
                tint = t.colors.text2,
                modifier = Modifier.testTag(CLOSE_TAG),
            )
        }
    }
}

/**
 * The launch's dialog, once per launch and once per phone: the newest
 * eligible one this phone never showed, asked for once the server's copy of
 * the configuration is in and only on the signed-in tabs ([active]).
 */
@Composable
fun AnnouncementPrompt(active: Boolean) {
    val graph = LocalAppGraph.current
    val announcements = graph.announcements
    val config by graph.config.fresh.collectAsStateWithLifecycle()
    // Which dialog is up survives the activity being made again; it was marked shown when it was handed out.
    var showingId by rememberSaveable { mutableStateOf<Long?>(null) }
    LaunchedEffect(config) { config?.let { announcements.load(it) } }
    LaunchedEffect(active) {
        if (!active || showingId != null) return@LaunchedEffect
        val fresh = graph.config.fresh.filterNotNull().first()
        val paid = graph.entitlements.ensure()?.let { PlanKey.isPaid(it.plan) }
        announcements.takeDialog(fresh, paid)?.let { showingId = it.id }
    }
    val item = showingId?.let { id -> config?.announcements?.firstOrNull { it.id == id } }
    if (!active || item == null) return
    val link = item.link
    val close = {
        showingId = null
        announcements.closed(item.id, banner = false)
    }
    AnnouncementDialog(
        item = item,
        hasLink = link != null,
        onAction = {
            showingId = null
            announcements.tapped(item.id)
            if (link != null) graph.push.links.open(OpenTarget.InApp(link.deeplink()))
        },
        onDismiss = close,
    )
}

/**
 * The dialog of [item]: its action first (none: «باز کن» when it opens
 * something, else «باشه»), and «الان نه» only when the action opens
 * something; without a link the action only closes.
 */
@Composable
fun AnnouncementDialog(item: Announcement, hasLink: Boolean, onAction: () -> Unit, onDismiss: () -> Unit) {
    val confirm = item.action ?: brandString(if (hasLink) R.string.announce_open else R.string.announce_ok)
    AppDialog(
        title = item.title,
        body = item.body,
        confirm = confirm,
        onConfirm = onAction,
        dismiss = if (hasLink) brandString(R.string.announce_later) else null,
        onDismiss = onDismiss,
        destructive = false,
    )
}

const val BANNER_TAG = "announce.banner"
const val CLOSE_TAG = "announce.close"

private object BannerLayout {
    val padding = 14.dp
    val close = 40.dp
    val closeIcon = 20.dp
}
