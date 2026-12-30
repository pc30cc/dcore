package app.core.feature.verify

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.feature.paywall.AuroraLine
import app.core.feature.paywall.AuroraTitle
import app.core.feature.paywall.PANEL_ALPHA
import app.core.feature.paywall.SHADE
import app.core.feature.profile.OwnPhotoImage
import app.core.feature.profile.pressable
import app.core.model.OwnPhoto
import app.core.ui.components.AvatarFocus
import app.core.ui.components.IconTile
import app.core.ui.components.VerifiedMark
import app.core.ui.components.auroraColors
import app.core.ui.components.evenLines
import app.core.ui.components.spotHeight
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import kotlin.math.ceil

/** The face check's standing pages on the design's phone (dp). */
internal object FaceLayout {
    /** What is said stands a little over the middle of the room it has. */
    const val ABOVE = 0.42f
    const val MEDAL = 0.9f
    val content: Dp = 460.dp

    /** Under the back button, which lies over the page's corner. */
    val top: Dp = 28.dp
    val underMedal: Dp = 24.dp
    val underTitle: Dp = 6.dp
    val overContent: Dp = 20.dp
    val words: Dp = 340.dp
    val contentBottom: Dp = 16.dp
    val fade: Dp = 28.dp
    val dockTop: Dp = 8.dp
    val dockBottom: Dp = 12.dp

    val ring: Dp = 4.dp
    val ringGap: Dp = 6.dp

    /** The badge on the medal's edge, as a share of the medal. */
    const val BADGE = 0.36f
    const val SIGN = 0.27f

    /** Where a circle's edge is at half past four, as a share of its radius. */
    const val DIAGONAL = 0.7071f

    val panelPad: Dp = 16.dp
    val factGap: Dp = 14.dp
    val tileGap: Dp = 14.dp
    val tile: Dp = 44.dp
    val pillIcon: Dp = 18.dp
}

/**
 * A standing page of the face check, on the aurora under white words: a
 * [picture] with the person in it, the title and a line in the middle, what
 * there is to know under them, and the one way on docked at the bottom
 * ([dock]). What does not fit scrolls behind the dock. The title is a polite
 * live region: an answer that arrives while the page is open is announced.
 */
@Composable
internal fun FaceFrame(
    title: String,
    line: String?,
    picture: @Composable (Dp) -> Unit,
    dock: @Composable ColumnScope.() -> Unit,
    modifier: Modifier = Modifier,
    titleStyle: TextStyle = AppTheme.template.type.h1,
    content: @Composable ColumnScope.() -> Unit = {},
) {
    val t = AppTheme.template
    val scroll = rememberScrollState()
    Column(modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                .palingAtBottom({ scroll.canScrollForward })
                .verticalScroll(scroll)
                .statusBarsPadding()
                .padding(start = Space.gutter, end = Space.gutter, top = FaceLayout.top, bottom = FaceLayout.contentBottom),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Spacer(Modifier.weight(FaceLayout.ABOVE))
            picture(spotHeight() * FaceLayout.MEDAL)
            AuroraTitle(
                title,
                titleStyle,
                TextAlign.Center,
                Modifier.padding(top = FaceLayout.underMedal).semantics {
                    heading()
                    liveRegion = LiveRegionMode.Polite
                },
            )
            if (line != null) AuroraLine(line, t.type.body, TextAlign.Center, Modifier.padding(top = FaceLayout.underTitle).widthIn(max = FaceLayout.words))
            Column(Modifier.widthIn(max = FaceLayout.content).fillMaxWidth().padding(top = FaceLayout.overContent), horizontalAlignment = Alignment.CenterHorizontally) { content() }
            Spacer(Modifier.weight(1f - FaceLayout.ABOVE))
        }
        Column(
            Modifier
                .widthIn(max = FaceLayout.content)
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(start = Space.gutter, end = Space.gutter, top = FaceLayout.dockTop, bottom = FaceLayout.dockBottom),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) { dock() }
    }
}

/** What goes on behind the dock ([more]) pales over its last few dp, so it reads as going on. */
private fun Modifier.palingAtBottom(more: () -> Boolean): Modifier = this
    .graphicsLayer { compositingStrategy = if (more()) CompositingStrategy.Offscreen else CompositingStrategy.Auto }
    .drawWithContent {
        drawContent()
        if (!more()) return@drawWithContent
        val band = FaceLayout.fade.toPx()
        drawRect(
            Brush.verticalGradient(0f to Color.Black, 1f to Color.Transparent, startY = size.height - band, endY = size.height),
            topLeft = Offset(0f, size.height - band),
            size = Size(size.width, band),
            blendMode = BlendMode.DstIn,
        )
    }

