package app.core.feature.call

import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import app.core.media.ImageLoading
import app.core.media.LocalRemoteImages
import app.core.media.blurHashBitmap
import app.core.ui.components.AuroraLights
import app.core.ui.components.AvatarFocus
import app.core.ui.components.auroraColors
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import coil3.compose.AsyncImage

/**
 * What a call lies on: the other person's photo, so large and soft that only
 * its light and its colours are left, melting towards the foot into the
 * brand's own evening light as the photos of a match do (that light is all
 * there is of somebody without a photo). The photo keeps as much of its
 * light as white words over it allow ([groundLight]).
 *
 * It stands still and is one ready picture to the phone: whatever moves on a
 * call moves above it, in a layer of its own, and never draws it again.
 *
 * The [blurhash] is there at once. [photoUrl] is given once the face on the
 * page has fetched it ([RingedFace]), so a slow network brings one copy, not
 * two; where the phone may not blur ([LocalBlur]) the blurhash stays, and
 * more of the brand's light comes through it.
 */
@Composable
internal fun CallGround(photoUrl: String?, blurhash: String?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val deep = remember(t) { callTone(t) }
    Box(modifier.fillMaxSize().graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.eveningLight(t).clipToBounds().clearAndSetSemantics {}) {
        if (LocalBlur.current && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            GroundPhoto(photoUrl, blurhash, Modifier.fillMaxSize().melting(GroundLayout.SOFT).soft())
        } else {
            GroundPhoto(null, blurhash, Modifier.fillMaxSize().melting(GroundLayout.CLEAR))
        }
        Box(
            Modifier.fillMaxSize().drawWithCache {
                val veil = Brush.verticalGradient(*GroundLayout.VEIL.map { (at, dark) -> at to deep.copy(alpha = dark) }.toTypedArray())
                onDrawBehind { drawRect(veil) }
            },
        )
    }
}

/** The dark a call's words and glass lie on: the brand's own evening, nearly black. */
internal fun callTone(t: AppTemplate): Color = lerp(auroraColors(t).ground, Color.Black, GroundLayout.DEEP)

/** The brand's light as it stands at one moment of its drift, never drifting: a call has better things to draw. */
@Composable
private fun Modifier.eveningLight(t: AppTemplate): Modifier {
    val colors = remember(t) { auroraColors(t) }
    return drawWithCache {
        val lights = AuroraLights(colors, size)
        onDrawBehind { lights.draw(this, GroundLayout.MOMENT) }
    }
}

/** [share] of what is drawn here, whole at the top and less of it towards the foot. */
private fun Modifier.melting(share: Float): Modifier = graphicsLayer {
    compositingStrategy = CompositingStrategy.Offscreen
    alpha = share
}.drawWithCache {
    val down = Brush.verticalGradient(0f to Color.Black, GroundLayout.MELTS to Color.Black, 1f to Color.Black.copy(alpha = GroundLayout.LEFT))
    onDrawWithContent {
        drawContent()
        drawRect(down, blendMode = BlendMode.DstIn)
    }
}

