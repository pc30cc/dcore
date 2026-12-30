package app.core.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.rememberNumbers
import app.core.feature.likes.LikesTotal
import app.core.feature.main.likesBadge
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.model.Conversation
import app.core.ui.components.Avatar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.LockedPerson
import app.core.ui.components.badgeShown
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics

/**
 * The people matched and not written to yet, as a row of round photos: they
 * wait here, not among the conversations. Before them, when somebody likes
 * the account and it cannot see who ([hiddenLikes]), one circle that leads to
 * Likes.
 */
@Composable
internal fun MatchTray(
    matches: List<Conversation>,
    hiddenLikes: LikesTotal?,
    lift: Lift,
    onLikes: () -> Unit,
    onOpen: (Conversation) -> Unit,
    onMenu: (Conversation, LiftSpot) -> Unit,
    modifier: Modifier = Modifier,
) {
    val t = AppTheme.template
    Column(modifier.fillMaxWidth()) {
        Text(
            brandString(if (matches.isEmpty()) R.string.chats_tray_likes else R.string.chats_tray_matches),
            style = t.type.labelSm,
            color = t.colors.text2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = Space.gutter).semantics { heading() },
        )
        LazyRow(
            contentPadding = PaddingValues(horizontal = Space.gutter - TrayLayout.reach),
            horizontalArrangement = Arrangement.spacedBy(TrayLayout.between),
            modifier = Modifier.fillMaxWidth().padding(top = TrayLayout.titleGap),
        ) {
            if (hiddenLikes != null) item(key = "likes") { LikesCircle(hiddenLikes, onLikes) }
            items(matches, key = { it.id }) { match ->
                val spot = remember(match.id) { LiftSpot() }
                MatchCircle(match, onOpen = { onOpen(match) }, onMenu = { onMenu(match, spot) }, Modifier.animateItem().liftable(lift, match.id, spot))
            }
        }
    }
}

/** One new match: the ringed photo with the name under it. */
@Composable
private fun MatchCircle(match: Conversation, onOpen: () -> Unit, onMenu: () -> Unit, modifier: Modifier) {
    val peer = match.peer
    val said = buildList {
        add(peer.name)
        if (badgeShown(peer.verified)) add(brandString(R.string.deck_verified))
        if (peer.online) add(brandString(R.string.chat_online))
        add(brandString(R.string.chats_new_match))
    }.joinToString(brandString(R.string.chat_list_separator))
    Circle(peer.name, said, onOpen, onMenu, modifier) {
        Avatar(TrayLayout.photo, newMatch = true, online = peer.online, photo = peer.photo?.let { photo -> { PhotoImage(photo, null, Modifier.fillMaxSize(), alignment = AvatarFocus, use = PhotoUse.Face) } })
    }
}

/** How many like the account without it knowing who: a face that cannot be made out, and on its lower edge the heart with their number. */
@Composable
private fun LikesCircle(likes: LikesTotal, onClick: () -> Unit) {
    val t = AppTheme.template
    val count = likesBadge(likes, rememberNumbers()) ?: return
    Circle(brandString(R.string.tab_likes), count.description, onClick, null, Modifier) {
        Box(
            Modifier
                .size(TrayLayout.photo + TrayLayout.ring * 2)
                .drawBehind { drawCircle(t.paints.likeFill) }
                .padding(TrayLayout.line)
                .drawBehind { drawCircle(t.colors.bg) }
                .padding(TrayLayout.ring - TrayLayout.line),
        ) { LockedPerson(LIKES_TONE, seed = 0, Modifier.fillMaxSize().clip(CircleShape), lock = 0.dp, shine = true) }
        Row(
            Modifier
                .align(Alignment.BottomCenter)
                .offset(y = TrayLayout.countDrop)
                .background(t.colors.bg, CircleShape)
                .padding(TrayLayout.line)
                .background(t.paints.likeFill, CircleShape)
                .heightIn(min = TrayLayout.count)
                .padding(horizontal = TrayLayout.countPad),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(TrayLayout.countGap),
        ) {
            Icon(AppIcons.Heart, contentDescription = null, tint = Color.White, modifier = Modifier.size(TrayLayout.countIcon))
            Text(count.text, style = t.type.captionStrong, color = Color.White, maxLines = 1)
        }
    }
}

/** A circle of the tray and its word; pressed, it gives a little. */
@Composable
private fun Circle(
    name: String,
    said: String,
    onClick: () -> Unit,
    onLongClick: (() -> Unit)?,
    modifier: Modifier,
    face: @Composable BoxScope.() -> Unit,
) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    val scale by pressScale(pressed, PRESSED)
    val menu = brandString(R.string.chat_row_actions)
    val held = onLongClick?.let {
        {
            haptics(Touch.Lift)
            it()
        }
    }
    Column(
        modifier
            .width(TrayLayout.cell)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .combinedClickable(touch, indication = null, onClick = onClick, onLongClick = held, hapticFeedbackEnabled = false)
            .clearAndSetSemantics {
                contentDescription = said
                role = Role.Button
                onClick { onClick(); true }
                if (held != null) onLongClick(menu) { held(); true }
            },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(TrayLayout.nameGap),
    ) {
        Box(content = face)
        Text(name, style = t.type.caption, color = t.colors.text, textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.fillMaxWidth())
    }
}

/** What stands for the likes nobody has seen yet: no one's colour, the app's own violet and rose. */
private val LIKES_TONE = Color(0xFFA26BD0)

private const val PRESSED = 0.94f

private object TrayLayout {
    val photo = 68.dp

    /** The ring's line and, with the gap in it, the whole ring. */
    val line = 2.5.dp
    val ring = 5.dp

    /** A circle with its ring and the room its name gets. */
    val cell = 80.dp

    /** How far the cell reaches past the photo's ring: the first ring starts at the gutter. */
    val reach = 1.dp
    val between = 6.dp
    val titleGap = 10.dp
    val nameGap = 6.dp

    /** The capsule with the number of likes, over the ring's lower edge. */
    val count = 20.dp
    val countPad = 7.dp
    val countGap = 3.dp
    val countIcon = 11.dp
    val countDrop = 5.dp
}
