package app.core.feature.auth.welcome

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.ScrollableDefaults
import androidx.compose.foundation.gestures.scrollable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.outerShadow
import kotlinx.coroutines.launch
import kotlin.math.PI
import kotlin.math.absoluteValue
import kotlin.math.sin

/**
 * The welcome's three first-run pages (owner, 2026-12-28): people nearby,
 * what everyone is looking for, a safe conversation. Shown in the welcome's
 * hero until the person has gone past it once; Sign up and Sign in stay under
 * them, so no page has to be read first.
 *
 * The people are nobody: pictures made for this app by a model (Z-Image
 * Turbo, Apache 2.0), cropped into `drawable-nodpi/welcome_*`. Never a member's photo. Everything around
 * them is made of the template's tokens, so both templates and every brand
 * get their own.
 */
internal enum class IntroPage(@param:StringRes val title: Int, @param:StringRes val body: Int) {
    Near(R.string.intro_near_title, R.string.intro_near_body),
    Intentions(R.string.intro_intentions_title, R.string.intro_intentions_body),
    Safe(R.string.intro_safe_title, R.string.intro_safe_body),
}

/** Signed distance of [page] from what is in view, in pages, positive when it is still to come. */
private fun PagerState.distanceOf(page: Int): Float = page - currentPage - currentPageOffsetFraction

/** The scenes, one per page, filling the height the welcome leaves them. They say nothing to a screen reader. */
@Composable
internal fun IntroScenes(pager: PagerState, modifier: Modifier) {
    HorizontalPager(pager, modifier.clearAndSetSemantics {}, beyondViewportPageCount = 1, key = { it }) { index ->
        val distance = remember(pager, index) { derivedStateOf { pager.distanceOf(index) } }
        val shown = remember(pager, index) { derivedStateOf { pager.currentPage == index } }
        Scene(distance, shown) {
            when (IntroPage.entries[index]) {
                IntroPage.Near -> NearScene()
                IntroPage.Intentions -> IntentionsScene()
                IntroPage.Safe -> SafeScene()
            }
        }
    }
}

/**
 * The pages' words: all three are laid out in the same place, so the buttons
 * under them never move, and each fades with its page. Dragging them turns
 * the pages too; a screen reader reads the current one and turns the pages
 * from its actions menu.
 */
@Composable
internal fun IntroTexts(pager: PagerState, modifier: Modifier) {
    val t = AppTheme.template
    val direction = LocalLayoutDirection.current
    val scope = rememberCoroutineScope()
    val next = brandString(R.string.intro_next)
    val previous = brandString(R.string.intro_previous)
    Box(
        modifier.scrollable(
            state = pager,
            orientation = Orientation.Horizontal,
            reverseDirection = ScrollableDefaults.reverseDirection(direction, Orientation.Horizontal, reverseScrolling = false),
            flingBehavior = PagerDefaults.flingBehavior(pager),
        ),
    ) {
        IntroPage.entries.forEach { page ->
            val index = page.ordinal
            val spoken = if (pager.currentPage == index) {
                Modifier.semantics(mergeDescendants = true) {
                    heading()
                    customActions = buildList {
                        if (index < IntroPage.entries.lastIndex) {
                            add(CustomAccessibilityAction(next) { scope.launch { pager.animateScrollToPage(index + 1) }; true })
                        }
                        if (index > 0) {
                            add(CustomAccessibilityAction(previous) { scope.launch { pager.animateScrollToPage(index - 1) }; true })
                        }
                    }
                }
            } else {
                Modifier.clearAndSetSemantics {}
            }
            Column(
                Modifier
                    .fillMaxWidth()
                    .graphicsLayer {
                        val distance = pager.distanceOf(index)
                        alpha = (1f - distance.absoluteValue * 2f).coerceIn(0f, 1f)
                        translationX = distance * IntroLayout.textSlide.toPx() * if (direction == LayoutDirection.Rtl) -1 else 1
                    }
                    .then(spoken),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(brandString(page.title), style = t.type.h1, color = t.colors.text, textAlign = TextAlign.Center)
                Spacer(Modifier.height(Space.sm))
                Text(brandString(page.body), style = t.type.body, color = t.colors.text2, textAlign = TextAlign.Center)
            }
        }
    }
}

