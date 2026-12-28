package app.core.feature.deck

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.CardMedia
import app.core.feature.card.CardVideoControls
import app.core.feature.card.CardVideoPlayButton
import app.core.feature.card.CardVideoSoundButton
import app.core.feature.card.CardVideoFrame
import app.core.feature.card.CardVideoPlayback
import app.core.feature.card.CardVideoState
import app.core.feature.card.VideoLayout
import app.core.feature.card.jobLine
import app.core.feature.card.media
import app.core.feature.card.rememberCardVideoState
import app.core.feature.card.rememberVideoAutoplay
import app.core.feature.card.locationLine
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.model.ProfileCard
import app.core.ui.components.NameLine
import app.core.ui.components.PhotoScrimBottom
import app.core.ui.components.PhotoScrimTop
import app.core.ui.components.StoryProgress
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DeckStyle
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Space
import kotlinx.coroutines.launch

/**
 * The face of a card, by the template's deck switch:
 * - bleed (neon): the photo edge to edge under the status bar, the top
 *   scrim (190 dp) and the bottom one (56 %), the story bars [storyTop]
 *   from the top, and the name, age, badge, online dot, the job and
 *   «{city}، {n} کیلومتر» on the photo, [infoBottom] above the window's bottom;
 * - card (white): the photo inset with `--r-photo` corners, the story bars
 *   12 dp inside it over an 84 dp scrim at 70 %; the name, the job and the
 *   line are drawn under the photo by the screen ([CardInfo]), not on it.
 * Tapping the start or end side of the photo pages through the photos (the
 * end side of the reading direction is "next"), with a small bump at either
 * end. A card with a video has it as the second page ([media]): it plays
 * muted while it is the page shown and [playVideo] ([video] is its state,
 * kept by the stack), with the speaker and, while it does not play, the
 * play button over it on the [interactive] card; the speaker is at the top
 * end on a card photo, and at the end just above the name on a photo edge to
 * edge (the deck's header holds the top end there). The job is one line
 * between the name and the city, ellipsised, only when the card holds one. Nothing else is on the card: no bio, chips or
 * icons.
 */
@Composable
fun DeckCardFace(
    card: ProfileCard,
    photoIndex: Int,
    onPhotoIndex: (Int) -> Unit,
    number: (Int) -> String,
    modifier: Modifier = Modifier,
    interactive: Boolean = true,
    infoBottom: Dp = 0.dp,
    storyTop: Dp = DeckLayout.storyInset,
    onOpenInfo: (() -> Unit)? = null,
    video: CardVideoState? = null,
    playVideo: Boolean = interactive,
) {
    val t = AppTheme.template
    val bleed = t.switches.deck == DeckStyle.Bleed
    val media = remember(card.photos, card.video) { card.media() }
    val index = photoIndex.coerceIn(0, (media.size - 1).coerceAtLeast(0))
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val haptics = LocalHapticFeedback.current
    val reduced = LocalReducedMotion.current
    val scope = rememberCoroutineScope()
    val nudge = remember(card.id) { Animatable(0f) }
    val nudgePx = with(LocalDensity.current) { DeckLayout.nudge.toPx() }

    // The tap outlives a recomposition: it reads where the card stands now. A reference to a local function is equal
    // to the one before it whatever it captured, so holding `page` itself kept the first photo's index: forward worked, back never did.
    val at by rememberUpdatedState(index)
    val turnTo by rememberUpdatedState(onPhotoIndex)
    fun page(forward: Boolean) {
        // After the last one the first comes round again.
        val next = if (!forward) at - 1 else if (media.size > 1) (at + 1) % media.size else at + 1
        if (next in media.indices) {
            turnTo(next)
            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
        } else if (!reduced) {
            // At either end: a small bump instead of nothing.
            haptics.performHapticFeedback(HapticFeedbackType.Reject)
            scope.launch {
                val direction = if (forward != rtl) -1f else 1f
                nudge.animateTo(direction * nudgePx, spring(stiffness = 2_000f))
                nudge.animateTo(0f, spring(dampingRatio = 0.4f, stiffness = 700f))
            }
        }
    }

    // Edge to edge the photo has no corners to round.
    val shape = if (bleed) RectangleShape else RoundedCornerShape(t.radii.photo)
    val item = media.getOrNull(index)
    val clip = (item as? CardMedia.Clip)?.let { video?.takeIf { state -> state.video == it.video } ?: rememberCardVideoState(card.id, it.video) }
    val playing = if (clip != null) {
        val autoplay = rememberVideoAutoplay()
        CardVideoPlayback(clip, visible = playVideo, autoplay = autoplay)
        clip.plays(playVideo, autoplay)
    } else {
        false
    }

    Box(
        modifier
            .clip(shape)
            .background(t.colors.photoPlaceholder, shape),
    ) {
        val surface = Modifier
            .fillMaxSize()
            .graphicsLayer { translationX = nudge.value }
            .then(
                if (interactive) {
                    Modifier.pointerInput(card.id, rtl) {
                        detectTapGestures { offset ->
                            // The end side of the reading direction is "next".
                            val endSide = if (rtl) offset.x < size.width / 2f else offset.x > size.width / 2f
                            page(endSide)
                        }
                    }
                } else {
                    Modifier
                },
            )
        if (clip != null) {
            CardVideoFrame(clip, surface, Alignment.TopCenter)
        } else {
            PhotoImage(
                photo = (item as? CardMedia.Picture)?.photo,
                contentDescription = null,
                alignment = Alignment.TopCenter,
                modifier = surface,
            )
        }
        if (bleed) {
            PhotoScrimTop()
            PhotoScrimBottom(Modifier.align(Alignment.BottomCenter).fillMaxHeight(DeckLayout.BOTTOM_SCRIM))
        } else {
            PhotoScrimTop(Modifier.alpha(DeckLayout.CARD_SCRIM_ALPHA), height = DeckLayout.cardScrim)
        }
        val stories = if (bleed) storyTop else DeckLayout.storyInset
        if (media.size > 1) {
            StoryProgress(
                count = media.size,
                current = index,
                progress = 1f,
                modifier = Modifier.padding(top = stories).clearAndSetSemantics { },
            )
        }
        val controlled = clip?.takeIf { interactive }
        if (controlled != null) {
            if (bleed) CardVideoPlayButton(controlled, playing) else CardVideoControls(controlled, playing, top = stories + VideoLayout.belowStories)
        }
        if (bleed && controlled != null) {
            // The deck's header covers the top end here: the speaker sits at the end, just above the name.
            Column(
                Modifier
                    .align(Alignment.BottomStart)
                    .fillMaxWidth()
                    .padding(bottom = infoBottom),
            ) {
                CardVideoSoundButton(controlled, Modifier.align(Alignment.End).padding(end = VideoLayout.edge, bottom = VideoLayout.aboveInfo))
                CardInfo(
                    card,
                    number,
                    onPhoto = true,
                    job = true,
                    onOpen = onOpenInfo,
                    modifier = Modifier.padding(start = Space.gutter, end = DeckLayout.infoEnd),
                )
            }
        } else if (bleed) {
            CardInfo(
                card,
                number,
                onPhoto = true,
                job = true,
                onOpen = onOpenInfo,
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(start = Space.gutter, end = DeckLayout.infoEnd, bottom = infoBottom),
            )
        }
    }
}