/** What the ring round the person says. */
internal enum class MedalRing {
    /** Open: there is something to do. */
    Open,

    /** The team is looking: a light runs round it. */
    Turning,

    /** Closed, and bright: a yes. */
    Whole,
}

/**
 * The person's own photo in a ring, which goes through the whole face check:
 * open on the first page, filling with the film's seconds in front of the
 * camera, turning while the team looks, whole with the yes ([closed], 0 to
 * 1, is how far it has got there). [sign] sits on its edge. In place of a
 * photo a [glyph], where the page is about the phone and not about them.
 * TalkBack passes it by: the words say it.
 */
@Composable
internal fun FaceMedal(
    photo: OwnPhoto?,
    size: Dp,
    ring: MedalRing,
    modifier: Modifier = Modifier,
    glyph: ImageVector? = null,
    closed: () -> Float = { if (ring == MedalRing.Whole) 1f else 0f },
    sign: @Composable (() -> Unit)? = null,
) {
    val turning = ring == MedalRing.Turning && !LocalReducedMotion.current
    val turn = if (turning) {
        rememberInfiniteTransition(label = "ring").animateFloat(0f, 360f, infiniteRepeatable(tween(TURN_MS, easing = LinearEasing), RepeatMode.Restart), label = "turn")
    } else {
        null
    }
    Box(modifier.size(size).clearAndSetSemantics {}.halo(), contentAlignment = Alignment.Center) {
        Box(
            Modifier.fillMaxSize().graphicsLayer { rotationZ = turn?.value ?: 0f }.drawBehind { medalRing(ring, closed()) },
        )
        val inside = size - (FaceLayout.ring + FaceLayout.ringGap) * 2
        Box(Modifier.size(inside).clip(CircleShape).background(SHADE.copy(alpha = PANEL_ALPHA)), contentAlignment = Alignment.Center) {
            when {
                glyph == null && photo != null -> OwnPhotoImage(photo, Modifier.fillMaxSize(), alignment = AvatarFocus)
                else -> Icon(glyph ?: AppIcons.Person, contentDescription = null, tint = Color.White, modifier = Modifier.size(inside * GLYPH))
            }
        }
        if (sign != null) {
            val out = (size - FaceLayout.ring) / 2 * FaceLayout.DIAGONAL
            Box(Modifier.offset(x = out, y = out)) { sign() }
        }
    }
}

/** The light the medal gives off. */
private fun Modifier.halo(): Modifier = drawBehind {
    val edge = size.minDimension / 2f
    val reach = edge * HALO
    drawCircle(Brush.radialGradient(edge / reach to Color.White.copy(alpha = 0.22f), 1f to Color.Transparent, center = center, radius = reach), reach)
}

private fun DrawScope.medalRing(ring: MedalRing, closed: Float) {
    val stroke = FaceLayout.ring.toPx()
    val corner = Offset(stroke / 2f, stroke / 2f)
    val box = Size(size.width - stroke, size.height - stroke)
    drawArc(Color.White.copy(alpha = TRACK), 0f, 360f, false, corner, box, style = Stroke(stroke))
    if (closed > 0f) {
        val way = if (layoutDirection == LayoutDirection.Rtl) -1f else 1f
        drawArc(Color.White, TOP, way * 360f * closed.coerceAtMost(1f), false, corner, box, style = Stroke(stroke, cap = StrokeCap.Round))
    }
    if (ring != MedalRing.Turning) return
    // A light with a tail: it fades in along the arc and ends in a round head.
    drawArc(
        Brush.sweepGradient(TAIL / 360f to Color.Transparent, HEAD / 360f to Color.White, center = center),
        TAIL,
        HEAD - TAIL,
        false,
        corner,
        box,
        style = Stroke(stroke, cap = StrokeCap.Round),
    )
}

