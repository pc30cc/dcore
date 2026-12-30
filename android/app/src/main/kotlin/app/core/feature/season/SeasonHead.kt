package app.core.feature.season

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInParent
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.feature.poem.nastaliq
import app.core.i18n.AppLanguage
import app.core.i18n.screenLanguage
import app.core.media.ImageLoading
import app.core.media.LibraryPicture
import app.core.media.LocalRemoteImages
import app.core.media.request
import app.core.ui.components.aurora
import app.core.ui.season.Season
import app.core.ui.season.SeasonDrift
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Space
import coil3.compose.AsyncImage

/**
 * The season's greeting at the head of Home: its two lights, what drifts in
 * its air, its picture when the panel gave one, and a line under it. Nothing
 * on a day without words, so a calm day leaves Home as it is.
 */
@Composable
fun SeasonHead(season: Season, modifier: Modifier = Modifier) {
    val greeting = season.greeting ?: return
    val t = AppTheme.template
    // Where the greeting and its line stand, for the pieces in the air to keep clear of.
    val words = remember { mutableStateListOf(Rect.Zero, Rect.Zero) }
    Box(modifier.fillMaxWidth().clip(RoundedCornerShape(t.radii.card)).aurora()) {
        LibraryPicture.of(season.picture)?.let { SeasonPicture(it, Modifier.matchParentSize()) }
        SeasonDrift(season.motif, Modifier.matchParentSize(), words)
        Column(
            Modifier.fillMaxWidth().heightIn(min = HEIGHT).padding(horizontal = Space.xl, vertical = Space.lg),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Text(greeting, style = greetingStyle(), color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() }.onPlaced { words[0] = it.boundsInParent() })
            season.line?.let {
                Text(it, style = t.type.body, color = Color.White.copy(alpha = 0.92f), textAlign = TextAlign.Center, modifier = Modifier.padding(top = Space.xs).onPlaced { words[1] = it.boundsInParent() })
            }
        }
    }
}

/** The greeting in the hand of the poems when it is Persian. */
@Composable
private fun greetingStyle(): TextStyle =
    if (screenLanguage() == AppLanguage.FA) nastaliq(GREETING, Color.White) else AppTheme.template.type.h1

/** The panel's picture under a shade of the season's own ground, so white words stay readable whatever it shows. */
@Composable
private fun SeasonPicture(picture: LibraryPicture, modifier: Modifier) {
    if (!LocalRemoteImages.current || LocalInspectionMode.current) return
    val context = LocalContext.current
    val still = LocalReducedMotion.current
    Box(modifier) {
        AsyncImage(
            model = remember(picture, still) { ImageLoading.request(context, picture, crossfade = !still) },
            imageLoader = ImageLoading.loader(context),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.matchParentSize(),
        )
        Box(Modifier.matchParentSize().background(SHADE))
    }
}

private val HEIGHT = 148.dp
private val GREETING = 30.sp
private val SHADE = Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.36f), Color.Black.copy(alpha = 0.58f)))
