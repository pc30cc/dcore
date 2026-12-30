package app.core.feature.announce

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.i18n.brandString
import app.core.model.Announcement
import app.core.model.AnnouncementPlace
import app.core.model.PlanKey
import app.core.push.OpenTarget
import app.core.ui.components.AppIconButton
import app.core.ui.components.DialogMotion
import app.core.ui.components.PrimaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.Unfolding
import app.core.ui.components.aurora
import app.core.ui.components.evenLines
import app.core.ui.components.passingLight
import app.core.ui.components.raised
import app.core.ui.components.softEdges
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlin.math.abs
import kotlin.math.sign
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** The banner that stands on a page now ([item]) and what is done with it; [onShown] hears that it was drawn. */
class PageBanner(
    val item: Announcement,
    /** What a tap opens; null: nothing. */
    val onOpen: (() -> Unit)?,
    /** Closes it for good, on every page; null: it stays until its end. */
    val onClose: (() -> Unit)?,
    val onShown: () -> Unit = {},
)

/**
 * The banner the panel published for the head of [place], or null. Shown
 * from the copy of the configuration the server sent in this process (never
 * a stored one, whose announcement may have been ended since).
 */
@Composable
fun rememberPageBanner(place: AnnouncementPlace): PageBanner? {
    val graph = LocalAppGraph.current
    val announcements = graph.announcements
    val config by graph.config.fresh.collectAsStateWithLifecycle()
    val entitlements by graph.entitlements.entitlements.collectAsStateWithLifecycle()
    val dismissed by announcements.dismissed.collectAsStateWithLifecycle()
    LaunchedEffect(announcements) { announcements.load(null) }
    val paid = entitlements?.let { PlanKey.isPaid(it.plan) }
    return remember(config, place, paid, dismissed) {
        announcements.banner(config, place, paid, dismissed)?.let { item ->
            PageBanner(
                item = item,
                onOpen = item.link?.let { link ->
                    {
                        announcements.tapped(item.id)
                        graph.push.links.open(OpenTarget.InApp(link.deeplink()))
                    }
                },
                onClose = if (item.dismissible) ({ announcements.closed(item.id, banner = true) }) else null,
                onShown = { announcements.bannerShown(item.id) },
            )
        }
    }
}

/** A page's [banner] drawn, and counted as seen. */
@Composable
fun PageBannerCard(banner: PageBanner, modifier: Modifier = Modifier, overPhoto: Boolean = false) {
    LaunchedEffect(banner.item.id) { banner.onShown() }
    AnnouncementBanner(banner.item, banner.onOpen, banner.onClose, modifier, overPhoto)
}

/**
 * A page's [banner] in the flow of the page: one that comes while the page
 * is read unfolds and one that goes folds away, so what is under it moves
 * softly. [modifier] is its room, which nothing keeps while there is none.
 */
@Composable
fun UnfoldingBanner(banner: PageBanner?, modifier: Modifier = Modifier, overPhoto: Boolean = false) {
    // One that folds away still says what it said.
    val last = remember { arrayOfNulls<PageBanner>(1) }
    if (banner != null) last[0] = banner
    Unfolding(banner != null) { last[0]?.let { PageBannerCard(it, modifier, overPhoto) } }
}