/** Which page this is: the current one's dot is a bar in the accent, stretching as the pages turn. */
@Composable
internal fun IntroDots(pager: PagerState, modifier: Modifier = Modifier) {
    val c = AppTheme.template.colors
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    Canvas(modifier.size(IntroLayout.dotsWidth, IntroLayout.dot)) {
        val dot = IntroLayout.dot.toPx()
        val bar = IntroLayout.dotBar.toPx()
        var x = 0f
        for (index in IntroPage.entries.indices) {
            val near = (1f - pager.distanceOf(index).absoluteValue).coerceIn(0f, 1f)
            val width = dot + (bar - dot) * near
            val left = if (rtl) size.width - x - width else x
            drawRoundRect(lerp(c.lineStrong, c.primary, near), Offset(left, 0f), Size(width, dot), CornerRadius(dot / 2))
            x += width + IntroLayout.dotGap.toPx()
        }
    }
}

// MARK: - The stage

/**
 * What moves a scene's pieces: the page's place ([distance]), how far it has
 * come in, the slow clock they float on, and the direction pages lie in.
 */
private class Stage(
    val distance: State<Float>,
    val entered: Animatable<Float, AnimationVector1D>,
    val clock: State<Float>,
    val sign: Int,
    val still: Boolean,
) {
    /**
     * A piece at [x], [y] on the board: it springs in at its turn ([order]),
     * drifts with the pages (more the nearer it is, [depth]) and floats a few
     * dp ([float]). Every value is read while drawing: nothing recomposes.
     */
    @Composable
    fun Piece(
        x: Dp,
        y: Dp,
        order: Int,
        depth: Float = 0f,
        tilt: Float = 0f,
        float: Dp = 0.dp,
        phase: Float = 0f,
        content: @Composable BoxScope.() -> Unit,
    ) {
        Box(
            Modifier
                .absoluteOffset(x, y)
                .graphicsLayer {
                    val raw = ((entered.value * ENTER_MS - order * STAGGER_MS) / PIECE_MS).coerceIn(0f, 1f)
                    val eased = overshoot(raw)
                    // Shadows lie outside the piece: faded in place, not cut to its box.
                    compositingStrategy = CompositingStrategy.ModulateAlpha
                    scaleX = 0.6f + 0.4f * eased
                    scaleY = 0.6f + 0.4f * eased
                    alpha = (raw * 2.5f).coerceAtMost(1f)
                    rotationZ = tilt * eased
                    translationX = distance.value * sign * depth * PARALLAX.toPx()
                    translationY = if (still) 0f else sin((clock.value + phase) * 2 * PI).toFloat() * float.toPx()
                },
            content = content,
        )
    }
}

/** Past the mark by a tenth, then back (the "back" ease-out). */
private fun overshoot(t: Float): Float {
    val s = 1.7f
    val p = t - 1f
    return p * p * ((s + 1f) * p + s) + 1f
}

/**
 * One scene on its 360 × 380 dp board, scaled to the room there is and left
 * out when that is too small to read. The board is physical, the same in both
 * directions; its text keeps the screen's direction and ignores the reader's
 * font scale (it is a picture; the page's own words follow it).
 */
@Composable
private fun Scene(distance: State<Float>, shown: State<Boolean>, content: @Composable Stage.() -> Unit) {
    val still = LocalReducedMotion.current
    val direction = LocalLayoutDirection.current
    val entered = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(shown.value) {
        if (shown.value && entered.value < 1f) entered.animateTo(1f, tween(ENTER_MS, easing = LinearEasing))
    }
    val clock = if (still) {
        remember { mutableFloatStateOf(0f) }
    } else {
        rememberInfiniteTransition(label = "scene").animateFloat(0f, 1f, infiniteRepeatable(tween(CLOCK_MS, easing = LinearEasing)), label = "clock")
    }
    val stage = remember(distance, entered, clock, direction, still) {
        Stage(distance, entered, clock, if (direction == LayoutDirection.Rtl) -1 else 1, still)
    }
    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val scale = minOf(IntroLayout.MAX_SCALE, maxWidth / IntroLayout.boardWidth, maxHeight / IntroLayout.boardHeight)
        if (scale < IntroLayout.MIN_SCALE) return@BoxWithConstraints
        val density = LocalDensity.current
        CompositionLocalProvider(LocalDensity provides Density(density.density * scale, fontScale = 1f)) {
            Box(Modifier.requiredSize(IntroLayout.boardWidth, IntroLayout.boardHeight), contentAlignment = AbsoluteAlignment.TopLeft) {
                stage.content()
            }
        }
    }
}

