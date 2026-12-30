package app.core.feature.card

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.verify.SignButton
import app.core.i18n.brandString
import app.core.model.ProfileCard
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.LiquidStyle
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.liquidGlass
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space

/**
 * The name's way from the photo into the page's bar, by how far the page is
 * scrolled: it goes up with the photo and stays when it reaches the bar.
 */
@Stable
internal class NameWay(private val travel: Float) {
    /** Where the name stands on the photo at rest, and in the bar (px from the top); known once it is laid out. */
    var rest by mutableFloatStateOf(Float.MAX_VALUE)
        internal set
    var end by mutableFloatStateOf(0f)
        internal set

    /** Its top with the page [scrolled] this far. */
    fun top(scrolled: Float): Float = maxOf(rest - scrolled, end)

    /** 0 on the photo, 1 in the bar. */
    fun arrived(scrolled: Float): Float = 1f - ((rest - scrolled - end) / travel).coerceIn(0f, 1f)

    /** The name has come up to the bar: from here on the bar is there. */
    fun atBar(scrolled: Float): Boolean = arrived(scrolled) >= AT_BAR

    private companion object {
        const val AT_BAR = 0.8f
    }
}

/**
 * The person's words on the first screen, the deck card's own: the name and
 * age large, under them «● آنلاین · معمار · تهران، ۹ کیلومتر», [bottom] above
 * the window's bottom, with [aside] (the super like) at their end. The name
 * does not leave with the photo: it goes into the bar, small and in ink
 * ([bar], 0 to 1). [shift] (px) is how far they still are from their place
 * as the page comes. A tap on the badge asks what it says ([onBadge]).
 */
@Composable
internal fun ProfileWords(
    card: ProfileCard,
    number: (Int) -> String,
    way: NameWay,
    bottom: Dp,
    statusTop: Dp,
    scrolled: () -> Float,
    bar: () -> Float,
    shift: () -> Float,
    modifier: Modifier = Modifier,
    aside: (@Composable () -> Unit)? = null,
    onBadge: (() -> Unit)? = null,
) {
    val c = AppTheme.template.colors
    val type = AppTheme.template.type
    val inBar by remember(way) { derivedStateOf { way.atBar(scrolled()) } }
    val whole = nameAndAge(card, number)
    val spoken = cardDescription(card, number, job = true)
    val about = brandString(R.string.verify_about_open)
    val asks = onBadge?.let { listOf(CustomAccessibilityAction(about) { it(); true }) }.orEmpty()
    // On the photo the name says the whole first screen; in the bar only whose page this is.
    val said = if (inBar) {
        Modifier.clearAndSetSemantics {
            text = AnnotatedString(whole)
            heading()
            customActions = asks
        }
    } else {
        Modifier.clearAndSetSemantics {
            contentDescription = spoken
            heading()
            customActions = asks
        }
    }
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    Layout(
        content = {
            Row(said, verticalAlignment = Alignment.CenterVertically) {
                NameAgeLine(
                    card.name,
                    card.age,
                    number,
                    style = type.namePhoto,
                    color = { lerp(c.onPhoto, c.text, bar()) },
                    modifier = Modifier.weight(1f, fill = false),
                    ageStyle = type.namePhotoAge,
                )
                if (card.verified) {
                    val beside = Modifier.padding(start = BarLayout.badgeGap)
                    if (onBadge != null) SignButton(BarLayout.badge, about, onBadge, beside) { VerifiedBadge(BarLayout.badge) } else VerifiedBadge(BarLayout.badge, beside)
                }
            }
            QuietLine(card, number, Modifier.clearAndSetSemantics { })
            Box { aside?.invoke() }
        },
        modifier = modifier.fillMaxSize(),
    ) { (name, quiet, star), constraints ->
        val gutter = Space.gutter.roundToPx()
        val button = star.measure(Constraints())
        val room = constraints.maxWidth - 2 * gutter - if (button.width > 0) button.width + BarLayout.asideGap.roundToPx() else 0
        val words = Constraints(maxWidth = room.coerceAtLeast(0))
        val line = quiet.measure(words)
        val title = name.measure(words)
        val lineTop = constraints.maxHeight - bottom.roundToPx() - line.height
        way.rest = (lineTop - BarLayout.lineGap.roundToPx() - title.height).toFloat()
        way.end = (statusTop + BarLayout.chromeTop + BarLayout.chrome / 2).toPx() - title.height / 2f
        val inside = (BarLayout.chromeSide + BarLayout.chrome + BarLayout.nameGap).toPx() - gutter
        layout(constraints.maxWidth, constraints.maxHeight) {
            title.placeRelativeWithLayer(gutter, 0) {
                val gone = scrolled()
                val arrived = way.arrived(gone)
                val size = lerp(1f, BarLayout.NAME_IN_BAR, arrived)
                scaleX = size
                scaleY = size
                transformOrigin = TransformOrigin(if (rtl) 1f else 0f, 0.5f)
                translationX = inside * arrived * if (rtl) -1f else 1f
                translationY = way.top(gone) + shift() * (1f - arrived)
            }
            // The rest stays with the photo, and is gone before the bar would cover it.
            line.placeRelativeWithLayer(gutter, lineTop) {
                translationY = shift() - scrolled()
                alpha = (1f - 2f * way.arrived(scrolled())).coerceIn(0f, 1f)
            }
            button.placeRelativeWithLayer(constraints.maxWidth - gutter - button.width, lineTop + line.height - button.height) {
                translationY = shift() - scrolled()
                alpha = (1f - 2f * way.arrived(scrolled())).coerceIn(0f, 1f)
            }
        }
    }
}