/**
 * A banner: what it opens as an icon, the title, the text under it (at most
 * three lines) and the action's words when it has some; a close at the end
 * when it may be closed, which a sweep to either side does as well. On the
 * page it is a card; over a photo a dark pane with white words, as the
 * chips there are. A tap anywhere opens the link.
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
    val words = if (overPhoto) Color.White else t.colors.text
    val under = if (overPhoto) PANE_WORDS else t.colors.text2
    val openLabel = item.action ?: brandString(R.string.announce_open)
    val away = remember(item.id) { Animatable(0f) }
    Row(
        modifier
            .fillMaxWidth()
            .sweptAway(away, onClose)
            .then(if (overPhoto) Modifier.background(PANE, shape).border(1.dp, PANE_EDGE, shape) else Modifier.templateCard(shape))
            .clip(shape)
            .then(if (onOpen != null) Modifier.clickable(onClickLabel = openLabel, onClick = onOpen) else Modifier)
            .heightIn(min = BannerLayout.least)
            .padding(start = BannerLayout.pad, end = if (onClose != null) Space.xs else BannerLayout.pad, top = BannerLayout.pad, bottom = BannerLayout.pad)
            .testTag(BANNER_TAG),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Box(
            Modifier
                .size(BannerLayout.tile)
                .background(if (overPhoto) SolidColor(PANE_TILE) else t.paints.moneyFill, RoundedCornerShape(t.radii.md)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(announcementIcon(item), contentDescription = null, tint = Color.White, modifier = Modifier.size(BannerLayout.icon))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.xxs)) {
            Text(
                item.title,
                style = t.type.bodyStrong.evenLines(),
                color = words,
                // Large words need more of the narrow column: a title is at most 60 letters.
                maxLines = if (LocalDensity.current.fontScale > BannerLayout.large) 4 else 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics { heading() },
            )
            Text(item.body, style = t.type.bodySm, color = under, maxLines = 3, overflow = TextOverflow.Ellipsis)
            val action = item.action
            if (action != null && onOpen != null) {
                Row(
                    Modifier.padding(top = Space.xxs),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Space.xs),
                ) {
                    val ink = if (overPhoto) Color.White else t.colors.primary
                    Text(action, style = t.type.labelSm, color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    Icon(AppIcons.ChevronEnd, contentDescription = null, tint = ink, modifier = Modifier.size(BannerLayout.arrow))
                }
            }
        }
        if (onClose != null) {
            AppIconButton(
                AppIcons.Close,
                brandString(R.string.announce_close),
                onClose,
                size = BannerLayout.close,
                iconSize = BannerLayout.closeIcon,
                tint = under,
                modifier = Modifier.align(Alignment.Top).testTag(CLOSE_TAG),
            )
        }
    }
}

/** What the announcement is about, by where it leads. */
private fun announcementIcon(item: Announcement): ImageVector = when (item.link?.to) {
    "plans" -> AppIcons.Crown
    "profile_edit", "profile" -> AppIcons.Person
    "likes" -> AppIcons.Heart
    "chats" -> AppIcons.Message
    "discover" -> AppIcons.Compass
    else -> AppIcons.Bell
}

/**
 * The element follows a finger to either side, paling as it goes, and is
 * closed once it was swept past a third of its width or thrown; short of
 * that it springs back. One that stays (no [onClose]) gives a little and
 * comes back: a pull at it is never taken for a tap.
 */
@Composable
private fun Modifier.sweptAway(away: Animatable<Float, AnimationVector1D>, onClose: (() -> Unit)?): Modifier {
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    val closing by rememberUpdatedState(onClose)
    val thrown = with(LocalDensity.current) { SWEEP_THROW.toPx() }
    val width = remember { mutableIntStateOf(1) }
    return this
        .onSizeChanged { width.intValue = it.width.coerceAtLeast(1) }
        .graphicsLayer {
            translationX = away.value
            alpha = 1f - (abs(away.value) / width.intValue).coerceIn(0f, 1f)
        }
        .draggable(
            state = rememberDraggableState { by -> scope.launch { away.snapTo(away.value + if (closing != null) by else by * SWEEP_GIVE) } },
            orientation = Orientation.Horizontal,
            onDragStopped = { velocity ->
                val close = closing
                val along = velocity * away.value > 0f && abs(velocity) > thrown
                if (close != null && (along || abs(away.value) > width.intValue * SWEEP_PAST)) {
                    haptics(Touch.Threshold)
                    away.animateTo(width.intValue * sign(away.value), tween(Motion.SHORT_MS, easing = Motion.EmphasizedAccelerate))
                    close()
                } else {
                    away.animateTo(0f, Motion.snapBack())
                }
            },
        )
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
 * The dialog of [item]: what it is about, drawn on the app's festive
 * ground; the title and the text (it scrolls when it is long, the buttons
 * stay); its action (none: «باز کن» when it opens something, else «باشه»),
 * and «الان نه» only when the action opens something; without a link the
 * action only closes.
 */
@Composable
fun AnnouncementDialog(item: Announcement, hasLink: Boolean, onAction: () -> Unit, onDismiss: () -> Unit) {
    val t = AppTheme.template
    val confirm = item.action ?: brandString(if (hasLink) R.string.announce_open else R.string.announce_ok)
    val shape = RoundedCornerShape(t.radii.dialog)
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        DialogMotion()
        Box(Modifier.fillMaxWidth().padding(NewsLayout.margin), contentAlignment = Alignment.Center) {
            Column(
                Modifier
                    .widthIn(max = NewsLayout.most)
                    .fillMaxWidth()
                    .raised(shape)
                    .background(t.colors.surfaceDialog, shape)
                    .clip(shape),
            ) {
                NewsHead(announcementIcon(item))
                val scroll = rememberScrollState()
                Column(
                    Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .softEdges(scroll, t.colors.surfaceDialog)
                        .verticalScroll(scroll)
                        .padding(start = Space.xl, end = Space.xl, top = Space.xl),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(Space.sm),
                ) {
                    Text(
                        item.title,
                        style = t.type.h1.evenLines(),
                        color = t.colors.text,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.semantics { heading() },
                    )
                    Text(item.body, style = t.type.body.evenLines(), color = t.colors.text2, textAlign = TextAlign.Center)
                }
                Column(
                    Modifier.fillMaxWidth().padding(start = Space.xl, end = Space.xl, top = Space.xl, bottom = if (hasLink) Space.sm else Space.xl),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    PrimaryButton(confirm, onAction)
                    if (hasLink) TextAction(brandString(R.string.announce_later), onDismiss)
                }
            }
        }
    }
}

