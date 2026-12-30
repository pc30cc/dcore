package app.core.feature.requests

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.i18n.brandString
import app.core.media.blurHashBitmap
import app.core.model.ProfileCard
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.LiquidStyle
import app.core.ui.components.glassSource
import app.core.ui.components.liquid
import app.core.ui.components.liquidGlass
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Where the letter is on its way. Written by its gestures and answers, read
 * while things are placed and drawn, so no frame of it composes anything.
 */
@Stable
internal class LetterMotion(private val reduced: Boolean) {
    /** 0 under the page's foot, 1 in place (with less motion: from unseen to seen, in place). */
    val shown = Animatable(0f)

    /** How far a finger or the back gesture has pulled the sheet down, in pixels. */
    val drag = Animatable(0f)

    /** The envelope's whole way, then its notice's, then everything's end; 0 to 1 each. */
    val flight = Animatable(0f)
    val notice = Animatable(0f)
    val gone = Animatable(0f)

    /** The sheet where it rests, its top alone, and how far it is from there to out of the page. */
    var sheet by mutableStateOf(Rect.Zero)
    val restTop: Float get() = sheet.top
    var travel by mutableIntStateOf(1)

    /** The room under the sheet when the message left: the keyboard goes down then, the sheet folds where it was. */
    var held: Int? = null

    /** How much of the sheet is up, the finger counted. */
    val up: Float get() = if (reduced) shown.value else (shown.value * (1f - drag.value / travel)).coerceIn(0f, 1f)

    /** How much of the glass is left: it is gone once the envelope has formed. */
    val glass: Float get() = (1f - segment(flight.value, 0f, GLASS_GONE)) * (1f - gone.value) * if (reduced) shown.value else 1f

    /** How much of the page behind is covered by its own picture: at once, before that picture moves. */
    val cover: Float get() = (if (reduced) up else (up / COVERED).coerceAtMost(1f)) * (1f - gone.value)

    /** How far the picture has stepped back: with the sheet, and home again while the envelope flies to it (or as everything ends early). */
    val back: Float
        get() {
            val home = max(Motion.Standard.transform(segment(flight.value, HOME_FROM, HOME_TO)), gone.value)
            return (if (reduced) 1f else ((up - COVERED) / (1f - COVERED)).coerceIn(0f, 1f)) * (1f - home)
        }

    /** The photo gives a little under the letter that lands on it, and comes back: 0, 1, 0. */
    val touched: Float get() = if (reduced) 0f else sin(PI.toFloat() * notice.value.coerceIn(0f, 1f))

    /** Where the sheet is now, in pixels under its resting place. */
    val down: Float get() = if (reduced) 0f else (1f - shown.value) * travel + drag.value

    companion object {
        /** The share of the envelope's way in which the sheet's glass goes. */
        const val GLASS_GONE = 0.16f
        private const val COVERED = 0.16f
        private const val HOME_FROM = 0.16f
        private const val HOME_TO = 0.72f
    }
}

/** How far [value] is between [from] and [to], 0 to 1. */
internal fun segment(value: Float, from: Float, to: Float): Float = ((value - from) / (to - from)).coerceIn(0f, 1f)

/**
 * The page behind the letter. [backdrop]'s own picture (the photo with its
 * name) is drawn once more over it and steps back as the sheet rises:
 * smaller, a little higher, with round corners, over its own soft colours,
 * so the sheet's edge never cuts the name ([nameFoot] over the page's foot).
 * What else lies on the page (buttons, bars) is covered first. What is drawn
 * here is the source of [glass]; right under the sheet the brightest parts
 * are held down ([LetterGlassTones.held]), so the glass can stay clear and
 * white words still read over the whitest photo. Without a backdrop, a
 * plain dim.
 */
