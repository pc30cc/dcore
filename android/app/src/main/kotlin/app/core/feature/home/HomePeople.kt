package app.core.feature.home

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.isolate
import app.core.feature.card.nameAndAge
import app.core.feature.card.rememberNumbers
import app.core.feature.likes.Faces
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.feature.likes.TileBox
import app.core.feature.likes.TileName
import app.core.feature.likes.TilePhoto
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.LikeItem
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.RollingNumber
import app.core.ui.components.TextAction
import app.core.ui.components.pressScale
import app.core.ui.components.rememberPhotoOrigin
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Tint

/** Who liked the profile and who viewed it, side by side, each in its own colour. */
@Composable
internal fun Interests(likes: LikesUiState?, newLikes: Int, views: LikesUiState?, actions: HomeActions, modifier: Modifier = Modifier) {
    val tints = AppTheme.template.tints
    // Smaller faces on a small phone, so the icon beside them keeps its size.
    val narrow = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() } < PeopleLayout.narrow
    val face = if (narrow) PeopleLayout.faceNarrow else PeopleLayout.face
    Row(modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(PeopleLayout.gap)) {
        Interest(tints.rose, AppIcons.Heart, brandString(R.string.home_likes), likes, face, actions.onLikes, new = newLikes)
        Interest(tints.violet, AppIcons.Eye, brandString(R.string.home_views), views, face, actions.onViews)
    }
}

/**
 * How many liked or viewed the profile, with the faces of the last ones
 * (the soft figures of someone hidden, until the plan shows them), each
 * [face] wide. The number is said once it is read, with how many of them are
 * [new] beside it (under it where there is no room); its place is kept until
 * then.
 */
@Composable
private fun RowScope.Interest(tint: Tint, icon: ImageVector, label: String, list: LikesUiState?, face: Dp, onClick: () -> Unit, new: Int = 0) {
    val t = AppTheme.template
    val language = screenLanguage()
    val read = list?.takeIf { it.status == LikesStatus.Ready }
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Column(
        Modifier
            .weight(1f)
            .fillMaxHeight()
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .clip(RoundedCornerShape(t.radii.card))
            .background(tint.fill)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .padding(start = Space.lg, end = Space.lg, top = Space.lg, bottom = 14.dp)
            .semantics(mergeDescendants = true) {},
    ) {
        AnimatedContent(
            targetState = read?.items.orEmpty().take(3),
            transitionSpec = { fadeIn(tween(Motion.MEDIUM_MS)) togetherWith fadeOut(tween(Motion.SHORT_MS)) },
            contentKey = { it.isEmpty() },
            label = "faces",
            modifier = Modifier.heightIn(min = face),
        ) { items ->
            if (items.isEmpty()) {
                Box(Modifier.size(face).background(tint.ink.copy(alpha = 0.12f), CircleShape), contentAlignment = Alignment.Center) {
                    Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(22.dp))
                }
            } else {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Faces(items, face, tint.fill)
                    Spacer(Modifier.weight(1f))
                    Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(20.dp))
                }
            }
        }
        Spacer(Modifier.height(Space.md))
        val number = t.type.display
        CountLine {
            Box(contentAlignment = Alignment.CenterStart) {
                // One height for whatever stands here, so nothing moves once the number is known.
                Text(Numerals.format(0, language), style = number, modifier = Modifier.alpha(0f).clearAndSetSemantics {})
                when {
                    // Said in words: a Persian zero of this size reads as a dot.
                    read?.total == 0 -> Text(brandString(R.string.home_none), style = t.type.h2, color = tint.ink)
                    read != null -> RollingNumber(read.total, Numerals.format(read.total, language) + if (read.totalPlus) "+" else "", number, tint.ink)
                    // Read, and it did not come: a dash, not an empty place.
                    list?.status == LikesStatus.Offline || list?.status == LikesStatus.Failed -> Text("–", style = number, color = tint.ink)
                }
            }
            if (read != null && new > 0) {
                Text(
                    brandString(R.string.home_new, Numerals.format(new, language)),
                    style = t.type.captionStrong,
                    color = tint.fill,
                    maxLines = 1,
                    modifier = Modifier.background(tint.ink, CircleShape).padding(horizontal = 9.dp, vertical = 3.dp),
                )
            }
        }
        Text(label, style = t.type.bodySm, color = t.colors.text2)
    }
}

