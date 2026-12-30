package app.core.feature.paywall

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.feature.auth.authSideInsets
import app.core.ui.components.aurora
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space

/** The hero on the design's phone (dp). */
internal object HeroLayout {
    /** The least room of a scene over the words; with less, the two stand side by side. */
    val scene = 92.dp
    val closeRow = 48.dp
    val aboveScene = 6.dp
    val underScene = 10.dp

    /** The same where the head has the page to itself. */
    val underSceneAlone = 28.dp
    val underTitle = 2.dp

    /** From the last word to the page that lies over the hero's lower edge. */
    val underWords = 14.dp

    /** Beside the scene the words keep the larger share. */
    const val wordsShare = 0.58f
}

/** The page's rounded edge lies over the hero by this much. */
internal val HERO_OVERLAP = 28.dp

/**
 * The page's festive head on the [aurora]: the [scene], the title in white
 * and one line under it. As tall as the page gives it ([BoxWithConstraints]'
 * least height), or taller when large text needs it. With room, the scene
 * stands over the words, and with more than it can fill the two stay together
 * in the middle; on a short phone it is beside them, until it is given the
 * room. As the page scrolls ([scrolled], in pixels) the head falls behind and
 * fades.
 */
@Composable
internal fun PaywallHero(headline: Headline, top: Dp, scrolled: () -> Int, modifier: Modifier = Modifier, scene: @Composable (Modifier) -> Unit) {
    BoxWithConstraints(modifier.fillMaxWidth().aurora().wordsShade(), propagateMinConstraints = true) {
        val height = minHeight
        val words = HERO_OVERLAP + HeroLayout.underWords
        val leaves = Modifier.fillMaxWidth().graphicsLayer {
            translationY = scrolled() * 0.35f
            alpha = (1f - scrolled() / (size.height * 0.75f)).coerceIn(0f, 1f)
        }.heightIn(min = height).authSideInsets()
        val type = AppTheme.template.type
        val said = with(LocalDensity.current) { type.h1.lineHeight.toDp() + type.link.lineHeight.toDp() }
        val overWords = height - top - words - HeroLayout.aboveScene - HeroLayout.underScene - said
        // What the scene cannot fill goes under it, as far as the two still belong together.
        val spare = (overWords - SceneLayout.height * SceneLayout.grow).coerceIn(0.dp, HeroLayout.underSceneAlone - HeroLayout.underScene)
        val over = overWords >= HeroLayout.scene
        Crossfade(over, animationSpec = tween(fadeMillis()), label = "arranged") { stands ->
            val given = Modifier.yields(stands != over, height)
            if (stands) {
                Column(
                    given.then(leaves).padding(start = Space.gutter, end = Space.gutter, top = top + HeroLayout.aboveScene, bottom = words),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box(Modifier.weight(1f, fill = false).heightIn(min = HeroLayout.scene).fillMaxWidth(), contentAlignment = Alignment.Center) { scene(Modifier) }
                    Spacer(Modifier.height(HeroLayout.underScene + spare))
                    Words(headline, type.h1, TextAlign.Center)
                }
            } else {
                Row(given.then(leaves).padding(start = Space.gutter, end = Space.sm, bottom = words), verticalAlignment = Alignment.Bottom) {
                    Column(Modifier.weight(HeroLayout.wordsShare).padding(top = top + HeroLayout.closeRow)) { Words(headline, type.h2, TextAlign.Start) }
                    Spacer(Modifier.width(Space.sm))
                    Box(Modifier.weight(1f - HeroLayout.wordsShare).align(Alignment.CenterVertically).padding(top = top), contentAlignment = Alignment.Center) { scene(Modifier) }
                }
            }
        }
    }
}

/** On its way out ([leaving]) an arrangement has no say in how tall the head is: it takes the [room] there is. */
private fun Modifier.yields(leaving: Boolean, room: Dp): Modifier = if (!leaving) this else layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)
    layout(placeable.width, minOf(placeable.height, room.roundToPx())) { placeable.place(0, 0) }
}

/** The title, the page's one heading, and its line. Others take their place in a soft change. */
@Composable
private fun Words(headline: Headline, title: TextStyle, align: TextAlign) {
    val fade = fadeMillis()
    val growth = growth()
    AnimatedContent(
        targetState = headline,
        transitionSpec = { fadeIn(tween(fade, delayMillis = fade / 2)) togetherWith fadeOut(tween(fade / 2)) using SizeTransform(clip = false) { _, _ -> growth } },
        contentAlignment = if (align == TextAlign.Center) Alignment.TopCenter else Alignment.TopStart,
        label = "words",
    ) { said ->
        Column(horizontalAlignment = if (align == TextAlign.Center) Alignment.CenterHorizontally else Alignment.Start) {
            AuroraTitle(said.title, title, align, Modifier.semantics { heading() })
            if (said.line != null) AuroraLine(said.line, AppTheme.template.type.link, align, Modifier.padding(top = HeroLayout.underTitle))
        }
    }
}