@Composable
internal fun LetterStage(card: ProfileCard, backdrop: GlassBackdrop?, glass: GlassBackdrop, motion: LetterMotion, nameFoot: Dp, onTap: () -> Unit) {
    val t = AppTheme.template
    val tap = Modifier.pointerInput(onTap) { detectTapGestures { onTap() } }
    if (backdrop == null) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = motion.cover }.background(t.colors.scrim).then(tap))
        return
    }
    val navigation = WindowInsets.navigationBars
    val clear = liquid(glass)
    val place = remember { arrayOfNulls<LayoutCoordinates>(1) }
    Box(
        Modifier
            .fillMaxSize()
            .onPlaced { place[0] = it }
            .graphicsLayer { alpha = motion.cover }
            .then(tap)
            .glassSource(glass),
    ) {
        SoftGround(card)
        Box(
            Modifier
                .fillMaxSize()
                .graphicsLayer {
                    val back = motion.back
                    val small = lerp(1f, StageLayout.SMALL, back) * (1f - StageLayout.TOUCHED * motion.touched)
                    val bar = navigation.getBottom(this)
                    val half = size.height / 2f
                    val name = half + (half - bar - nameFoot.toPx()) * small
                    val overSheet = (motion.restTop - StageLayout.overSheet.toPx() - name).coerceIn(-size.height * StageLayout.HIGHEST, 0f)
                    // A low sheet leaves the name alone: the photo's own foot still ends behind it.
                    val behindSheet = size.height - bar - SheetLayout.under.toPx() - StageLayout.tucked.toPx() - half * (1f + small)
                    scaleX = small
                    scaleY = small
                    translationY = min(overSheet, behindSheet) * back
                    if (small < 1f) {
                        shape = RoundedCornerShape(StageLayout.corner * back)
                        clip = true
                    }
                }
                .drawBehind { with(backdrop) { drawBackdrop(this@drawBehind, place[0], null) } },
        )
        Box(
            Modifier.fillMaxSize().drawWithCache {
                val fade = StageLayout.fade.toPx()
                val room = Size(size.width, size.height + fade)
                val night = LetterGlassTones.dim
                val dim = Brush.verticalGradient(0f to Color.Transparent, fade / room.height to night.copy(alpha = StageLayout.DIM), 1f to night.copy(alpha = StageLayout.DIM_FOOT), startY = 0f, endY = room.height)
                val corner = CornerRadius(StageLayout.corner.toPx())
                onDrawBehind {
                    val back = motion.back
                    if (back <= 0f) return@onDrawBehind
                    val top = motion.restTop + motion.down
                    translate(top = top - fade) { drawRect(dim, size = room, alpha = back) }
                    // Seen only through the glass that lies exactly over it, and gone with it.
                    if (clear) motion.sheet.let { sheet -> drawRoundRect(LetterGlassTones.held, Offset(sheet.left, top), Size(sheet.width, sheet.height), corner, alpha = motion.glass, blendMode = BlendMode.Darken) }
                }
            },
        )
    }
}

/** What shows around the photo once it has stepped back: its own colours, soft and dark. */
@Composable
private fun SoftGround(card: ProfileCard) {
    val soft = remember(card) { card.photos.firstOrNull()?.blurhash?.let(::blurHashBitmap) }
    if (soft != null) Image(soft, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
    Box(Modifier.fillMaxSize().background(LetterGlassTones.dim.copy(alpha = if (soft == null) 1f else StageLayout.GROUND)))
}

/**
 * The letter's sheet: a floating pane of clear dark glass over [glass], a
 * little away from the page's edges, above the keyboard while it is up. It
 * comes and goes by its place, never by being composed again.
 */
@Composable
internal fun LetterSheet(glass: GlassBackdrop?, motion: LetterMotion, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val ime = WindowInsets.ime
    val navigation = WindowInsets.navigationBars
    val status = WindowInsets.statusBars
    val shape = RoundedCornerShape(AppTheme.template.radii.sheet)
    Box(
        Modifier
            .fillMaxSize()
            .layout { measurable, constraints ->
                val side = SheetLayout.side.roundToPx()
                val under = SheetLayout.under.roundToPx() + (motion.held ?: max(ime.getBottom(this), navigation.getBottom(this)))
                val width = min(constraints.maxWidth - 2 * side, SheetLayout.widest.roundToPx())
                val tallest = constraints.maxHeight - under - status.getTop(this) - SheetLayout.over.roundToPx()
                val sheet = measurable.measure(Constraints(width, width, 0, tallest.coerceAtLeast(0)))
                val left = (constraints.maxWidth - width) / 2
                val top = constraints.maxHeight - under - sheet.height
                motion.sheet = Rect(left.toFloat(), top.toFloat(), (left + width).toFloat(), (top + sheet.height).toFloat())
                motion.travel = (sheet.height + under).coerceAtLeast(1)
                layout(constraints.maxWidth, constraints.maxHeight) { sheet.place(left, (top + motion.down).roundToInt()) }
            }
            .then(modifier)
            .liquidGlass(shape, LetterGlassTones.sheet, glass)
            .drawWithCache {
                val light = Brush.verticalGradient(0f to Color.White.copy(alpha = SheetLayout.SHEEN), 1f to Color.Transparent, endY = SheetLayout.sheen.toPx())
                onDrawBehind { drawRect(light, size = Size(size.width, SheetLayout.sheen.toPx())) }
            }
            // Taps on the sheet are its own, never the page's behind it.
            .pointerInput(Unit) { detectTapGestures { } },
    ) { content() }
}

/** The sheet's handle, light on the glass: the drag's sign, and for TalkBack the close button. */
@Composable
internal fun GlassGrabber(onClose: () -> Unit, modifier: Modifier = Modifier) {
    val label = brandString(R.string.action_close)
    val close = {
        onClose()
        true
    }
    Box(
        modifier.fillMaxWidth().padding(top = SheetLayout.grabTop, bottom = SheetLayout.grabFoot).semantics {
            contentDescription = label
            role = Role.Button
            onClick(action = close)
            dismiss(action = close)
        },
        contentAlignment = Alignment.Center,
    ) { Box(Modifier.size(SheetLayout.grab, SheetLayout.grabLine).background(Color.White.copy(alpha = 0.5f), CircleShape)) }
}

/** One opener on the glass: a clear chip, 44 dp to see in a 48 dp target; white with violet words while it is what the capsule holds. */
@Composable
internal fun GlassOpener(text: String, chosen: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.chip)
    val interaction = remember { MutableInteractionSource() }
    Box(
        Modifier
            .heightIn(min = SheetLayout.target)
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        GlassBox(shape, if (chosen) LetterGlassTones.chosenChip else LetterGlassTones.chip) {
            Box(
                Modifier.clip(shape).indication(interaction, ripple(color = Color.White)).heightIn(min = SheetLayout.chip).padding(horizontal = SheetLayout.chipPadding),
                contentAlignment = Alignment.Center,
            ) {
                Text(text, style = t.type.labelSm.copy(textDirection = TextDirection.Content), color = if (chosen) paperInk().primary else t.colors.onPhoto, maxLines = 1)
            }
        }
    }
}