/**
 * A count with how many of them are new beside it, or under it where one line
 * has no room for both. Each is asked how wide it is by itself first, so the
 * two tiles side by side still agree on one height (a [Row] cuts the second
 * one, a FlowRow counts on one line and then takes two).
 */
@Composable
private fun CountLine(content: @Composable () -> Unit) {
    Layout(content) { parts, constraints ->
        val gap = Space.sm.roundToPx()
        val oneLine = parts.sumOf { it.maxIntrinsicWidth(Constraints.Infinity) } + gap * (parts.size - 1) <= constraints.maxWidth
        val boxes = parts.map { it.measure(Constraints(maxWidth = constraints.maxWidth)) }
        if (oneLine) {
            val high = boxes.maxOf { it.height }
            layout(boxes.sumOf { it.width } + gap * (boxes.size - 1), high) {
                var x = 0
                for (box in boxes) {
                    box.placeRelative(x, (high - box.height) / 2)
                    x += box.width + gap
                }
            }
        } else {
            // A little air under the second line, before the words that follow.
            layout(boxes.maxOf { it.width }, boxes.sumOf { it.height } + Space.xs.roundToPx()) {
                var y = 0
                for (box in boxes) {
                    box.placeRelative(0, y)
                    y += box.height
                }
            }
        }
    }
}

/** A few people to meet, in a row that runs off the screen's edge; «همه» leads to all of them. Left out when there is nobody. */
@Composable
internal fun Shelf(title: String, people: LikesUiState, actions: HomeActions, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val number = rememberNumbers()
    val shown = remember(people.items) { people.items.filter { it.liker != null }.distinctBy { it.liker?.id }.take(SHELF) }
    Column(modifier) {
        Row(Modifier.fillMaxWidth().padding(start = Space.gutter, end = PeopleLayout.allEnd), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = t.type.h2, color = t.colors.text, modifier = Modifier.weight(1f).semantics { heading() })
            val all = brandString(R.string.home_all)
            TextAction(all, actions.onPeople, Modifier.semantics { contentDescription = "$all, $title" })
        }
        LazyRow(
            Modifier.fillMaxWidth().height(PeopleLayout.personHeight),
            contentPadding = PaddingValues(horizontal = Space.gutter),
            horizontalArrangement = Arrangement.spacedBy(PeopleLayout.gap),
            userScrollEnabled = shown.isNotEmpty(),
        ) {
            if (shown.isEmpty()) {
                items(PLACES, key = { "place:$it" }) { Box(Modifier.animateItem().size(PeopleLayout.personWidth, PeopleLayout.personHeight).skeleton(RoundedCornerShape(PeopleLayout.radius))) }
            }
            items(shown, key = { it.liker?.id.orEmpty() }) { item -> Person(item, number, { actions.onPerson(item) }, Modifier.animateItem()) }
        }
    }
}

/** One of the shelf: the photo with the name and the age on it; the photo flies into the page it opens. */
@Composable
private fun Person(item: LikeItem, number: (Int) -> String, onOpen: () -> Unit, modifier: Modifier) {
    val card = item.liker ?: return
    val origin = rememberPhotoOrigin()
    val origins = LocalPhotoOrigins.current
    TileBox(
        shape = RoundedCornerShape(PeopleLayout.radius),
        label = brandString(R.string.likes_open_profile, isolate(card.name)),
        description = nameAndAge(card, number),
        onClick = {
            origins.leaveFrom(origin)
            onOpen()
        },
        modifier = modifier.size(PeopleLayout.personWidth, PeopleLayout.personHeight),
    ) {
        TilePhoto(card.photos.firstOrNull(), origin, PeopleLayout.radius)
        Box(
            Modifier.align(Alignment.BottomStart).padding(Space.md).graphicsLayer { alpha = if (origin.away) 0f else 1f }.clearAndSetSemantics {},
        ) { TileName(card.name, card.age, number, verified = false, online = card.activeRecently) }
    }
}

private const val SHELF = 10
private const val PLACES = 3

private object PeopleLayout {
    val gap = 12.dp
    val face = 38.dp

    /** The faces on a window narrower than this. */
    val narrow = 350.dp
    val faceNarrow = 30.dp
    val allEnd = 8.dp
    val personWidth = 132.dp
    val personHeight = 176.dp
    val radius = 20.dp
}
