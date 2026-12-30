package app.core.feature.poem

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.components.aurora
import app.core.ui.components.passingLight
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.season.LocalSeason
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.Space

/** Today's ghazal on Home: an invitation to make a wish, and once it is open its first couplet on the page of the book. */
@Composable
fun PoemCard(today: DailyPoem.Today, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(AppTheme.template.radii.card)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed, 0.98f)
    val card = modifier
        .fillMaxWidth()
        .graphicsLayer {
            scaleX = scale
            scaleY = scale
        }
        .clip(shape)
        .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onOpen)
        .testTag(CARD_TAG)
    if (today.opened) OpenedPoem(today.ghazal, card) else WaitingPoem(card)
}

@Composable
private fun WaitingPoem(modifier: Modifier) {
    val t = AppTheme.template
    val turning = turning(CARD_TURN_MS)
    Row(
        modifier
            .aurora()
            .passingLight(strength = 0.16f)
            .drawWithCache {
                // The sun rises out of the card's far edge; words so large that they wrap get its room to themselves.
                val radius = CARD_HEIGHT.toPx() * 0.78f
                val gold = LampInk.gold
                val sun = Shamseh(radius, gold, SUN_DEEP)
                val rtl = layoutDirection == LayoutDirection.Rtl
                val inside = if (size.height > CARD_HEIGHT.toPx() + 1f) CARD_SUN_ROOM.toPx() - radius else radius * 0.5f
                val at = Offset(if (rtl) inside else size.width - inside, size.height * 0.62f)
                val glow = Brush.radialGradient(listOf(gold.light.copy(alpha = 0.5f), gold.mid.copy(alpha = 0.14f), Color.Transparent), at, radius * 1.3f)
                onDrawBehind {
                    drawCircle(glow, radius * 1.3f, at)
                    sun.draw(this, at, 1f, turning.value * 360f)
                }
            }
            .heightIn(min = CARD_HEIGHT)
            .padding(start = Space.lgx, end = CARD_SUN_ROOM, top = Space.lg, bottom = Space.lg),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
            Text(LocalSeason.current?.poem ?: brandString(R.string.poem_title), style = t.type.captionStrong, color = LampInk.gold.light)
            Text(brandString(R.string.poem_card_title), style = t.type.h2, color = Color.White)
            Text(brandString(R.string.poem_card_body), style = t.type.bodySm, color = Color.White.copy(alpha = 0.86f))
            Row(Modifier.padding(top = Space.xs), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.xs)) {
                Text(brandString(R.string.poem_card_open), style = t.type.labelSm, color = Color.White)
                Icon(AppIcons.ChevronEnd, contentDescription = null, tint = Color.White, modifier = Modifier.size(18.dp))
            }
        }
    }
}

@Composable
private fun OpenedPoem(ghazal: Ghazal, modifier: Modifier) {
    val t = AppTheme.template
    val ink = poemInk()
    Column(modifier.poemPaper(ink).padding(horizontal = Space.lgx, vertical = Space.lg), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(brandString(R.string.poem_card_today), style = t.type.captionStrong, color = ink.goldWord)
        RightToLeft { NastaliqCouplet(ghazal.couplets.first(), ink.ink, Modifier.padding(horizontal = Space.lg), max = CARD_NASTALIQ) }
        Text(brandString(R.string.poem_number, Numerals.format(ghazal.number, screenLanguage())), style = t.type.caption, color = ink.quiet)
    }
}

/**
 * «بیت شما دوتا»: the couplet the two of a match have in common, the same on
 * both phones ([PoemBook.shared]). Null: none, or not read yet; one read a
 * moment after its place was drawn opens it without a jump.
 */
@Composable
fun SharedCoupletCard(shared: PoetCouplet?, modifier: Modifier = Modifier) {
    AnimatedVisibility(
        shared != null,
        enter = fadeIn(tween(Motion.MEDIUM_MS)) + expandVertically(tween(Motion.MEDIUM_MS, easing = Motion.EmphasizedDecelerate), clip = false),
        exit = ExitTransition.None,
    ) { shared?.let { SharedCouplet(it, modifier.widthIn(max = SHARED_WIDEST)) } }
}

@Composable
internal fun SharedCouplet(shared: PoetCouplet, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val ink = poemInk()
    Column(
        modifier.fillMaxWidth().clip(RoundedCornerShape(PoemPaper.CORNER.dp)).poemPaper(ink).padding(horizontal = Space.lgx, vertical = Space.lg),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(brandString(R.string.poem_shared_title), style = t.type.captionStrong, color = ink.goldWord, textAlign = TextAlign.Center)
        RightToLeft { NastaliqCouplet(shared.couplet, ink.ink, Modifier.padding(horizontal = Space.lg), max = CARD_NASTALIQ) }
        RightToLeft { Text(shared.poet, style = halfLine(t.type.caption, ink.quiet)) }
    }
}

internal const val CARD_TAG = "poem.card"
private const val CARD_TURN_MS = 60_000
private const val CARD_NASTALIQ = 22
private val CARD_HEIGHT = 148.dp
private val SHARED_WIDEST = 360.dp
private val CARD_SUN_ROOM = 148.dp