/** The soft light and dashed rings behind every scene, the welcome orbit's own. */
@Composable
private fun Stage.Backdrop() {
    val template = AppTheme.template
    val accent = template.colors.primary
    Canvas(Modifier.fillMaxSize()) {
        val centre = Offset(size.width / 2, size.height * 0.49f)
        val glow = 215.dp.toPx()
        val tint = accent.copy(alpha = if (template.dark) 0.34f else 0.2f)
        drawCircle(
            Brush.radialGradient(0f to tint, 0.55f to tint.copy(alpha = tint.alpha * 0.45f), 1f to tint.copy(alpha = 0f), center = centre, radius = glow),
            glow,
            centre,
        )
        val dash = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 5.dp.toPx()), clock.value * 16.dp.toPx())
        for (radius in listOf(128.dp, 178.dp)) {
            drawCircle(accent.copy(alpha = 0.28f), radius.toPx(), centre, style = Stroke(1.2.dp.toPx(), pathEffect = dash))
        }
    }
}

/** One of the pictures, cut to [shape]. */
@Composable
private fun Person(@DrawableRes art: Int, shape: Shape, modifier: Modifier) {
    Image(painterResource(art), contentDescription = null, contentScale = ContentScale.Crop, modifier = modifier.clip(shape))
}

@Composable
private fun Modifier.floating(shape: Shape, fill: Color = AppTheme.template.colors.surfaceDialog): Modifier {
    val t = AppTheme.template
    return outerShadow(shape, t.shadows.floatShadow).background(t.colors.surfaceDialog, shape).border(1.dp, t.colors.line, shape)
}

/** A small round badge with one icon. */
@Composable
private fun Badge(icon: ImageVector, size: Dp, tint: Color) {
    Box(Modifier.size(size).floating(CircleShape), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(size * 0.5f))
    }
}

/** The one "yes": the like button's own fill, with [icon] on it. */
@Composable
private fun YesButton(icon: ImageVector, size: Dp) {
    val t = AppTheme.template
    Box(
        Modifier.size(size).outerShadow(CircleShape, t.shadows.glowLike).background(t.paints.likeFill, CircleShape).border(3.dp, t.colors.bg, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = t.colors.onLike, modifier = Modifier.size(size * 0.48f))
    }
}

// MARK: - 1. People nearby

@Composable
private fun Stage.NearScene() {
    val t = AppTheme.template
    Backdrop()
    Piece(12.dp, 58.dp, order = 0, depth = 0.5f, tilt = -11f, float = 3.dp, phase = 0.2f) { PhotoCard(R.drawable.welcome_card_left, 160.dp, 220.dp) }
    Piece(188.dp, 58.dp, order = 1, depth = 0.7f, tilt = 11f, float = 3.dp, phase = 0.6f) { PhotoCard(R.drawable.welcome_card_right, 160.dp, 220.dp) }
    Piece(87.dp, 40.dp, order = 2, depth = 1.2f, float = 4.dp) {
        PhotoCard(R.drawable.welcome_card_nora, 186.dp, 268.dp) {
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.55f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.78f))))
            Row(
                Modifier.align(Alignment.BottomStart).padding(start = 16.dp, end = 16.dp, bottom = 40.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(brandString(R.string.intro_sample_person), style = t.type.h2, color = t.colors.onPhoto, maxLines = 1)
                Box(Modifier.size(11.dp).background(t.colors.online, CircleShape).border(1.5.dp, Color.White, CircleShape))
            }
        }
    }
    Piece(8.dp, 24.dp, order = 4, depth = 2f, float = 5.dp, phase = 0.35f) {
        Row(
            Modifier.floating(CircleShape).padding(horizontal = 13.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Icon(AppIcons.Pin, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(17.dp))
            Text(brandString(R.string.intro_sample_distance), style = t.type.chipStrong, color = t.colors.text, maxLines = 1)
        }
    }
    Piece(304.dp, 236.dp, order = 5, depth = 2.2f, tilt = 10f, float = 6.dp, phase = 0.75f) { Badge(AppIcons.Star, 48.dp, t.colors.superIcon) }
    Piece(84.dp, 290.dp, order = 5, depth = 1.7f, float = 4.dp) { Badge(AppIcons.CloseBold, 54.dp, t.colors.text2) }
    Piece(142.dp, 276.dp, order = 6, depth = 1.7f, float = 4.dp) { YesButton(AppIcons.Heart, 76.dp) }
    Piece(222.dp, 290.dp, order = 7, depth = 1.7f, float = 4.dp) { Badge(AppIcons.Chat, 54.dp, t.colors.primary) }
}

