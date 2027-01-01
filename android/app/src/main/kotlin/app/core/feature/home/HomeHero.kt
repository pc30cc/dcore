package app.core.feature.home

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.profile.NextStep
import app.core.feature.profile.PhotoWait
import app.core.feature.profile.mainPhoto
import app.core.feature.verify.FaceIcons
import app.core.feature.verify.MissingBadge
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.PhotoImage
import app.core.model.Me
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.Photo
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.NameLine
import app.core.ui.components.PhotoOrigin
import app.core.ui.components.PhotoScrimBottom
import app.core.ui.components.glassSource
import app.core.ui.components.photoOrigin
import app.core.ui.components.pressScale
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.OnPhoto
import app.core.ui.theme.Space

/**
 * One's own photo as a poster: the name, the city and the job on it, the
 * way to the editor, and how complete the profile is as a ring. A tap on the
 * photo shows the profile as others see it, the photo flying into it
 * ([origin]); without one (every photo refused) a camera stands there and a
 * tap leads to the editor. It lingers while the page scrolls ([lingers]);
 * [past] is how far the page has run since the poster stood at its head.
 * Without the badge its empty place stands after the name, and leads to it
 * ([onBadge]; null while there is none to get).
 */
@Composable
internal fun HomeHero(
    me: Me?,
    profile: OwnProfile,
    height: Dp,
    past: () -> Float,
    origin: PhotoOrigin,
    ring: () -> Float,
    onEdit: () -> Unit,
    onPreview: () -> Unit,
    modifier: Modifier = Modifier,
    onBadge: (() -> Unit)? = null,
) {
    val t = AppTheme.template
    val c = t.colors
    val language = screenLanguage()
    val meta = listOfNotNull(profile.city?.name ?: me?.location?.city?.name, profile.job?.takeIf { it.isNotBlank() }).joinToString(brandString(R.string.profile_list_separator))
    val glass = rememberGlassBackdrop()
    val percent = profile.completeness.coerceIn(0, 100)
    val photo = profile.mainPhoto
    val tap by rememberUpdatedState(if (photo != null) onPreview else onEdit)
    Box(
        modifier
            .fillMaxWidth()
            .lingers(past)
            // A finger may tap the photo itself; TalkBack has the buttons that say so.
            .pointerInput(Unit) { detectTapGestures { tap() } }
            .heightIn(min = height),
        contentAlignment = Alignment.BottomStart,
    ) {
        Box(Modifier.matchParentSize().photoOrigin(origin, HeroLayout.radius).glassSource(glass).background(c.photoPlaceholder)) {
            if (photo != null) PosterPhoto(photo, Modifier.fillMaxSize()) else NoPhoto(Modifier.align(HeroLayout.camera))
        }
        // The shade and the words keep their place on the page while the photo behind them lingers.
        Box(
            Modifier.matchParentSize().graphicsLayer {
                translationY = -past() / 2f
                alpha = if (origin.away) 0f else 1f
            },
        ) {
            // Large text writes higher up the photo: the shade under it rises with it.
            val shade = (HeroLayout.SHADE * LocalDensity.current.fontScale).coerceIn(HeroLayout.SHADE, 1f)
            PhotoScrimBottom(Modifier.align(Alignment.BottomCenter).fillMaxHeight(shade))
        }
        Column(
            Modifier
                .fillMaxWidth()
                .graphicsLayer {
                    translationY = -past() / 2f
                    alpha = if (origin.away) 0f else 1f
                }
                .padding(start = HeroLayout.inset, end = HeroLayout.inset, bottom = HeroLayout.inset, top = HeroLayout.wordsTop),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                NameLine(profile.name, profile.age?.let { Numerals.format(it, language) }, Modifier.weight(1f, fill = false), verified = profile.verified)
                if (onBadge != null && !profile.verified) MissingBadge(onBadge)
            }
            if (meta.isNotBlank()) Text(meta, style = t.type.body, color = c.onPhoto2, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(Space.md))
            Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
                Box(Modifier.weight(1f, fill = false).padding(end = Space.md)) { WhiteCapsule(AppIcons.Pencil, brandString(R.string.me_edit), onEdit) }
                if (percent < 100) CompletionRing(percent, ring, glass)
            }
        }
    }
}