/**
 * The name line and «{city}، {n} کیلومتر»: on the photo in `--on-photo`
 * (`--type-name-photo`, the meta in `--type-body-strong` `--on-photo-2`), or
 * under a card photo in ink (`--type-h1`, the meta in `--type-body`
 * `--text-2`). The online dot is plain green; never the word. With [job]
 * (the deck's card), the card's job between them, one line in the meta's
 * style, ellipsised; nothing when the card holds none.
 *
 * On the deck the card's own description speaks for it, so this says only
 * what a tap does: [onOpen] (a tap on the name block, no icon) opens the
 * full profile, «دیدن پروفایل» to TalkBack; on the photo it is part of the
 * card's own node, under a card photo its own button. Where nothing else
 * speaks for the person (the full profile), [description] is what TalkBack
 * reads, as a heading.
 */
@Composable
fun CardInfo(
    card: ProfileCard,
    number: (Int) -> String,
    onPhoto: Boolean,
    modifier: Modifier = Modifier,
    description: String? = null,
    job: Boolean = false,
    onOpen: (() -> Unit)? = null,
) {
    val t = AppTheme.template
    val metaStyle = if (onPhoto) t.type.bodyStrong else t.type.body
    val metaColor = if (onPhoto) t.colors.onPhoto2 else t.colors.text2
    val metaGap = if (onPhoto) DeckLayout.metaGapOnPhoto else 0.dp
    val openLabel = brandString(R.string.deck_action_details)
    val open by rememberUpdatedState(onOpen)
    val semantics = when {
        description != null -> Modifier.clearAndSetSemantics {
            contentDescription = description
            heading()
        }
        onOpen != null -> Modifier.clearAndSetSemantics {
            if (!onPhoto) {
                contentDescription = openLabel
                role = Role.Button
            }
            onClick(openLabel) { open?.invoke(); open != null }
        }
        else -> Modifier.clearAndSetSemantics { }
    }
    // A tap opens the profile; a drag that starts here still moves the card (the tap gives way once it is a drag).
    val tap = if (onOpen != null) {
        Modifier
            .heightIn(min = DeckLayout.infoTarget)
            .pointerInput(Unit) { detectTapGestures(onTap = { open?.invoke() }) }
    } else {
        Modifier
    }
    Column(modifier.fillMaxWidth().then(tap).then(semantics), verticalArrangement = Arrangement.Bottom) {
        NameLine(
            name = card.name,
            age = card.age?.let(number),
            verified = card.verified,
            online = card.activeRecently,
            onPhoto = onPhoto,
        )
        if (job) {
            jobLine(card)?.let { line ->
                Text(line, style = metaStyle, color = metaColor, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = metaGap))
            }
        }
        locationLine(card, number)?.let { meta ->
            Text(meta, style = metaStyle, color = metaColor, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = metaGap))
        }
    }
}
