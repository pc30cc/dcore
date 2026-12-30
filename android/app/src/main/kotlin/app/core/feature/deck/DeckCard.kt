package app.core.feature.deck

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.Placeable
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.CardMedia
import app.core.feature.card.CardVideoFrame
import app.core.feature.card.CardVideoPlayButton
import app.core.feature.card.CardVideoPlayback
import app.core.feature.card.CardVideoSoundButton
import app.core.feature.card.CardVideoState
import app.core.feature.card.VideoLayout
import app.core.feature.card.jobLine
import app.core.feature.card.locationLine
import app.core.feature.card.media
import app.core.feature.card.rememberCardVideoState
import app.core.feature.card.rememberVideoAutoplay
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.model.ProfileCard
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.NameLine
import app.core.ui.components.ONLINE_ON_PHOTO
import app.core.ui.components.PhotoOrigin
import app.core.ui.components.StoryProgress
import app.core.ui.components.glassSource
import app.core.ui.components.liquid
import app.core.ui.components.photoOrigin
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlin.math.abs

/** The words on a card's photo: what they take, for the shade under them and for a finger that starts on them, and how far that has pulled them up. */
@Stable
class CardWords {
    /** The height of the name block (px), its fact included. */
    var height by mutableIntStateOf(0)
        internal set

    /** How far a finger has them off their place (px, up is negative). The photo under them stays where it is: it is the page's own. */
    var pulled by mutableFloatStateOf(0f)
        private set

    private var motion: Job? = null

    /** The finger moved them on, wherever they were on their way back. */
    internal fun pull(by: Float) {
        motion?.cancel()
        pulled = (pulled + by).coerceAtMost(0f)
    }

    /** Back to their place. */
    internal suspend fun settle(reduced: Boolean) = coroutineScope {
        motion = coroutineContext.job
        if (reduced) pulled = 0f else animate(pulled, 0f, animationSpec = Motion.snapBack()) { at, _ -> pulled = at }
    }
}

/**
 * The face of a card: the photo edge to edge, and on it the story bars
 * [storyTop] from the top and, [infoBottom] above the bottom, the person in a
 * few words ([CardInfo]): the name and age, one quiet line, and under it one
 * thing about them, another on each photo ([facts], as [rememberCardFacts]
 * orders them).
 *
 * Tapping the start or end side pages through the photos (the end side of
 * the reading direction is "next", and after the last the first comes
 * round); the next one slides in from the side the reading goes to, and
 * before the first there is a small bump. A card with a video has it as the
 * second page ([media]): it plays muted while it is the page shown and
 * [playVideo] ([video] is its state, kept by the stack), with the speaker
 * just above the name and, while it does not play, the play button over it
 * on the [interactive] card. [origin] marks the photo as what the profile
 * opens out of, and [glass] takes the photo in its shade, for the glass on
 * it to blur.
 */