/** The photo at the poster's own size: the server's copy or, while it is being checked, the one this phone sent. */
@Composable
private fun PosterPhoto(photo: OwnPhoto, modifier: Modifier) {
    val link = photo.url?.takeIf { it.isNotBlank() } ?: LocalAppGraph.current.photoCache.let { sent -> remember(photo.id) { sent.link(photo.id) } }
    PhotoImage(Photo(photo.id, photo.w, photo.h, photo.blurhash, link.orEmpty()), contentDescription = null, modifier = modifier, alignment = HeroLayout.focus)
}

/** Where a photo belongs: a camera on a disc of the page. */
@Composable
private fun NoPhoto(modifier: Modifier) {
    val c = AppTheme.template.colors
    Box(modifier.size(HeroLayout.cameraDisc).background(c.bg, CircleShape), contentAlignment = Alignment.Center) {
        Icon(AppIcons.Camera, contentDescription = null, tint = c.text2, modifier = Modifier.size(32.dp))
    }
}

/** A white capsule on a photo, the same in every template. */
@Composable
private fun WhiteCapsule(icon: ImageVector, text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    CapsuleFace(
        icon,
        text,
        modifier
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .clip(CircleShape)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick),
    )
}

/** What a [WhiteCapsule] looks like, for a card that is one button as a whole. */
@Composable
internal fun CapsuleFace(icon: ImageVector, text: String, modifier: Modifier = Modifier) {
    Row(
        modifier.background(Color.White, CircleShape).heightIn(min = 48.dp).padding(start = 16.dp, end = 20.dp, top = Space.xs, bottom = Space.xs),
        horizontalArrangement = Arrangement.spacedBy(Space.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = OnPhoto.ink, modifier = Modifier.size(20.dp))
        Text(text, style = AppTheme.template.type.bodyStrong, color = OnPhoto.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** How complete the profile is: a ring of glass with the number in it, filled as far as [filled] of the way there. */
@Composable
private fun CompletionRing(percent: Int, filled: () -> Float, backdrop: GlassBackdrop) {
    val t = AppTheme.template
    val language = screenLanguage()
    val number = Numerals.percent(percent, language)
    val said = brandString(R.string.home_complete, number)
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    // The number grows with the reader's text as far as a ring on a photo can grow with it.
    val density = LocalDensity.current
    val grown = density.fontScale.coerceAtMost(HeroLayout.RING_GROWS)
    GlassBox(CircleShape, GlassStyle.photoChip(), Modifier.size(HeroLayout.ring * grown.coerceAtLeast(1f)).clearAndSetSemantics { contentDescription = said }, backdrop) {
        Canvas(Modifier.matchParentSize().padding(HeroLayout.ringLine)) {
            val line = Stroke(HeroLayout.ringLine.toPx(), cap = StrokeCap.Round)
            drawArc(Color.White.copy(alpha = 0.26f), 0f, 360f, useCenter = false, style = line)
            val sweep = 360f * percent / 100f * filled()
            if (sweep > 0f) drawArc(Color.White, -90f, if (rtl) -sweep else sweep, useCenter = false, style = line)
        }
        CompositionLocalProvider(LocalDensity provides Density(density.density, grown)) {
            Text(number, style = t.type.chipStrong, color = t.colors.onPhoto, maxLines = 1, softWrap = false)
        }
    }
}

/**
 * The one next step of the profile and what it brings, as a soft violet
 * strip under the photo; a tap opens the editor.
 */
@Composable
internal fun NextStepStrip(completeness: Int, step: NextStep, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val target = Numerals.percent((completeness + step.gain).coerceAtMost(100), screenLanguage())
    StepStrip(brandString(stepText(step.kind)), brandString(R.string.home_step_gain, target), onClick, modifier, lead = { StepSign(stepIcon(step.kind)) })
}

/** Under the photo of somebody nobody is shown yet: the photos are being looked at, or another one is needed. */
@Composable
internal fun PhotoWaitStrip(wait: PhotoWait, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val looking = wait == PhotoWait.Looking
    StepStrip(
        brandString(if (looking) R.string.photos_wait_title else R.string.me_step_photo),
        brandString(if (looking) R.string.photos_wait_body else R.string.photos_need_body),
        onClick,
        modifier,
        lead = { StepSign(if (looking) AppIcons.Clock else AppIcons.Camera) },
    )
}

/** The disc a [StepStrip] begins with. */
@Composable
internal fun StepSign(icon: ImageVector) {
    val tint = AppTheme.template.tints.violet
    Box(Modifier.size(HeroLayout.stepSign).background(tint.ink, CircleShape), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = tint.fill, modifier = Modifier.size(22.dp))
    }
}

/** A strip under the photo with the one thing to do next: [lead], what it is, what it brings, and [end], usually the way there. */
@Composable
internal fun StepStrip(
    title: String,
    line: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    lead: @Composable () -> Unit,
    end: @Composable () -> Unit = { Icon(AppIcons.ChevronEnd, contentDescription = null, tint = AppTheme.template.tints.violet.ink, modifier = Modifier.size(20.dp)) },
) {
    val t = AppTheme.template
    val tint = t.tints.violet
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Row(
        modifier
            .fillMaxWidth()
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .clip(RoundedCornerShape(t.radii.card))
            .background(tint.fill)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .heightIn(min = HeroLayout.strip)
            .padding(start = Space.md, end = Space.md, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        lead()
        Column(Modifier.weight(1f)) {
            // Where a line breaks it breaks in two even halves, not one long and a word.
            Text(title, style = t.type.bodyStrong.copy(lineBreak = LineBreak.Heading), color = t.colors.text)
            Text(line, style = t.type.bodySm.copy(lineBreak = LineBreak.Heading), color = t.colors.text2)
        }
        end()
    }
}

private fun stepText(kind: NextStep.Kind): Int = when (kind) {
    NextStep.Kind.About -> R.string.me_step_about
    NextStep.Kind.Fields -> R.string.me_step_fields
    NextStep.Kind.Intention -> R.string.me_step_intention
    NextStep.Kind.Photo -> R.string.me_step_photo
    NextStep.Kind.Face -> R.string.verify_title
    NextStep.Kind.Prompt -> R.string.me_step_prompt
    NextStep.Kind.Job -> R.string.me_step_job
}

private fun stepIcon(kind: NextStep.Kind) = when (kind) {
    NextStep.Kind.About -> AppIcons.Pencil
    NextStep.Kind.Fields -> AppIcons.Rows
    NextStep.Kind.Intention -> AppIcons.Compass
    NextStep.Kind.Photo -> AppIcons.Camera
    NextStep.Kind.Face -> FaceIcons.Seal
    NextStep.Kind.Prompt -> AppIcons.Quote
    NextStep.Kind.Job -> AppIcons.Profile
}

/**
 * Scrolls away at half the page's speed: the top edge lingers while the
 * lower edge keeps its place over what follows, so the photo goes behind the
 * page like a poster, not with it.
 */
private fun Modifier.lingers(past: () -> Float): Modifier = graphicsLayer {
    val late = (past() / 2f).coerceIn(0f, size.height / 2f)
    translationY = late
    clip = true
    shape = UpTo(size.height - late, HeroLayout.radius)
}

/** The top [height] px of an element, with corners of [radius]. */
private class UpTo(private val height: Float, private val radius: Dp) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val r = CornerRadius(with(density) { radius.toPx() })
        return Outline.Rounded(RoundRect(0f, 0f, size.width, height, r, r, r, r))
    }
}

internal object HeroLayout {
    val radius = 28.dp

    /** The poster's height: this share of the window's, between the two. */
    const val SHARE = 0.47f
    val most = 420.dp
    val least = 280.dp

    /** The photo's subject sits near its top. */
    val focus = BiasAlignment(0f, -0.7f)
    val camera = BiasAlignment(0f, -0.42f)
    val cameraDisc = 80.dp
    const val SHADE = 0.56f
    val inset = 18.dp

    /** Room over the name when large text fills the poster. */
    val wordsTop = 72.dp
    val ring = 52.dp
    const val RING_GROWS = 1.25f
    val ringLine = 4.dp
    val strip = 68.dp
    val stepSign = 44.dp
}