/** The one white pill on the glass where there is nothing more to write: close, or open the chat. */
@Composable
internal fun PaperButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Box(
        modifier
            .fillMaxWidth()
            .heightIn(min = t.sizes.buttonH)
            .clip(CircleShape)
            .background(Color.White)
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = ripple(color = paperInk().primary), role = Role.Button, onClick = onClick)
            .padding(horizontal = SheetLayout.pad, vertical = SheetLayout.chipPadding / 2),
        contentAlignment = Alignment.Center,
    ) { Text(text, style = t.type.label, color = paperInk().text, textAlign = TextAlign.Center) }
}

private object StageLayout {
    const val SMALL = 0.94f
    const val TOUCHED = 0.014f
    val corner = 32.dp
    /** Between the name's foot and the sheet. */
    val overSheet = 14.dp
    /** How far over the sheet's foot the photo ends. */
    val tucked = 28.dp
    /** How far up the photo may go, as a share of the page: the face stays in sight. */
    const val HIGHEST = 0.19f
    const val GROUND = 0.68f
    val fade = 130.dp
    const val DIM = 0.12f
    const val DIM_FOOT = 0.28f
}

/** The letter's glass: clear, a little violet, light on its edge. */
internal object LetterGlassTones {
    /** The darkness the page takes on behind the sheet: a violet night, not black. */
    val dim = Color(0xFF120B1C)

    /** Nothing under the glass is brighter than this: with the tint over it white words keep 4.5:1 on any photo. */
    val held = Color(0xFF7A7285)

    val sheet = LiquidStyle(
        fill = Brush.verticalGradient(0f to Color(0x47736699), 0.34f to Color(0x38453868), 1f to Color(0x422B2146)),
        solid = SolidColor(Color(0xF21F1830)),
        blur = 20.dp,
        bend = 18.dp,
        strength = 34.dp,
        rim = Color.White.copy(alpha = 0.7f),
        saturation = 1.7f,
        shadow = listOf(ShadowLayer(0.dp, 18.dp, 44.dp, (-14).dp, Color(0x8C08040F))),
    )
    val chip = Color.White.copy(alpha = 0.16f).let { GlassStyle(fill = it, fallback = it, blur = 0.dp, stroke = Color.White.copy(alpha = 0.32f)) }
    val chosenChip = GlassStyle(fill = Color.White, fallback = Color.White, blur = 0.dp)
}

internal object SheetLayout {
    val side = 12.dp
    val under = 10.dp
    /** The room the sheet leaves under the status bar, however long the message. */
    val over = 12.dp
    /** On a tablet: wide enough to cover the name on the photo where the keyboard lifts the sheet over it. */
    val widest = 720.dp
    val pad = 16.dp
    /** The light that falls into the glass from above, gone before the words begin. */
    val sheen = 40.dp
    const val SHEEN = 0.16f
    val grab = 40.dp
    val grabLine = 4.dp
    val grabTop = 10.dp
    val grabFoot = 8.dp
    val target = 48.dp
    val chip = 44.dp
    val chipPadding = 16.dp
}