@Composable
fun DeckCardFace(
    card: ProfileCard,
    photoIndex: Int,
    onPhotoIndex: (Int) -> Unit,
    number: (Int) -> String,
    modifier: Modifier = Modifier,
    facts: List<CardFact> = emptyList(),
    interactive: Boolean = true,
    infoBottom: Dp = 0.dp,
    storyTop: Dp = DeckLayout.storyInset,
    onOpenInfo: (() -> Unit)? = null,
    words: CardWords = remember { CardWords() },
    origin: PhotoOrigin? = null,
    glass: GlassBackdrop = rememberGlassBackdrop(),
    video: CardVideoState? = null,
    playVideo: Boolean = interactive,
) {
    val media = remember(card.photos, card.video) { card.media() }
    val index = photoIndex.coerceIn(0, (media.size - 1).coerceAtLeast(0))
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val haptics = rememberHaptics()
    val reduced = LocalReducedMotion.current
    val scope = rememberCoroutineScope()
    val bump = remember(card.id) { Animatable(0f) }
    val turn = rememberPhotoTurn(card.id, index)

    // The tap outlives a recomposition: it reads where the card stands now. A reference to a local function is equal
    // to the one before it whatever it captured, so holding `page` itself kept the first photo's index: forward worked, back never did.
    val at by rememberUpdatedState(index)
    val turnTo by rememberUpdatedState(onPhotoIndex)
    fun page(forward: Boolean) {
        // After the last one the first comes round again.
        val next = if (!forward) at - 1 else if (media.size > 1) (at + 1) % media.size else at + 1
        if (next in media.indices) {
            haptics(Touch.Select)
            turn.asked = forward
            turnTo(next)
        } else if (!reduced) {
            // At either end: a small bump instead of nothing.
            haptics(Touch.Refuse)
            scope.launch {
                bump.animateTo(if (forward != rtl) -1f else 1f, spring(stiffness = 2_000f))
                bump.animateTo(0f, spring(dampingRatio = 0.4f, stiffness = 700f))
            }
        }
    }

    val item = media.getOrNull(index)
    val clip = (item as? CardMedia.Clip)?.let { video?.takeIf { state -> state.video == it.video } ?: rememberCardVideoState(card.id, it.video) }
    val playing = if (clip != null) {
        val autoplay = rememberVideoAutoplay()
        CardVideoPlayback(clip, visible = playVideo, autoplay = autoplay)
        clip.plays(playVideo, autoplay)
    } else {
        false
    }

    Box(modifier.background(AppTheme.template.colors.photoPlaceholder)) {
        // Where nothing can be blurred the photo is not recorded for it either.
        Box(Modifier.fillMaxSize().then(if (liquid(glass)) Modifier.glassSource(glass) else Modifier)) {
            Box(
                Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        // A little larger while it bumps, so its own edge never shows.
                        val away = bump.value * CardLayout.bump.toPx()
                        translationX = away
                        val cover = if (size.width > 0f) 1f + 2f * abs(away) / size.width else 1f
                        scaleX = cover
                        scaleY = cover
                    }
                    .then(if (origin != null) Modifier.photoOrigin(origin, 0.dp) else Modifier)
                    .then(
                        if (interactive) {
                            Modifier.pointerInput(card.id, rtl) {
                                detectTapGestures { offset ->
                                    // The end side of the reading direction is "next".
                                    page(if (rtl) offset.x < size.width / 2f else offset.x > size.width / 2f)
                                }
                            }
                        } else {
                            Modifier
                        },
                    ),
            ) {
                turn.layers(index).forEach { page ->
                    key(page) {
                        val layer = Modifier.fillMaxSize().then(if (page == index) Modifier.comingIn(turn, rtl, reduced) else Modifier)
                        val picture = media.getOrNull(page)
                        if (picture is CardMedia.Clip) {
                            CardVideoFrame(clip ?: rememberCardVideoState(card.id, picture.video), layer, Alignment.TopCenter)
                        } else {
                            PhotoImage((picture as? CardMedia.Picture)?.photo, contentDescription = null, alignment = Alignment.TopCenter, modifier = layer)
                        }
                    }
                }
            }
            Box(Modifier.fillMaxSize().cardShade(words, infoBottom))
        }
        if (media.size > 1) {
            StoryProgress(count = media.size, current = index, modifier = Modifier.padding(top = storyTop).clearAndSetSemantics { })
        }
        val controlled = clip?.takeIf { interactive }
        if (controlled != null) CardVideoPlayButton(controlled, playing)
        Column(
            Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth()
                .padding(bottom = infoBottom)
                .graphicsLayer { translationY = words.pulled },
        ) {
            // The deck's header covers the top end here: the speaker sits at the end, just above the name.
            if (controlled != null) CardVideoSoundButton(controlled, Modifier.align(Alignment.End).padding(end = VideoLayout.edge, bottom = VideoLayout.aboveInfo))
            CardInfo(
                card,
                number,
                onPhoto = true,
                job = true,
                onOpen = onOpenInfo,
                fact = (item as? CardMedia.Picture)?.let { facts.getOrNull(it.index) },
                glass = glass,
                modifier = Modifier.padding(horizontal = Space.gutter).onSizeChanged { words.height = it.height },
            )
        }
    }
}

/**
 * The person in a few words: the name and age large ([NameLine]), then one
 * quiet line, «آنلاین» with its green dot, the job and «{city}، {n} کیلومتر»
 * ([QuietLine]), and under it one [fact]. On the photo in white
 * (`--type-name-photo`, the line in `--type-body-strong`), or on the page in
 * ink (`--type-h1`, `--type-body`). With [job] the card's job is on the
 * line, ellipsised first when there is no room.
 *
 * On the deck the card's own description speaks for it, so this says only
 * what a tap does: [onOpen] (a tap on the name block, no icon) opens the
 * full profile, «دیدن پروفایل» to TalkBack; on the photo it is part of the
 * card's own node, on the page its own button. Where nothing else speaks
 * for the person (the full profile), [description] is what TalkBack reads,
 * as a heading.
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
    fact: CardFact? = null,
    glass: GlassBackdrop? = null,
) {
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
        NameLine(name = card.name, age = card.age?.let(number), verified = card.verified, onPhoto = onPhoto)
        QuietLine(
            online = card.activeRecently,
            job = if (job) jobLine(card) else null,
            place = locationLine(card, number),
            onPhoto = onPhoto,
            modifier = Modifier.padding(top = if (onPhoto) CardLayout.metaGapOnPhoto else 0.dp),
        )
        if (onPhoto) FactOnPhoto(fact, glass)
    }
}

/**
 * «● آنلاین · معمار · تهران، ۴ کیلومتر», whatever of it is known, on one
 * line: the job gives way first, ellipsised. Where even a short job has no
 * room (larger type, a long city) the place goes to a line of its own.
 */