/** The photo over its blurhash, in its own colours made light ([vivid]). */
@Composable
private fun GroundPhoto(photoUrl: String?, blurhash: String?, modifier: Modifier) {
    val remote = LocalRemoteImages.current && !LocalInspectionMode.current
    val context = LocalContext.current
    val hash = remember(blurhash) { blurhash?.let(::blurHashBitmap) }
    val colors = remember(hash) { vivid(groundLight(hash)) }
    Box(modifier) {
        if (hash != null) {
            Image(hash, contentDescription = null, contentScale = ContentScale.Crop, alignment = AvatarFocus, colorFilter = colors, modifier = Modifier.fillMaxSize())
        }
        if (photoUrl != null && remote) {
            val request = remember(photoUrl) { ImageLoading.request(context, photoUrl, crossfade = true) }
            AsyncImage(
                model = request,
                contentDescription = null,
                imageLoader = ImageLoading.loader(context),
                contentScale = ContentScale.Crop,
                alignment = AvatarFocus,
                colorFilter = colors,
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
}

/**
 * How much of a photo's light its ground keeps, from its blurhash ([soft]):
 * all of it where the photo is dark enough for white words as it is, and
 * less the brighter its brightest place, so that place comes to
 * [GroundLayout.LIGHTEST]. Nothing known of the photo: as for a white one.
 */
internal fun groundLight(soft: ImageBitmap?): Float {
    val pixels = soft?.toPixelMap() ?: return GroundLayout.LIGHTEST
    var brightest = GroundLayout.LIGHTEST
    for (y in 0 until pixels.height) for (x in 0 until pixels.width) brightest = maxOf(brightest, luma(pixels[x, y]))
    return GroundLayout.LIGHTEST / brightest
}

/** How bright [color] looks, 0 to 1, as the colour matrix below weighs it. */
internal fun luma(color: Color): Float = 0.213f * color.red + 0.715f * color.green + 0.072f * color.blue

/** More vivid, and as bright as [light] says: skin, walls and streets become light in the photo's own colours. */
private fun vivid(light: Float): ColorFilter = ColorFilter.colorMatrix(
    ColorMatrix().apply {
        setToScale(light, light, light, 1f)
        timesAssign(ColorMatrix().apply { setToSaturation(GroundLayout.VIVID) })
    },
)

/**
 * Blurred at a quarter of its size and drawn four times as large: it costs a
 * sixteenth, and nothing this soft shows the difference. The phone keeps the
 * result while nothing under it changes.
 */
@RequiresApi(Build.VERSION_CODES.S)
private fun Modifier.soft(): Modifier = layout { measurable, constraints ->
    val width = constraints.maxWidth
    val height = constraints.maxHeight
    val small = measurable.measure(Constraints.fixed(quarter(width), quarter(height)))
    val radius = GroundLayout.blur.toPx() / SMALLER
    layout(width, height) {
        small.placeWithLayer(0, 0) {
            transformOrigin = TransformOrigin(0f, 0f)
            scaleX = SMALLER.toFloat()
            scaleY = SMALLER.toFloat()
            renderEffect = android.graphics.RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP).asComposeRenderEffect()
        }
    }
}

private fun quarter(side: Int): Int = (side + SMALLER - 1) / SMALLER

private const val SMALLER = 4

/**
 * Over a picture that fills the screen: a little dark at the top under the
 * phone's own clock, and at the foot under the buttons. The words themselves
 * stand on smoke, so the picture keeps its light.
 */
@Composable
internal fun VideoScrims(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxSize()) {
        Box(Modifier.fillMaxWidth().height(GroundLayout.scrimTop).background(scrimTop))
        Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(GroundLayout.scrimFoot).background(scrimFoot))
    }
}

private val scrimTop = Brush.verticalGradient(*eased(GroundLayout.SCRIM_TOP).toTypedArray())
private val scrimFoot = Brush.verticalGradient(*eased(GroundLayout.SCRIM_FOOT).map { (at, dark) -> 1f - at to dark }.reversed().toTypedArray())

/** From [darkest] to nothing, slow at both ends, so no line shows where it begins. */
private fun eased(darkest: Float): List<Pair<Float, Color>> = listOf(0f to 1f, 0.25f to 0.84f, 0.5f to 0.5f, 0.75f to 0.16f, 1f to 0f).map { (at, part) -> at to Color.Black.copy(alpha = darkest * part) }

/** The ground's numbers. */
internal object GroundLayout {
    val blur = 40.dp
    const val VIVID = 1.7f

    /** How much of the ground is the photo's where it is blurred, and where it cannot be. */
    const val SOFT = 0.84f
    const val CLEAR = 0.6f

    /** From where down the photo melts, and how much of it is left at the foot. */
    const val MELTS = 0.36f
    const val LEFT = 0.16f

    /** What the brightest place of a photo is brought down to, of 1. */
    const val LIGHTEST = 0.58f

    /** How dark the ground's own dark is, from the brand's evening to black. */
    const val DEEP = 0.62f

    /** The veil from the top to the foot: least around the face, more from the name down, most under the buttons. */
    val VEIL = listOf(0f to 0.3f, 0.16f to 0.1f, 0.36f to 0.08f, 0.52f to 0.3f, 0.7f to 0.34f, 1f to 0.46f)

    /** The moment of the brand's light that stands here. */
    const val MOMENT = 0.12f

    /** Over a picture: how far down and up it is dark, and how dark at the screen's edge. */
    val scrimTop = 130.dp
    val scrimFoot = 260.dp
    const val SCRIM_TOP = 0.46f
    const val SCRIM_FOOT = 0.58f
}