/** The badge as large as it gets: the seal on a white edge that lifts it off a photo and off the aurora. */
@Composable
internal fun LargeBadge(size: Dp, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val seal = t.paints.verified
    val check = t.colors.onVerified
    Canvas(modifier.size(size)) {
        val unit = this.size.minDimension / VerifiedMark.BOX
        scale(unit, pivot = Offset.Zero) {
            drawPath(VerifiedMark.seal, Color.White)
            scale(SEAL_IN, pivot = Offset(VerifiedMark.BOX / 2, VerifiedMark.BOX / 2)) {
                drawPath(VerifiedMark.seal, seal)
                drawPath(VerifiedMark.check, check, style = Stroke(2.4f, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
        }
    }
}

/** The place where the badge would be: its outline, on a little dark so it shows on any photo. */
@Composable
internal fun HollowBadge(size: Dp, modifier: Modifier = Modifier) {
    Canvas(modifier.size(size)) {
        val unit = this.size.minDimension / VerifiedMark.BOX
        scale(unit, pivot = Offset.Zero) {
            drawPath(VerifiedMark.seal, SHADE.copy(alpha = 0.5f))
            drawPath(VerifiedMark.seal, Color.White, style = Stroke(HOLLOW_LINE))
            drawPath(VerifiedMark.check, Color.White, style = Stroke(HOLLOW_CHECK, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    }
}

/** What is going on, as one [icon] on a white disc. */
@Composable
internal fun MedalSign(icon: ImageVector, size: Dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).background(Color.White, CircleShape), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = auroraColors(AppTheme.template).ground, modifier = Modifier.size(size * 0.54f))
    }
}

/** Dark glass on the aurora, for what there is to know. */
@Composable
internal fun FacePanel(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(AppTheme.template.radii.xl)
    Column(
        modifier
            .fillMaxWidth()
            .background(SHADE.copy(alpha = PANEL_ALPHA), shape)
            .border(1.dp, Color.White.copy(alpha = 0.22f), shape)
            .padding(FaceLayout.panelPad),
        verticalArrangement = Arrangement.spacedBy(FaceLayout.factGap),
        content = content,
    )
}

/** One thing to know: its icon on a tile, what it is and a line about it. With [onClick] it leads somewhere, and [label] says where. */
@Composable
internal fun FaceFact(icon: ImageVector, tint: Tint, title: String, line: String? = null, onClick: (() -> Unit)? = null, label: String? = null) {
    val t = AppTheme.template
    val tap = if (onClick != null) Modifier.pressable(onClick, label) else Modifier.semantics(mergeDescendants = true) {}
    Row(Modifier.fillMaxWidth().then(tap).heightIn(min = FaceLayout.tile), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(FaceLayout.tileGap)) {
        IconTile(icon, tint, size = FaceLayout.tile)
        Column(Modifier.weight(1f)) {
            Text(title, style = t.type.bodyStrong.evenLines(), color = Color.White)
            if (line != null) Text(line, style = t.type.bodySm.evenLines(), color = Color.White.copy(alpha = QUIET))
        }
        if (onClick != null) Icon(AppIcons.ChevronEnd, contentDescription = null, tint = Color.White, modifier = Modifier.size(FaceLayout.pillIcon))
    }
}

/** A word on glass with its [icon]: when it opens again, that it is filming, what went wrong. */
@Composable
internal fun FacePill(text: String, modifier: Modifier = Modifier, icon: ImageVector? = null, mark: @Composable (() -> Unit)? = null) {
    val t = AppTheme.template
    Row(
        modifier
            .heightIn(min = Space.minTouch)
            .background(SHADE.copy(alpha = PILL_ALPHA), RoundedCornerShape(t.radii.xl))
            .border(1.dp, Color.White.copy(alpha = 0.22f), RoundedCornerShape(t.radii.xl))
            .padding(horizontal = Space.lg, vertical = Space.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.sm),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(FaceLayout.pillIcon))
        mark?.invoke()
        HuggedText(text, t.type.bodySm.evenLines(), Color.White, Modifier.weight(1f, fill = false))
    }
}

/** Words as wide as their longest line, so glass closes round them: a text that breaks is as wide as the room it had. */
@Composable
private fun HuggedText(text: String, style: TextStyle, color: Color, modifier: Modifier = Modifier) {
    val measurer = rememberTextMeasurer()
    val drawn = LocalTextStyle.current.merge(style)
    Text(
        text,
        style = drawn,
        color = color,
        modifier = modifier.layout { measurable, constraints ->
            val lines = measurer.measure(text, drawn, constraints = constraints.copy(minWidth = 0, minHeight = 0))
            val widest = (0 until lines.lineCount).maxOfOrNull { lines.getLineRight(it) - lines.getLineLeft(it) } ?: 0f
            val words = measurable.measure(constraints.copy(minWidth = 0, maxWidth = ceil(widest).toInt().coerceAtMost(constraints.maxWidth)))
            layout(words.width, words.height) { words.place(0, 0) }
        },
    )
}

/** How clear a quiet line is in white on the aurora. */
internal const val QUIET = 0.86f
internal const val PILL_ALPHA = 0.42f
private const val GLYPH = 0.42f

/** The ring where it is not closed yet. */
private const val TRACK = 0.34f

/** The top of a circle, in the degrees of an arc. */
internal const val TOP = -90f
private const val HALO = 1.34f
private const val TURN_MS = 3_200
private const val TAIL = 20f
private const val HEAD = 300f

/** The violet seal inside its white edge. */
private const val SEAL_IN = 0.84f
private const val HOLLOW_LINE = 1.7f
private const val HOLLOW_CHECK = 2.1f