@Composable
private fun QuietLine(online: Boolean, job: String?, place: String?, onPhoto: Boolean, modifier: Modifier = Modifier) {
    if (!online && job == null && place == null) return
    val t = AppTheme.template
    val style = if (onPhoto) t.type.bodyStrong else t.type.body
    val quiet = if (onPhoto) t.colors.onPhoto2 else t.colors.text2
    val dot: @Composable (LinePart) -> Unit = { part ->
        Box(Modifier.layoutId(part).size(CardLayout.lineDot).background(quiet.copy(alpha = quiet.alpha * 0.7f), CircleShape))
    }
    Layout(
        {
            if (online) {
                Row(Modifier.layoutId(LinePart.Online), horizontalArrangement = Arrangement.spacedBy(CardLayout.onlineGap), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(CardLayout.onlineDot).background(if (onPhoto) ONLINE_ON_PHOTO else t.colors.online, CircleShape))
                    Text(brandString(R.string.ui_online), style = style, color = if (onPhoto) t.colors.onPhoto else t.colors.onlineText, maxLines = 1)
                }
            }
            if (job != null) Text(job, style = style, color = quiet, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.layoutId(LinePart.Job))
            if (place != null) Text(place, style = style, color = quiet, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.layoutId(LinePart.Place))
            if (online && (job != null || place != null)) dot(LinePart.AfterOnline)
            if (job != null && place != null) dot(LinePart.AfterJob)
        },
        modifier,
    ) { measurables, constraints ->
        fun part(id: LinePart): Measurable? = measurables.firstOrNull { it.layoutId == id }
        val room = constraints.maxWidth
        val free = Constraints(maxWidth = room)
        val gap = CardLayout.lineGap.roundToPx()
        val dots = listOf(LinePart.AfterOnline, LinePart.AfterJob).associateWith { part(it)?.measure(Constraints()) }
        fun after(id: LinePart) = dots[id]?.let { it.width + 2 * gap } ?: 0
        val first = part(LinePart.Online)?.measure(free)
        val last = part(LinePart.Place)?.measure(free)
        val middle = part(LinePart.Job)
        val beside = (first?.width ?: 0) + (last?.width ?: 0) + after(LinePart.AfterOnline) + after(LinePart.AfterJob)
        val least = middle?.maxIntrinsicWidth(Constraints.Infinity)?.coerceAtMost(CardLayout.jobLeast.roundToPx()) ?: 0
        val oneLine = beside + least <= room || (first == null && middle == null)
        val jobRoom = if (oneLine) room - beside else room - (first?.width ?: 0) - after(LinePart.AfterOnline)
        val job1 = middle?.measure(Constraints(maxWidth = jobRoom.coerceAtLeast(0)))
        // What stands on the first line, each with the dot after it; the place may be on the second.
        val line = buildList<Placeable> {
            first?.let(::add)
            if (first != null && (job1 != null || oneLine)) dots[LinePart.AfterOnline]?.let(::add)
            job1?.let(::add)
            if (oneLine && job1 != null) dots[LinePart.AfterJob]?.let(::add)
            if (oneLine) last?.let(::add)
        }
        val height = line.maxOfOrNull { it.height } ?: 0
        val second = last?.takeIf { !oneLine }
        layout(room, height + (second?.height ?: 0)) {
            var x = 0
            line.forEach { piece ->
                val isDot = piece in dots.values
                if (isDot) x += gap
                piece.placeRelative(x, (height - piece.height) / 2)
                x += piece.width + if (isDot) gap else 0
            }
            second?.placeRelative(0, height)
        }
    }
}

private enum class LinePart { Online, AfterOnline, Job, AfterJob, Place }

/**
 * The dark the bars and the words stand on, as light as white type allows
 * on the brightest photo. It follows the words' own height ([words]) and
 * eases out over the photo at both ends, so that no edge shows on it.
 */
