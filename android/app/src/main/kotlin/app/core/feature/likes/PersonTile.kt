package app.core.feature.likes

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.card.LikeTarget
import app.core.feature.card.birthdayWish
import app.core.feature.card.isolate
import app.core.feature.card.nameAndAge
import app.core.i18n.AppLanguage
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.BlurHash
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.Photo
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.HeartSeal
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.LockedPerson
import app.core.ui.components.PhotoOrigin
import app.core.ui.components.PhotoPill
import app.core.ui.components.Pill
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.badgeShown
import app.core.ui.components.glassSource
import app.core.ui.components.photoOrigin
import app.core.ui.components.pressScale
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.components.rememberPhotoOrigin
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import kotlinx.coroutines.delay
import kotlin.math.PI
import kotlin.math.sin

/**
 * A person as a 3:4 tile: who likes the account, who viewed it, who is in
 * one of Explore's lists.
 *
 * Seen: the photo with «نام، سن», the badge and the online dot on a quiet
 * scrim, one tag at the top («سوپرلایک» in gold with a gold ring around the
 * tile, «رایگان امروز», «تولدشه», «جدید» or how long ago), their note on
 * glass, and the heart in the corner. While a like is on its way
 * ([liking]) the heart flies to the middle of the photo and waits there; not
 * sent, it goes back. A tap opens the profile, the photo flying into it.
 *
 * Hidden by the plan: [LockedPerson] in the tone the server gives, and a tap
 * opens the plans ([unlock] says so). When the plan opens the list while the
 * tile is on screen its curtain opens from the lock outwards, one tile after
 * the other, once the plans no longer cover it ([covered]).
 */
@Composable
internal fun PersonTile(
    tile: LikesTile,
    source: LikesSource,
    unlock: String,
    number: (Int) -> String,
    onOpen: () -> Unit,
    onLike: () -> Unit,
    modifier: Modifier = Modifier,
    onCongratulate: (LikeTarget) -> Unit = {},
    dailyReveal: Boolean = false,
    liking: Boolean = false,
    covered: Boolean = false,
    time: String? = null,
) {
    val t = AppTheme.template
    val item = tile.item
    val card = item.liker
    val radius = t.radii.card
    val shape = RoundedCornerShape(radius)
    val origin = rememberPhotoOrigin()
    val origins = LocalPhotoOrigins.current
    val curtain = rememberCurtain(hidden = card == null, place = tile.place, covered = covered)
    val closed by remember(curtain) { derivedStateOf { curtain.value < 1f } }
    val superlike = item.kind == LikeKind.Superlike
    val tag = when {
        superlike -> brandString(R.string.likes_superlike)
        dailyReveal -> brandString(R.string.likes_free_today)
        card?.birthday == true -> brandString(R.string.birthday_today)
        tile.fresh -> brandString(R.string.likes_new)
        else -> null
    }
    val note = item.comment?.takeIf { it.isNotBlank() && card != null }
    TileBox(
        shape = shape,
        label = if (card != null) brandString(R.string.likes_open_profile, isolate(card.name)) else unlock,
        description = card?.let { nameAndAge(it, number) } ?: brandString(hiddenPerson(source)),
        state = listOfNotNull(tag, time.takeIf { tag == null }, note).joinToString("، ".takeIf { LocalLayoutDirection.current == LayoutDirection.Rtl } ?: ", ").ifEmpty { null },
        onClick = {
            if (card != null) origins.leaveFrom(origin)
            onOpen()
        },
        modifier = modifier.fillMaxWidth().aspectRatio(PersonTileLayout.ASPECT),
    ) {
        val glass = if (note != null) rememberGlassBackdrop() else null
        if (card != null) {
            TilePhoto(
                card.photos.firstOrNull(),
                origin,
                radius,
                Modifier.graphicsLayer {
                    // Behind an opening curtain the photo settles into its place.
                    val near = lerp(PersonTileLayout.PHOTO_FROM, 1f, curtain.value)
                    scaleX = near
                    scaleY = near
                },
                glass,
            )
        }
        if (card == null || closed) {
            LockedPerson(toneOf(item), tile.place, Modifier.matchParentSize().opensFromMiddle { curtain.value }, shine = true)
        }
        if (card == null) {
            TileTag(tag, time, gold = superlike)
            return@TileBox
        }
        val flight = rememberHeartFlight(liking)
        val here = animateFloatAsState(if (origin.away) 0f else 1f, tween(Motion.SHORT_MS), label = "words")
        Box(
            Modifier.matchParentSize().graphicsLayer {
                alpha = here.value * (1f - 0.92f * flight.value.coerceIn(0f, 1f)) * ((curtain.value - 0.6f) / 0.4f).coerceIn(0f, 1f)
            },
        ) {
            if (superlike) Box(Modifier.matchParentSize().border(PersonTileLayout.goldRing, SuperGold, shape))
            TileTag(tag, time, gold = superlike)
            Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(bottom = PersonTileLayout.inset)) {
                // On their birthday the note's place holds «تبریک بگو», which opens a like with the wish already written.
                val wish = birthdayWish(card)
                if (note != null) {
                    TileNote(note, glass)
                } else if (wish != null) {
                    WishButton(onClick = { onCongratulate(wish) }, enabled = !liking, modifier = Modifier.padding(horizontal = PersonTileLayout.noteInset))
                }
                // Centred on the heart's circle and clear of it.
                Box(
                    Modifier.padding(start = PersonTileLayout.nameStart, end = PersonTileLayout.nameEnd).heightIn(min = PersonTileLayout.heart),
                    contentAlignment = Alignment.CenterStart,
                ) { TileName(card.name, card.age, number, verified = card.verified, online = card.activeRecently) }
            }
        }
        TileHeart(flight, liking, visible = { here.value * curtain.value }, onLike)
    }
}