/** «● آنلاین · معمار · تهران، ۹ کیلومتر», whatever of it is known. */
@Composable
private fun QuietLine(card: ProfileCard, number: (Int) -> String, modifier: Modifier) {
    val t = AppTheme.template
    val online = if (card.activeRecently) brandString(R.string.ui_online) else null
    val words = listOfNotNull(online, jobLine(card), locationLine(card, number)).joinToString(MIDDOT)
    Row(modifier) {
        if (words.isEmpty()) return@Row
        if (online != null) {
            // On the first line's middle, also when a long place needs a second one.
            val line = with(LocalDensity.current) { t.type.bodyStrong.lineHeight.toDp() }
            Box(Modifier.padding(top = (line - BarLayout.dot) / 2, end = BarLayout.dotGap).size(BarLayout.dot).background(ONLINE_ON_PHOTO, CircleShape))
        }
        Text(words, style = t.type.bodyStrong, color = t.colors.onPhoto2, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

private const val MIDDOT = " · "

/** The green that reads on any photo, whatever the template. */
private val ONLINE_ON_PHOTO = Color(0xFF2FD07A)

/**
 * The close and «بیشتر», which never leave the top of the page: each on its
 * own glass over the photo ([photoGlass]), then both on the page's glass bar
 * ([pageGlass]), which comes ([bar], 0 to 1) as the name goes into it. The
 * page dims away above and under the bar, so the clock stays readable.
 */
@Composable
internal fun ProfileBar(
    statusTop: Dp,
    bar: () -> Float,
    photoGlass: GlassBackdrop?,
    pageGlass: GlassBackdrop?,
    onClose: () -> Unit,
    onMore: (() -> Unit)?,
    modifier: Modifier = Modifier,
    /** Between the two while the photo is behind them. */
    title: String? = null,
) {
    val t = AppTheme.template
    val up by remember(bar) { derivedStateOf { bar() > 0f } }
    Box(modifier.fillMaxWidth()) {
        if (up) {
            val bg = t.colors.bg
            val quiet = remember(bg) { Brush.verticalGradient(0f to bg, 0.45f to bg, 0.78f to bg.copy(alpha = 0.8f), 1f to bg.copy(alpha = 0f)) }
            Box(Modifier.fillMaxWidth().height(statusTop + BarLayout.chromeTop + BarLayout.chrome + BarLayout.quiet).graphicsLayer { alpha = bar() }.drawBehind { drawRect(quiet) })
            Box(
                Modifier
                    .padding(top = statusTop + BarLayout.chromeTop - BarLayout.rim, start = BarLayout.chromeSide - BarLayout.rim, end = BarLayout.chromeSide - BarLayout.rim)
                    .fillMaxWidth()
                    .height(BarLayout.chrome + BarLayout.rim * 2)
                    .graphicsLayer { alpha = bar() }
                    .liquidGlass(RoundedCornerShape(BarLayout.chrome / 2 + BarLayout.rim), remember(t) { pageGlass(t) }, pageGlass),
            )
        }
        Row(
            Modifier.fillMaxWidth().padding(top = statusTop + BarLayout.chromeTop, start = BarLayout.chromeSide, end = BarLayout.chromeSide),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ChromeButton(AppIcons.ChevronDown, brandString(R.string.profile_view_close), onClose, photoGlass, bar)
            if (title != null) {
                GlassBox(CircleShape, GlassStyle.photoChrome(), Modifier.weight(1f, fill = false).graphicsLayer { alpha = 1f - bar() }, photoGlass) {
                    Text(title, style = t.type.section, color = t.colors.onGlass, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp))
                }
            }
            if (onMore != null) ChromeButton(AppIcons.More, brandString(R.string.profile_view_more), onMore, photoGlass, bar) else if (title != null) Spacer(Modifier.size(BarLayout.chrome))
        }
    }
}

/** A round button on glass of its own over the photo; on the bar only its icon is left, in ink. */
@Composable
private fun ChromeButton(icon: ImageVector, label: String, onClick: () -> Unit, glass: GlassBackdrop?, bar: () -> Float) {
    val c = AppTheme.template.colors
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed, 0.92f)
    val painter = rememberVectorPainter(icon)
    Box(
        Modifier
            .size(BarLayout.chrome)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        GlassBox(CircleShape, GlassStyle.photoChrome(), Modifier.size(BarLayout.chrome).graphicsLayer { alpha = 1f - bar() }, glass) { }
        Canvas(Modifier.size(24.dp)) {
            with(painter) { draw(size, colorFilter = ColorFilter.tint(lerp(c.onGlass, c.text, bar()))) }
        }
    }
}

/** The bar's glass, as the tab bar's over a page: the page's own colour, clear enough for what passes under it to glow through. */
private fun pageGlass(t: AppTemplate): LiquidStyle = LiquidStyle(
    fill = t.colors.tabbarFill.copy(alpha = 0.8f),
    solid = t.colors.tabbarFill,
    blur = t.sizes.tabbarBlur,
    bend = 16.dp,
    strength = 24.dp,
    rim = if (t.dark) Color.White.copy(alpha = 0.18f) else Color.White,
    saturation = 1.15f,
    shadow = t.shadows.tabbarShadow,
    ground = t.colors.bg,
)

internal object BarLayout {
    /** The close and «بیشتر» under the status bar, clear of the story bars. */
    val chromeTop = 20.dp
    val chromeSide = 12.dp
    val chrome = 48.dp

    /** The bar's glass around the two. */
    val rim = 4.dp

    /** How far under the bar the page is still quieted. */
    val quiet = 20.dp

    /** The name beside the close, against its size on the photo. */
    val nameGap = 8.dp
    const val NAME_IN_BAR = 0.6f

    /** The last part of the name's way, on which it shrinks. */
    val travel = 120.dp
    val badge = 28.dp
    val badgeGap = 10.dp
    val lineGap = 2.dp
    val dot = 10.dp
    val dotGap = 6.dp
    val asideGap = 12.dp
}