/** A deck card: the picture in a page-colour edge. */
@Composable
private fun PhotoCard(@DrawableRes art: Int, width: Dp, height: Dp, over: @Composable BoxScope.() -> Unit = {}) {
    val t = AppTheme.template
    val outer = RoundedCornerShape(26.dp)
    val inner = RoundedCornerShape(22.dp)
    Box(Modifier.size(width, height).outerShadow(outer, t.shadows.floatShadow).background(t.colors.bg, outer).padding(4.dp).clip(inner)) {
        Person(art, inner, Modifier.fillMaxSize())
        over()
    }
}

// MARK: - 2. What everyone is looking for

@Composable
private fun Stage.IntentionsScene() {
    val t = AppTheme.template
    Backdrop()
    // Two people meeting, as the mark's two circles do.
    Piece(22.dp, 48.dp, order = 0, depth = 0.6f, float = 4.dp, phase = 0.1f) { MeetingFace(R.drawable.welcome_face_first) }
    Piece(164.dp, 48.dp, order = 1, depth = 1f, float = 4.dp, phase = 0.6f) { MeetingFace(R.drawable.welcome_face_second) }
    Piece(148.dp, 172.dp, order = 3, depth = 1.5f, float = 3.dp) { YesButton(AppIcons.Heart, 64.dp) }
    Piece(20.dp, 24.dp, order = 5, depth = 2f, tilt = -10f, float = 5.dp, phase = 0.3f) { Badge(AppIcons.Sparkle, 46.dp, t.colors.primary) }
    Piece(302.dp, 192.dp, order = 6, depth = 2.2f, tilt = 10f, float = 5.dp, phase = 0.8f) { Badge(AppIcons.CheckBold, 44.dp, t.colors.onlineText) }
    // The three answers take turns being the chosen one.
    val chosen by remember(this) { derivedStateOf { if (still) 0 else (clock.value * 6).toInt() % 3 } }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
        Column(Modifier.fillMaxWidth().padding(bottom = 8.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Piece(0.dp, 0.dp, order = 4, depth = 1.6f) { Answer(AppIcons.HeartLine, brandString(R.string.intention_serious), chosen == 0) }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Piece(0.dp, 0.dp, order = 5, depth = 1.9f) { Answer(AppIcons.Rings, brandString(R.string.intention_marriage), chosen == 1) }
                Piece(0.dp, 0.dp, order = 6, depth = 2.2f) { Answer(AppIcons.People, brandString(R.string.intention_friendship), chosen == 2) }
            }
        }
    }
}

@Composable
private fun MeetingFace(@DrawableRes art: Int) {
    val t = AppTheme.template
    Box(
        Modifier
            .size(174.dp)
            .outerShadow(CircleShape, t.shadows.floatShadow)
            .background(t.paints.ringFill, CircleShape)
            .padding(4.dp)
            .background(t.colors.bg, CircleShape)
            .padding(3.dp),
    ) {
        Person(art, CircleShape, Modifier.fillMaxSize())
    }
}