/** What TalkBack says of someone hidden: what they did, never who. */
private fun hiddenPerson(source: LikesSource): Int = when (source) {
    LikesSource.Views -> R.string.likes_hidden_viewer
    LikesSource.SecondLook, LikesSource.QuickPasses -> R.string.likes_hidden_passed
    LikesSource.Likes, LikesSource.Explore -> R.string.likes_hidden_person
}

/** What every tile of a person does: it gives a little under the finger, and a tap opens its page. */
@Composable
internal fun TileBox(
    shape: Shape,
    label: String,
    description: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    state: String? = null,
    content: @Composable BoxScope.() -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Box(
        modifier
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .clip(shape)
            .background(AppTheme.template.colors.photoPlaceholder)
            .clickable(interactionSource = interaction, indication = null, onClickLabel = label, role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) {
                contentDescription = description
                if (state != null) stateDescription = state
            },
        content = content,
    )
}

/** A tile's photo under the dark its words need. The two fly into the page together ([origin]) and are what glass over them blurs ([glass]). */
@Composable
internal fun BoxScope.TilePhoto(photo: Photo?, origin: PhotoOrigin, radius: Dp, modifier: Modifier = Modifier, glass: GlassBackdrop? = null) {
    Box(
        Modifier
            .matchParentSize()
            .photoOrigin(origin, radius)
            .then(if (glass != null) Modifier.glassSource(glass) else Modifier)
            .tileScrim(),
    ) {
        PhotoImage(photo, null, modifier.fillMaxSize(), alignment = PersonTileLayout.face, use = PhotoUse.Tile)
    }
}

/**
 * The dark under a tile's words, measured from its bottom so a small tile
 * and a large one read alike: enough for white words on a white photo up to
 * 46 dp, and gone by [PersonTileLayout.scrim].
 */
private fun Modifier.tileScrim(): Modifier = drawWithCache {
    val high = PersonTileLayout.scrim.toPx().coerceAtMost(size.height)
    val top = size.height - high
    val dark = Brush.verticalGradient(
        0f to SCRIM.copy(alpha = 0f),
        0.34f to SCRIM.copy(alpha = 0.16f),
        0.64f to SCRIM.copy(alpha = 0.56f),
        1f to SCRIM.copy(alpha = 0.76f),
        startY = top,
        endY = size.height,
    )
    onDrawWithContent {
        drawContent()
        drawRect(dark, Offset(0f, top), Size(size.width, high))
    }
}

