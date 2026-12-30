package app.core.feature.card

import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.model.Photo
import app.core.model.ProfileCard
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.glassSource
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Haptics
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

/**
 * The person's photos on the first screen, the video second ([media]), as
 * one ring: a finger turns them either way and after the last the first
 * comes round. A tap goes forward the same way, and back until the first.
 */
@Stable
internal class ProfilePhotos(val pager: PagerState, val media: List<CardMedia>, private val scope: CoroutineScope, private val haptics: Haptics, private val calm: Boolean) {
    /** The one in view, from 0. */
    val shown: Int get() = if (media.isEmpty()) 0 else pager.currentPage % media.size

    val item: CardMedia? get() = media.getOrNull(shown)

    /** The photo in view; null on the video. */
    val picture: CardMedia.Picture? get() = item as? CardMedia.Picture

    /** Where a finger has them: 1.5 is halfway from the second to the third. Read it while drawing. */
    val at: Float get() = if (media.isEmpty()) 0f else (pager.currentPage % media.size + pager.currentPageOffsetFraction).mod(media.size.toFloat())

    fun forward() = turn(1)

    fun back() {
        // Before the first there is nothing.
        if (media.size > 1 && pager.targetPage % media.size > 0) turn(-1) else haptics(Touch.Refuse)
    }

    private fun turn(step: Int) {
        if (media.size < 2) return haptics(Touch.Refuse)
        val next = pager.targetPage + step
        scope.launch { if (calm) pager.scrollToPage(next) else pager.animateScrollToPage(next, animationSpec = tween(Motion.LONG_MS, easing = Motion.EmphasizedDecelerate)) }
    }
}

/** The [ProfilePhotos] of [card], open at [start]; [onShown] each time another one is in view. */
@Composable
internal fun rememberProfilePhotos(card: ProfileCard, start: Int, onShown: (Int) -> Unit): ProfilePhotos {
    val media = remember(card.photos, card.video) { card.media() }
    val count = media.size.coerceAtLeast(1)
    val pager = rememberPagerState(initialPage = (if (count > 1) count * ROUNDS else 0) + start.coerceIn(0, count - 1)) { if (count > 1) 2 * count * ROUNDS else 1 }
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    val calm = LocalReducedMotion.current
    val tell by rememberUpdatedState(onShown)
    LaunchedEffect(pager, count) {
        snapshotFlow { pager.currentPage % count }.drop(1).collect {
            haptics(Touch.Select)
            tell(it)
        }
    }
    return remember(pager, media, calm) { ProfilePhotos(pager, media, scope, haptics, calm) }
}

/** How many times round the photos go to either side of where they open: more than anyone turns them. */
private const val ROUNDS = 500

/**
 * The first screen: the photos over the whole window, cut as the deck's card
 * cuts them, with the story bars and the shades for the words on them.
 * Scrolling away, the photo goes at half the page's pace ([scrolled], px)
 * and the page comes up over it with round corners. [hidden] while the photo that opened the page is still on its way here.
 *
 * TalkBack has the photos as one thing with its place among them (the video
 * as "Video, N seconds") and what can be done with it as actions; to a
 * finger, the start and end sides turn them, a long press likes the one in
 * view, and the words, as on the deck's card, lead on ([onWords]).
 */
@Composable
internal fun ProfileHero(
    card: ProfileCard,
    photos: ProfilePhotos,
    video: CardVideoState?,
    number: (Int) -> String,
    height: Dp,
    statusTop: Dp,
    backdrop: GlassBackdrop,
    scrolled: () -> Float,
    hidden: () -> Boolean,
    /** Where the words on it begin (px from its top), and how much of them is still on it: the shade is theirs. */
    words: () -> Float,
    wordsOn: () -> Float,
    onWords: () -> Unit,
    onLikePhoto: ((Int) -> Unit)?,
) {
    val clip = video?.takeIf { photos.item is CardMedia.Clip }
    val playing = if (clip != null) {
        val autoplay = rememberVideoAutoplay()
        CardVideoPlayback(clip, visible = true, autoplay = autoplay)
        clip.plays(true, autoplay)
    } else {
        false
    }
    val t = AppTheme.template
    Box(Modifier.fillMaxWidth().height(height).clipToBounds().pageOver(t.colors.bg, t.radii.xl, scrolled)) {
        Box(Modifier.fillMaxSize().photoTurns(photos, onLikePhoto, words, onWords).photosSaid(card, photos, clip, playing, number, onLikePhoto)) {
            Box(
                Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        translationY = scrolled() * HeroLayout.PHOTO_PACE
                        alpha = if (hidden()) 0f else 1f
                    }
                    .glassSource(backdrop),
            ) {
                HorizontalPager(photos.pager, Modifier.fillMaxSize(), beyondViewportPageCount = 1, userScrollEnabled = photos.media.size > 1) { page ->
                    val item = photos.media.getOrNull(if (photos.media.isEmpty()) 0 else page % photos.media.size)
                    if (item is CardMedia.Clip && video != null) {
                        CardVideoFrame(video, Modifier.fillMaxSize(), HeroLayout.cut)
                    } else {
                        HeroPhoto((item as? CardMedia.Picture)?.photo, Modifier.fillMaxSize())
                    }
                }
            }
        }
        Box(Modifier.fillMaxSize().shade(words, wordsOn))
        if (photos.media.size > 1) StoryBars(photos, Modifier.padding(top = statusTop + HeroLayout.storyBelowStatus))
        // Under the close and «بیشتر», which stay up over the photo.
        if (clip != null) CardVideoControls(clip, playing, top = statusTop + HeroLayout.chrome + VideoLayout.belowStories)
    }
}