private fun Modifier.cardShade(words: CardWords, bottom: Dp): Modifier = drawWithCache {
    val top = CardLayout.topShade.toPx()
    val wordsTop = size.height - bottom.toPx() - words.height
    val fade = minOf(CardLayout.shadeFade.toPx(), size.height * CardLayout.SHADE_FADE_SHARE)
    val from = (wordsTop - fade).coerceAtLeast(0f)
    // By the line under the name the shade is as dark as small white type needs on the brightest photo.
    val full = (wordsTop + CardLayout.nameLine.toPx()).coerceAtMost(size.height)
    val bend = ((full - from) / (size.height - from).coerceAtLeast(1f)).coerceIn(0f, 1f)
    val above = Brush.verticalGradient(*eased(CardLayout.TOP_SHADE, 0f), endY = top)
    // One gradient for both parts: where two met, a line would cross the photo as soon as the card turns.
    val below = Brush.verticalGradient(
        *eased(0f, CardLayout.WORDS_SHADE, end = bend),
        *eased(CardLayout.WORDS_SHADE, CardLayout.BOTTOM_SHADE, start = bend),
        startY = from,
        endY = size.height,
    )
    onDrawBehind {
        drawRect(above, size = Size(size.width, top))
        drawRect(below, topLeft = Offset(0f, from), size = Size(size.width, size.height - from))
    }
}

/** Black from one strength to another along a soft curve, flat at both ends, between two places of a gradient. */
private fun eased(from: Float, to: Float, start: Float = 0f, end: Float = 1f): Array<Pair<Float, Color>> = Array(SHADE_STEPS + 1) { step ->
    val x = step / SHADE_STEPS.toFloat()
    val curve = x * x * x * (x * (x * 6f - 15f) + 10f)
    start + (end - start) * x to Color.Black.copy(alpha = from + (to - from) * curve)
}

private const val SHADE_STEPS = 12

/** A card's photo taking the place of the one before it. */
@Stable
private class PhotoTurn(val from: Int?, val forward: Boolean, private val memory: Memory) {
    /** 0 as it starts to come, 1 in its place. */
    val way = Animatable(if (from == null) 1f else 0f)
    val moving: Boolean by derivedStateOf { way.value < 1f }

    /** The way the reader asked to go, when a tap did: after the last photo, "next" is the first. */
    var asked: Boolean? by memory::asked

    /** The pages to draw now, the lower first. */
    fun layers(index: Int): List<Int> = if (from != null && moving) listOf(from, index) else listOf(index)

    class Memory {
        var shown: Int? = null
        var asked: Boolean? = null
    }
}

@Composable
private fun rememberPhotoTurn(cardId: String, index: Int): PhotoTurn {
    val memory = remember(cardId) { PhotoTurn.Memory() }
    val turn = remember(memory, index) {
        val before = memory.shown?.takeIf { it != index }
        PhotoTurn(before, forward = memory.asked ?: (index > (before ?: 0)), memory)
    }
    SideEffect {
        if (memory.shown != index) memory.asked = null
        memory.shown = index
    }
    val reduced = LocalReducedMotion.current
    LaunchedEffect(turn) { turn.way.animateTo(1f, tween(if (reduced) Motion.REDUCED_MS else Motion.SHORT_MS, easing = Motion.Standard)) }
    return turn
}

/** The photo on its way in: from the side the reading goes to when it is the next one, and from the other side on the way back. */
private fun Modifier.comingIn(turn: PhotoTurn, rtl: Boolean, reduced: Boolean): Modifier =
    if (turn.from == null) {
        this
    } else {
        graphicsLayer {
            val left = 1f - turn.way.value
            alpha = turn.way.value
            compositingStrategy = CompositingStrategy.ModulateAlpha
            if (!reduced) translationX = left * CardLayout.photoSlide.toPx() * if (turn.forward != rtl) 1f else -1f
        }
    }

private object CardLayout {
    /** How far the photo gives way at its first page. */
    val bump = 10.dp

    /** How far a photo slides as it comes in. */
    val photoSlide = 24.dp

    /** Between the name and the line under it. */
    val metaGapOnPhoto = 2.dp
    val onlineDot = 10.dp
    val onlineGap = 6.dp
    val lineDot = 3.dp
    val lineGap = 7.dp

    /** A job cut shorter than this says nothing: the place goes to the next line instead. */
    val jobLeast = 72.dp

    val topShade = 168.dp
    const val TOP_SHADE = 0.5f

    /** How far over the words their shade begins; less on a short screen. */
    val shadeFade = 168.dp
    const val SHADE_FADE_SHARE = 0.2f

    /** The name line, by the end of which the shade is [WORDS_SHADE] black: 4.5:1 for the quiet words too, on a white photo. */
    val nameLine = 46.dp
    const val WORDS_SHADE = 0.59f
    const val BOTTOM_SHADE = 0.65f
}