/** The one tag of a tile, at its top start. */
@Composable
private fun BoxScope.TileTag(tag: String?, time: String?, gold: Boolean) {
    val at = Modifier.align(Alignment.TopStart).padding(PersonTileLayout.inset)
    when {
        tag != null && gold -> GoldChip(tag, at)
        tag != null -> Pill(tag, at)
        time != null -> PhotoPill(time, at)
    }
}

/** «سوپرلایک» in gold with its star. */
@Composable
internal fun GoldChip(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(
        modifier.heightIn(min = 26.dp).background(SuperGold, CircleShape).padding(start = 8.dp, end = 10.dp, top = 2.dp, bottom = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(AppIcons.Star, contentDescription = null, tint = OnGold, modifier = Modifier.size(14.dp))
        Text(text, style = t.type.captionStrong, color = OnGold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** «تبریک بگو» on a photo: white with dark words in every template, in a 48 dp target. */
@Composable
private fun WishButton(onClick: () -> Unit, enabled: Boolean, modifier: Modifier) {
    val t = AppTheme.template
    Box(
        modifier.heightIn(min = 48.dp).clip(CircleShape).clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            brandString(R.string.birthday_congratulate),
            style = t.type.chipStrong,
            color = InkOnWhite,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.background(Color.White, CircleShape).padding(horizontal = 14.dp, vertical = 7.dp),
        )
    }
}

/** Their note on glass: its own script picks the quotes and the direction («…» right to left, “…” left to right). */
@Composable
private fun TileNote(note: String, glass: GlassBackdrop?) {
    val t = AppTheme.template
    val rtl = startsRightToLeft(note)
    GlassBox(
        RoundedCornerShape(PersonTileLayout.noteRadius),
        GlassStyle(fill = NOTE_GLASS, fallback = t.colors.noteFill, blur = t.sizes.glassBlur, stroke = t.colors.photoChipLine),
        Modifier.fillMaxWidth().padding(start = PersonTileLayout.noteInset, end = PersonTileLayout.noteInset, bottom = PersonTileLayout.noteGap),
        backdrop = glass,
        contentAlignment = Alignment.CenterStart,
    ) {
        Text(
            if (rtl) "«$note»" else "“$note”",
            style = t.type.bodySm.copy(textDirection = if (rtl) TextDirection.Rtl else TextDirection.Ltr),
            color = t.colors.onPhoto,
            // Large text takes a line more of the photo before it is cut.
            maxLines = if (LocalDensity.current.fontScale > 1.2f) 3 else 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 7.dp),
        )
    }
}

/** Whether [text]'s first strong letter is written right to left (Persian, Arabic, Hebrew). */
internal fun startsRightToLeft(text: String): Boolean {
    for (c in text) {
        when (Character.getDirectionality(c)) {
            Character.DIRECTIONALITY_RIGHT_TO_LEFT, Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC -> return true
            Character.DIRECTIONALITY_LEFT_TO_RIGHT -> return false
        }
    }
    return false
}

/**
 * A tile's words: «نام، سن», the badge and the online dot on one line where
 * there is room, else the name on a line of its own over the other three, so
 * a small phone or large text cuts nobody's name. Only a name longer than
 * the whole room ends in an ellipsis; the dot gives way first.
 * One measure pass, no subcomposition: a grid draws many of these.
 */
@Composable
internal fun TileName(name: String, age: Int?, number: (Int) -> String, verified: Boolean, online: Boolean) {
    val t = AppTheme.template
    val badged = badgeShown(verified)
    val style = t.type.h3
    val color = t.colors.onPhoto
    val comma = if (screenLanguage() == AppLanguage.FA) "، " else ", "
    Layout(
        content = {
            Text(isolate(name), style = style, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (age != null) {
                Text(comma, style = style, color = color, maxLines = 1, softWrap = false)
                Text(number(age), style = style, color = color, maxLines = 1, softWrap = false)
            }
            if (badged) VerifiedBadge(PersonTileLayout.badge)
            if (online) Box(Modifier.size(PersonTileLayout.onlineDot).background(OnlineOnPhoto, CircleShape))
        },
    ) { measurables, constraints ->
        val free = Constraints()
        val room = constraints.maxWidth
        val gap = PersonTileLayout.nameGap.roundToPx()
        val rest = measurables.drop(1).map { it.measure(free) }
        val commaBox = if (age != null) rest[0] else null
        val ageBox = if (age != null) rest[1] else null
        val badge = if (badged) rest[if (age != null) 2 else 0] else null
        val dot = if (online) rest.last() else null
        val natural = measurables[0].maxIntrinsicWidth(Constraints.Infinity)
        val marks = badge?.let { gap + it.width } ?: 0
        val together = natural + (commaBox?.width ?: 0) + (ageBox?.width ?: 0) + marks
        val oneLine = together <= room || (ageBox == null && badge == null)
        val words = measurables[0].measure(Constraints(maxWidth = room))
        // The line the age, the badge and the dot are on, from where it starts.
        val start = if (oneLine) words.width + (commaBox?.width ?: 0) else 0
        val afterAge = start + (ageBox?.width ?: 0)
        val badgeAt = if (badge != null) afterAge + (if (afterAge > 0) gap else 0) else afterAge
        val afterBadge = badgeAt + (badge?.width ?: 0)
        val dotAt = afterBadge + if (afterBadge > 0) gap else 0
        val shownDot = dot?.takeIf { dotAt + it.width <= room }
        val second = maxOf(ageBox?.height ?: 0, badge?.height ?: 0, dot?.height ?: 0)
        val lift = if (oneLine) 0 else PersonTileLayout.linesCloser.roundToPx()
        val height = if (oneLine) maxOf(words.height, second) else words.height + second - lift
        val width = maxOf(words.width, if (shownDot != null) dotAt + shownDot.width else afterBadge)
        layout(width.coerceAtMost(room), height) {
            val top = if (oneLine) 0 else words.height - lift
            val high = if (oneLine) height else second
            fun mid(h: Int) = top + (high - h) / 2
            words.placeRelative(0, if (oneLine) (height - words.height) / 2 else 0)
            if (oneLine) commaBox?.let { it.placeRelative(words.width, mid(it.height)) }
            ageBox?.let { it.placeRelative(start, mid(it.height)) }
            badge?.let { it.placeRelative(badgeAt, mid(it.height)) }
            shownDot?.let { it.placeRelative(dotAt, mid(it.height)) }
        }
    }
}

/**
 * The tile's heart in its corner (40 dp in a 48 dp target). On its way it
 * crosses to the middle of the photo in a small arc, growing, over a rose
 * wash; as it lands one ring goes out from it.
 */
@Composable
private fun BoxScope.TileHeart(flight: State<Float>, liking: Boolean, visible: () -> Float, onLike: () -> Unit) {
    val label = brandString(R.string.deck_action_like)
    val reduced = LocalReducedMotion.current
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val tile = remember { mutableStateOf(IntSize.Zero) }
    val ring = remember { Animatable(0f) }
    LaunchedEffect(liking) {
        ring.snapTo(0f)
        if (liking && !reduced) {
            delay(HEART_LANDS_MS)
            ring.animateTo(1f, tween(Motion.EMPHASIZED_MS, easing = Motion.EmphasizedDecelerate))
        }
    }
    Box(
        Modifier.matchParentSize().onSizeChanged { tile.value = it }.drawBehind {
            val p = flight.value.coerceIn(0f, 1f)
            if (p == 0f) return@drawBehind
            val middle = Offset(size.width / 2f, size.height * (1f - PersonTileLayout.MIDDLE))
            drawRect(Brush.radialGradient(listOf(HeartWash.copy(alpha = 0.56f * p), HeartWash.copy(alpha = 0.24f * p)), middle, size.maxDimension * 0.7f))
            val out = ring.value
            if (out > 0f && out < 1f) {
                drawCircle(Color.White.copy(alpha = 0.85f * (1f - out)), lerp(34f, 84f, out).dp.toPx(), middle, style = Stroke(lerp(5f, 1f, out).dp.toPx()))
            }
        },
    )
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val press = animateFloatAsState(if (pressed && !reduced) 0.86f else 1f, if (pressed) tween(Motion.INSTANT_MS) else Motion.likeRelease(), label = "press")
    Box(
        Modifier
            .align(Alignment.BottomEnd)
            .padding(PersonTileLayout.inset - (PersonTileLayout.heartTarget - PersonTileLayout.heart) / 2)
            .graphicsLayer {
                alpha = visible()
                val p = flight.value
                val home = (PersonTileLayout.inset + PersonTileLayout.heart / 2).toPx()
                val across = (tile.value.width / 2f - home) * p
                translationX = if (rtl) across else -across
                translationY = -(tile.value.height * PersonTileLayout.MIDDLE - home) * p - sin(PI.toFloat() * p.coerceIn(0f, 1f)) * 14.dp.toPx()
                val grown = press.value * (1f + PersonTileLayout.HEART_GROWS * p)
                scaleX = grown
                scaleY = grown
            }
            .size(PersonTileLayout.heartTarget)
            .clip(CircleShape)
            .clickable(interactionSource = interaction, indication = null, enabled = !liking, role = Role.Button, onClick = onLike)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { HeartSeal(PersonTileLayout.heart) }
}

/** 0 with the heart in its corner, 1 with it in the middle of the photo. Read it in a layer or while drawing. */
@Composable
private fun rememberHeartFlight(liking: Boolean): State<Float> {
    if (LocalReducedMotion.current) return remember { mutableFloatStateOf(0f) }
    return animateFloatAsState(if (liking) 1f else 0f, if (liking) spring(dampingRatio = 0.6f, stiffness = 220f) else Motion.snapBack(), label = "heart")
}

/** How far a tile's curtain is open: 0 while the plan hides the person, 1 once they are seen. */
@Composable
private fun rememberCurtain(hidden: Boolean, place: Int, covered: Boolean): Animatable<Float, AnimationVector1D> {
    val open = remember { Animatable(if (hidden) 0f else 1f) }
    val reduced = LocalReducedMotion.current
    LaunchedEffect(hidden, covered) {
        when {
            hidden -> open.snapTo(0f)
            covered || open.value == 1f -> Unit
            reduced -> open.animateTo(1f, tween(Motion.REDUCED_MS))
            else -> {
                delay(CURTAIN_LEAD_MS + place.coerceAtMost(CURTAIN_LAST) * CURTAIN_STEP_MS)
                open.animateTo(1f, tween(CURTAIN_MS, easing = Motion.Standard))
            }
        }
    }
    return open
}

/** Opens this element from its middle outwards, with a soft edge: what lies under it comes into sight ([open] from 0 to 1). */
private fun Modifier.opensFromMiddle(open: () -> Float): Modifier = this
    .graphicsLayer {
        // A layer of its own while it opens, for the hole to be cut out of; none at rest.
        compositingStrategy = if (open() > 0f) CompositingStrategy.Offscreen else CompositingStrategy.Auto
    }
    .drawWithContent {
        drawContent()
        val far = size.maxDimension * 1.15f * open()
        if (far > 0f) {
            drawCircle(Brush.radialGradient(0f to Color.Black, 0.58f to Color.Black, 1f to Color.Transparent, center = center, radius = far), far, center, blendMode = BlendMode.DstOut)
        }
    }

/** The colour the server gives in place of a hidden photo (its hash's average); a tile that opens keeps the one it had. */
@Composable
private fun toneOf(item: LikeItem): Color {
    val hash = remember { arrayOf(item.blurhash) }
    if (item.liker == null) hash[0] = item.blurhash
    return remember(hash[0]) { tone(hash[0]) }
}

private fun tone(hash: String?): Color = hash?.let(BlurHash::averageColour)?.let { Color(it) } ?: NO_TONE

/** The rest of a locked list as its last tile: «و ۲۴ نفر دیگه» over one more of them. */
@Composable
internal fun MorePeopleTile(text: String, unlock: String, like: LikesTile, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    TileBox(
        shape = RoundedCornerShape(t.radii.card),
        label = unlock,
        description = text,
        onClick = onOpen,
        modifier = modifier.fillMaxWidth().aspectRatio(PersonTileLayout.ASPECT),
    ) {
        LockedPerson(tone(like.item.blurhash), like.place + 1, Modifier.matchParentSize(), lock = 0.dp)
        Box(Modifier.matchParentSize().background(SCRIM.copy(alpha = 0.5f)))
        Text(
            text,
            style = t.type.h3,
            color = t.colors.onPhoto,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            modifier = Modifier.align(Alignment.Center).padding(horizontal = 14.dp),
        )
    }
}

/** A tile's place while the first page is on its way. */
@Composable
internal fun SkeletonTile(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().aspectRatio(PersonTileLayout.ASPECT).skeleton(RoundedCornerShape(AppTheme.template.radii.card)))
}

/** The first faces of a list, one over the other, ringed in the [ground] they lie on; the soft figures of [LockedPerson] where the plan hides them. */
@Composable
internal fun Faces(items: List<LikeItem>, size: Dp, ground: Color, modifier: Modifier = Modifier) {
    val ring = size * 0.06f
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(-size * 0.32f)) {
        items.take(FACES).forEachIndexed { index, item ->
            Box(Modifier.size(size).background(ground, CircleShape).padding(ring).clip(CircleShape)) {
                val face = item.liker?.photos?.firstOrNull()
                if (face != null) PhotoImage(face, null, Modifier.fillMaxSize(), alignment = PersonTileLayout.face, use = PhotoUse.Face) else LockedPerson(tone(item.blurhash), index, Modifier.fillMaxSize(), lock = 0.dp)
            }
        }
    }
}

private const val FACES = 3

/** The measures every tile of a person keeps, in Likes, the views, Explore and (smaller) on Home's shelf. */
internal object PersonTileLayout {
    /** Portrait, as the photos are taken. */
    const val ASPECT = 3f / 4f

    /** Faces sit high in a portrait. */
    val face = BiasAlignment(0f, -0.6f)

    /** From the tile's edge to its tag and its heart. */
    val inset = 10.dp
    val scrim = 132.dp
    val goldRing = 2.dp

    /** The note 8 dp above the words. */
    val noteInset = 8.dp
    val noteGap = 8.dp
    val noteRadius = 14.dp

    /** The words run up to the heart's circle; close enough together that an ordinary name keeps its badge and its dot. */
    val nameStart = 12.dp
    val nameEnd = 54.dp
    val nameGap = 4.dp

    /** The two lines of a name that needs both stand closer than text does. */
    val linesCloser = 4.dp
    val badge = 18.dp
    val onlineDot = 10.dp

    val heart = 40.dp
    val heartTarget = 48.dp

    /** Where the heart lands: this share of the tile's height above its bottom, more than twice its size. */
    const val MIDDLE = 0.54f
    const val HEART_GROWS = 1.25f

    /** The photo's size as its curtain starts to open. */
    const val PHOTO_FROM = 1.1f
}

/** A super like's gold, on photos only and the same in both templates: what is paid for is rose, what is rare is gold. */
internal val SuperGold: Brush = Brush.linearGradient(listOf(Color(0xFFFFE7A6), Color(0xFFF9C555), Color(0xFFE9A02A)))
private val OnGold = Color(0xFF3A2400)

/** The words on white over a photo or the festive ground: the light template's ink, in both. */
internal val InkOnWhite = Color(0xFF17131F)

/** Over a photo while a heart lies on it: the warm end of the heart's own colours. */
private val HeartWash = Color(0xFFE5306F)

/** Someone online, on a photo's dark: brighter than the pages' green, the same in both templates. */
private val OnlineOnPhoto = Color(0xFF4ADE8B)
private val SCRIM = Color(0xFF0D0915)
private val NOTE_GLASS = Color(0x75100E16)

/** A hidden person the server gave no colour for. */
private val NO_TONE = Color(0xFFB7A6D4)

private const val HEART_LANDS_MS = 230L
private const val CURTAIN_LEAD_MS = 160L
private const val CURTAIN_STEP_MS = 40L
private const val CURTAIN_MS = 640

/** The tiles past the first screens open together with the last of them. */
private const val CURTAIN_LAST = 12