/** The round top of the page that comes up over the photo; it grows as the page does, so that at rest the photo is whole. */
private fun Modifier.pageOver(ground: Color, corner: Dp, scrolled: () -> Float): Modifier = drawWithContent {
    drawContent()
    val top = minOf(corner.toPx(), scrolled())
    if (top > 0f) drawRoundRect(ground, Offset(0f, size.height - top), Size(size.width, 2 * top), CornerRadius(top))
}

/**
 * The dark the bars and the words stand on, the deck card's own: as light
 * as white type allows on the brightest photo. It goes where the words go
 * and leaves the photo with them ([on]), without an edge anywhere.
 */
private fun Modifier.shade(words: () -> Float, on: () -> Float): Modifier = drawWithCache {
    val top = HeroLayout.topShade.toPx()
    val above = Brush.verticalGradient(*eased(HeroLayout.TOP_SHADE, 0f), endY = top)
    val fade = minOf(HeroLayout.shadeFade.toPx(), size.height * HeroLayout.SHADE_FADE_SHARE)
    val dark = fade + HeroLayout.nameLine.toPx()
    val rise = Brush.verticalGradient(*eased(0f, HeroLayout.WORDS_SHADE), endY = dark)
    val under = Brush.verticalGradient(*eased(HeroLayout.WORDS_SHADE, HeroLayout.BOTTOM_SHADE), endY = size.height / 2f)
    onDrawBehind {
        drawRect(above, size = Size(size.width, top))
        val left = on()
        val from = (words() - fade).coerceAtMost(size.height)
        if (left > 0f) {
            translate(top = from) { drawRect(rise, size = Size(size.width, dark), alpha = left) }
            // By the line under the name the shade is as dark as small white type needs.
            translate(top = from + dark) { drawRect(under, size = Size(size.width, size.height), alpha = left) }
        }
    }
}

/** Black from one strength to another along a soft curve, flat at both ends. */
private fun eased(from: Float, to: Float): Array<Pair<Float, Color>> = Array(SHADE_STEPS + 1) { step ->
    val x = step / SHADE_STEPS.toFloat()
    val curve = x * x * x * (x * (x * 6f - 15f) + 10f)
    x to Color.Black.copy(alpha = from + (to - from) * curve)
}

private const val SHADE_STEPS = 12

/** A photo over the whole window, cut as the deck's card cuts it: the same picture, to the pixel. */
@Composable
internal fun HeroPhoto(photo: Photo?, modifier: Modifier) = PhotoImage(photo, contentDescription = null, modifier = modifier, alignment = HeroLayout.cut)

/** What the photo that opens the page is, while it is on its way: the one in view, the video as its poster. */
internal fun CardMedia?.still(): Photo? = when (this) {
    is CardMedia.Picture -> photo
    is CardMedia.Clip -> posterOf(video)
    null -> null
}

/**
 * A tap on the start or end side turns the photos (the end side of the
 * reading direction is "next"), from the [words] down it is [onWords]; a
 * long press likes the photo in view.
 */
@Composable
private fun Modifier.photoTurns(photos: ProfilePhotos, onLike: ((Int) -> Unit)?, words: () -> Float, onWords: () -> Unit): Modifier {
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val like by rememberUpdatedState(onLike)
    val from by rememberUpdatedState(words)
    val lead by rememberUpdatedState(onWords)
    return pointerInput(photos, rtl) {
        detectTapGestures(
            onTap = { at ->
                val start = if (rtl) at.x > size.width / 2f else at.x < size.width / 2f
                if (at.y >= from()) lead() else if (start) photos.back() else photos.forward()
            },
            onLongPress = { photos.picture?.let { picture -> like?.invoke(picture.index) } },
        )
    }
}