@Composable
private fun Answer(icon: ImageVector, text: String, chosen: Boolean) {
    val t = AppTheme.template
    val on by animateFloatAsState(if (chosen) 1f else 0f, tween(Motion.LONG_MS), label = "answer")
    Row(
        Modifier
            .floating(CircleShape)
            .clip(CircleShape)
            .drawBehind { drawRect(t.paints.moneyFill, alpha = on) }
            .padding(horizontal = 18.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(icon, contentDescription = null, tint = lerp(t.colors.primary, t.colors.onLike, on), modifier = Modifier.size(21.dp))
        Text(text, style = t.type.label, color = lerp(t.colors.text, t.colors.onLike, on), maxLines = 1)
    }
}

// MARK: - 3. A safe conversation

@Composable
private fun Stage.SafeScene() {
    val t = AppTheme.template
    Backdrop()
    Piece(38.dp, 26.dp, order = 0, depth = 0.6f, float = 3.dp) {
        Column(Modifier.size(284.dp, 306.dp).floating(RoundedCornerShape(30.dp), t.colors.surface1).padding(18.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Person(R.drawable.welcome_face_nora, CircleShape, Modifier.size(50.dp))
                Spacer(Modifier.width(12.dp))
                Column {
                    Text(brandString(R.string.intro_sample_match), style = t.type.bodyStrong, color = t.colors.text, maxLines = 1)
                    Text(brandString(R.string.chat_online), style = t.type.caption, color = t.colors.onlineText, maxLines = 1)
                }
            }
            Spacer(Modifier.height(12.dp))
            Box(Modifier.fillMaxWidth().height(1.dp).background(t.colors.line))
        }
    }
    val round = 20.dp
    val tail = 6.dp
    val theirs = RoundedCornerShape(topStart = round, topEnd = round, bottomEnd = round, bottomStart = tail)
    val mine = RoundedCornerShape(topStart = round, topEnd = round, bottomEnd = tail, bottomStart = round)
    Box(Modifier.absoluteOffset(56.dp, 124.dp).size(248.dp, 180.dp)) {
        Box(Modifier.align(Alignment.TopStart)) {
            Piece(0.dp, 0.dp, order = 3, depth = 1f, float = 3.dp) { Bubble(brandString(R.string.intro_sample_their_line), theirs, null) }
        }
        Box(Modifier.align(Alignment.TopEnd).padding(top = 56.dp)) {
            Piece(0.dp, 0.dp, order = 5, depth = 1.4f, float = 3.dp) { Bubble(brandString(R.string.intro_sample_my_line), mine, t.paints.bubbleOut) }
        }
        Box(Modifier.align(Alignment.TopStart).padding(top = 112.dp)) {
            Piece(0.dp, 0.dp, order = 7, depth = 1f, float = 3.dp) { Typing(theirs) }
        }
    }
    // The number, kept: dots, never digits, and a lock.
    Piece(72.dp, 306.dp, order = 8, depth = 2f, float = 5.dp, phase = 0.4f) {
        Row(
            Modifier.width(216.dp).floating(CircleShape).padding(horizontal = 18.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Icon(AppIcons.Phone, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(21.dp))
            for (group in listOf(4, 3, 4)) {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { repeat(group) { Box(Modifier.size(6.dp).background(t.colors.text2, CircleShape)) } }
            }
            Icon(AppIcons.Lock, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(21.dp))
        }
    }
    // On the side the picture and the name are not.
    Piece(if (sign < 0) 14.dp else 278.dp, 6.dp, order = 9, depth = 2.4f, tilt = 8f, float = 6.dp, phase = 0.7f) { YesButton(AppIcons.Shield, 68.dp) }
    Piece(if (sign < 0) 12.dp else 302.dp, 246.dp, order = 9, depth = 2.2f, tilt = -10f, float = 5.dp, phase = 0.2f) { Badge(AppIcons.Heart, 46.dp, t.colors.like) }
}

@Composable
private fun Bubble(text: String, shape: Shape, fill: Brush?) {
    val t = AppTheme.template
    Text(
        text,
        style = t.type.body,
        color = if (fill == null) t.colors.onBubbleIn else t.colors.onBubbleOut,
        maxLines = 1,
        modifier = (if (fill == null) Modifier.background(t.colors.bubbleIn, shape) else Modifier.background(fill, shape)).padding(horizontal = 16.dp, vertical = 9.dp),
    )
}

/** Three dots taking turns, as when someone is writing. */
@Composable
private fun Stage.Typing(shape: Shape) {
    val c = AppTheme.template.colors
    Canvas(Modifier.background(c.bubbleIn, shape).padding(horizontal = 18.dp, vertical = 16.dp).size(34.dp, 8.dp)) {
        repeat(3) { i ->
            val wave = if (still) 0.5f else (sin((clock.value * 9 - i * 0.18f) * 2 * PI).toFloat() + 1) / 2
            drawCircle(c.text2.copy(alpha = 0.35f + 0.6f * wave), 4.dp.toPx(), Offset(4.dp.toPx() + i * 13.dp.toPx(), size.height / 2 - wave * 3.dp.toPx()))
        }
    }
}

// MARK: - Measures

private const val ENTER_MS = 1_500
private const val STAGGER_MS = 90f
private const val PIECE_MS = 560f

/** One turn of the slow clock. */
private const val CLOCK_MS = 9_000

/** How far a piece of depth 1 drifts, on top of its page, over one page. */
private val PARALLAX = 44.dp

internal object IntroLayout {
    val boardWidth = 360.dp
    val boardHeight = 380.dp
    const val MAX_SCALE = 1.2f

    /** Below this the scene is too small to read: it is left out and the words stay. */
    const val MIN_SCALE = 0.3f
    val textSlide = 72.dp
    val dot = 8.dp
    val dotBar = 26.dp
    val dotGap = 7.dp
    val dotsWidth = dotBar + dot * 2 + dotGap * 2
    val markTop = 10.dp
    val mark = 34.dp
    val sceneGap = 8.dp
    val textToDots = 18.dp
    val dotsToFoot = 24.dp
    val textMaxWidth = 420.dp
}
