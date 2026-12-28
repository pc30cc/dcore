package app.core.ui.components

import androidx.annotation.DrawableRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion

/** The photograph behind one page, asked for by what is on it ([PagePhoto]) and drawn by the page ([PagePhotoBox]). */
private class PagePhotoState {
    @get:DrawableRes var photo: Int? by mutableStateOf(null)
}

private val LocalPagePhoto = compositionLocalOf<PagePhotoState?> { null }

/**
 * A page of the page's colour which can carry a photograph behind all of
 * it, its title included: faint as on sign-up's steps, and melting into the
 * page towards the bottom, where the words and the tab bar are. Pages in it
 * share the one place, so they draw no background of their own over it.
 */
@Composable
fun PagePhotoBox(modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    val state = remember { PagePhotoState() }
    Box(modifier.background(AppTheme.template.colors.bg)) {
        state.photo?.let { PagePhotoLayer(it) }
        CompositionLocalProvider(LocalPagePhoto provides state) { content() }
    }
}

/** While composed, [photo] lies behind the page it is on (nothing where the page has no place for one). */
@Composable
fun PagePhoto(@DrawableRes photo: Int) {
    val state = LocalPagePhoto.current ?: return
    DisposableEffect(state, photo) {
        state.photo = photo
        onDispose { if (state.photo == photo) state.photo = null }
    }
}

/** Whether a photograph lies behind this page now. */
@Composable
internal fun pageCarriesPhoto(): Boolean = LocalPagePhoto.current?.photo != null

/** Room over a page's words that leaves the photograph's face free: centred words come to lie under it. */
@Composable
fun PagePhotoLead() = Spacer(Modifier.height(LocalConfiguration.current.screenHeightDp.dp * LEAD_SHARE))

@Composable
private fun PagePhotoLayer(@DrawableRes photo: Int) {
    val t = AppTheme.template
    val bg = t.colors.bg
    val still = LocalReducedMotion.current
    val shown = remember(photo) { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(shown) { shown.animateTo(1f, tween(APPEAR_MS)) }
    Box(Modifier.fillMaxSize().clearAndSetSemantics {}.graphicsLayer { alpha = shown.value }) {
        Image(
            painterResource(photo),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            alignment = Alignment.TopCenter,
            alpha = if (t.dark) 0.62f else 0.72f,
            modifier = Modifier.fillMaxSize(),
        )
        Box(
            Modifier.fillMaxSize().background(
                Brush.verticalGradient(0f to bg.copy(alpha = 0.72f), 0.16f to bg.copy(alpha = 0.34f), 0.46f to bg.copy(alpha = 0.34f), 0.62f to bg.copy(alpha = 0.76f), 0.78f to bg.copy(alpha = 0.90f), 0.94f to bg),
            ),
        )
    }
}

private const val APPEAR_MS = 420
private const val LEAD_SHARE = 0.36f