@Composable
private fun Modifier.photosSaid(card: ProfileCard, photos: ProfilePhotos, clip: CardVideoState?, playing: Boolean, number: (Int) -> String, onLike: ((Int) -> Unit)?): Modifier {
    val count = card.photos.size.coerceAtLeast(1)
    val position = when (val item = photos.item) {
        is CardMedia.Clip -> videoLabel(item.video, number)
        else -> brandString(R.string.profile_view_photo, number((photos.picture?.index ?: photos.shown) + 1), number(count))
    }
    val whose = brandString(R.string.profile_view_photos, isolate(card.name))
    val next = brandString(R.string.deck_action_next_photo)
    val previous = brandString(R.string.deck_action_previous_photo)
    val likeThis = brandString(R.string.like_photo)
    val clipActions = if (clip != null) videoActions(clip, playing) else emptyList()
    val liked = photos.picture?.index
    val shown = photos.shown
    return clearAndSetSemantics {
        // What it is, then where it stands: read once each.
        contentDescription = whose
        stateDescription = position
        customActions = buildList {
            if (shown + 1 < photos.media.size) add(CustomAccessibilityAction(next) { photos.forward(); true })
            if (shown > 0) add(CustomAccessibilityAction(previous) { photos.back(); true })
            if (onLike != null && liked != null) add(CustomAccessibilityAction(likeThis) { onLike(liked); true })
            addAll(clipActions)
        }
    }
}

/** The bars over the photos, as the deck's: here they fill and empty with the finger that turns the photos. */
@Composable
private fun StoryBars(photos: ProfilePhotos, modifier: Modifier) {
    val c = AppTheme.template.colors
    Canvas(modifier.fillMaxWidth().padding(horizontal = HeroLayout.storySide).height(HeroLayout.story)) {
        val count = photos.media.size
        val gap = HeroLayout.storyGap.toPx()
        val width = (size.width - gap * (count - 1)) / count
        val edge = 1.dp.toPx()
        val rtl = layoutDirection == LayoutDirection.Rtl
        val round = CornerRadius(size.height / 2f)
        for (i in 0 until count) {
            val left = (if (rtl) count - 1 - i else i) * (width + gap)
            drawRoundRect(c.storyEdge, Offset(left - edge, -edge), Size(width + 2 * edge, size.height + 2 * edge), CornerRadius(size.height / 2f + edge))
            drawRoundRect(c.storyTrack, Offset(left, 0f), Size(width, size.height), round)
            val filled = width * storyFill(i, photos.at, count)
            if (filled > 0f) drawRoundRect(c.storyFill, Offset(if (rtl) left + width - filled else left, 0f), Size(filled, size.height), round)
        }
    }
}

/**
 * How full the bar of photo [index] of [count] is while the photos stand at
 * [at]: full up to the one in view, the next one filling as it comes in.
 * From the last to the first all but the first empty again.
 */
internal fun storyFill(index: Int, at: Float, count: Int): Float {
    val last = (count - 1).toFloat()
    return if (at <= last) (at - index + 1f).coerceIn(0f, 1f) else if (index == 0) 1f else 1f - (at - last)
}

/** Where things stand on the first screen; what the deck's card also has stands where it stands there. */
internal object HeroLayout {
    val cut = Alignment.TopCenter

    /** The design's status bar; a phone's own is used when it is taller. */
    val statusBar = 32.dp
    val storyBelowStatus = 8.dp
    val storySide = 12.dp
    val storyGap = 4.dp
    val story = 3.5.dp

    /** The bottom of the close and «بیشتر», under the status bar. */
    val chrome = 68.dp

    val topShade = 168.dp
    const val TOP_SHADE = 0.5f

    /** How far over the words their shade begins; less on a short screen. */
    val shadeFade = 168.dp
    const val SHADE_FADE_SHARE = 0.2f

    /** The name line, by the end of which the shade is [WORDS_SHADE] black: 4.5:1 for the quiet words too, on a white photo. */
    val nameLine = 46.dp
    const val WORDS_SHADE = 0.59f
    const val BOTTOM_SHADE = 0.65f

    /** The photo's pace against the page's while it scrolls away. */
    const val PHOTO_PACE = 0.5f
}