/** The dialog's head: the icon in a ring of light, springing in, two sparks beside it. */
@Composable
private fun NewsHead(icon: ImageVector) {
    val still = LocalReducedMotion.current
    val shown = remember { Animatable(if (still) 1f else 0.4f) }
    LaunchedEffect(Unit) { shown.animateTo(1f, Motion.badgePop()) }
    Box(Modifier.fillMaxWidth().height(NewsLayout.head).aurora().passingLight(strength = 0.18f), contentAlignment = Alignment.Center) {
        Icon(AppIcons.Sparkle, contentDescription = null, tint = Color.White.copy(alpha = 0.8f), modifier = Modifier.offset(NewsLayout.sparkX, -NewsLayout.sparkY).size(NewsLayout.spark))
        Icon(AppIcons.Sparkle, contentDescription = null, tint = Color.White.copy(alpha = 0.5f), modifier = Modifier.offset(-NewsLayout.sparkX, NewsLayout.sparkY).size(NewsLayout.farSpark))
        Box(
            Modifier
                .size(NewsLayout.seal)
                .graphicsLayer {
                    scaleX = shown.value
                    scaleY = shown.value
                }
                .background(Color.White.copy(alpha = 0.18f), CircleShape)
                .border(1.dp, Color.White.copy(alpha = 0.4f), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(NewsLayout.sealIcon))
        }
    }
}

const val BANNER_TAG = "announce.banner"
const val CLOSE_TAG = "announce.close"

/** The dark pane a banner is over a photo, in both templates: its words keep their contrast on a bright one. */
private val PANE = Color(0xC7131019)
private val PANE_EDGE = Color.White.copy(alpha = 0.16f)
private val PANE_TILE = Color.White.copy(alpha = 0.18f)
private val PANE_WORDS = Color.White.copy(alpha = 0.84f)

/** How far a banner is swept to close, of its width, or how fast it is thrown. */
private const val SWEEP_PAST = 0.34f

/** How much of a pull a banner that stays gives in to. */
private const val SWEEP_GIVE = 0.12f
private val SWEEP_THROW = 700.dp

private object BannerLayout {
    val least = 64.dp
    val pad = 12.dp
    val tile = 40.dp
    val icon = 22.dp
    val arrow = 14.dp
    val close = 40.dp
    val closeIcon = 18.dp

    /** The font scale from which a title takes more lines. */
    const val large = 1.3f
}

private object NewsLayout {
    val margin = 28.dp
    val most = 360.dp
    val head = 148.dp
    val seal = 76.dp
    val sealIcon = 38.dp
    val spark = 20.dp
    val farSpark = 14.dp
    val sparkX = 64.dp
    val sparkY = 30.dp
}
