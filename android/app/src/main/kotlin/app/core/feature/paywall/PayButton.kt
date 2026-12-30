package app.core.feature.paywall

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.ButtonTone
import app.core.ui.components.PrimaryButton
import app.core.ui.components.RollingPrice
import app.core.ui.components.buttonShape
import app.core.ui.components.largestFit
import app.core.ui.components.passingLight
import app.core.ui.components.pressScale
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.insetShadow
import app.core.ui.theme.outerShadow
import app.core.ui.theme.representative

private object PayLayout {
    val height = 56.dp
    val padding = 24.dp
    val icon = 20.dp
    val iconGap = 8.dp
    val spinner = 22.dp
}

/**
 * The button that pays: the app's paid button (`--money-fill`, its glow and
 * its passing light, at least 56 dp), whose [label] says the store's price
 * and whose digits ([amount], a part of the label) roll when another period
 * or pack is chosen. A label too long for one line steps down ([labelLeast]),
 * then takes two lines standing still; the price is never cut.
 * [loading] keeps its place and shows the work; not [enabled], it is grey.
 */
@Composable
internal fun PayButton(
    label: String,
    amount: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
    icon: ImageVector = AppIcons.Crown,
) {
    val t = AppTheme.template
    val shape = buttonShape()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val active = enabled && !loading
    val scale by pressScale(pressed && active)
    val working = brandString(R.string.ui_loading)
    val content = if (enabled) t.colors.onPrimary else t.colors.text3
    val glow = t.paints.moneyFill.representative
    Box(
        modifier
            .fillMaxWidth()
            .heightIn(min = payHeight())
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .then(if (enabled) Modifier.outerShadow(shape, listOf(ShadowLayer(0.dp, 10.dp, 24.dp, (-6).dp, glow.copy(alpha = 0.42f)))) else Modifier)
            .clip(shape)
            .then(
                if (enabled) {
                    Modifier
                        .background(t.paints.moneyFill, shape)
                        .then(if (loading) Modifier else Modifier.passingLight())
                        .insetShadow(shape, t.shadows.btnHighlight)
                } else {
                    Modifier.background(t.colors.surface3, shape)
                },
            )
            .then(if (pressed && active) Modifier.drawWithContent { drawContent(); drawRect(Color.White.copy(alpha = 0.08f)) } else Modifier)
            .clickable(interactionSource = interaction, indication = null, enabled = active, role = Role.Button, onClick = onClick)
            .then(if (loading) Modifier.semantics { stateDescription = working } else Modifier)
            .padding(horizontal = PayLayout.padding),
        contentAlignment = Alignment.Center,
    ) {
        PayLabel(label, amount, icon, content, Modifier.alpha(if (loading) 0f else 1f))
        if (loading) {
            CircularProgressIndicator(color = t.colors.onPrimary, trackColor = t.colors.onPrimary.copy(alpha = 0.3f), strokeWidth = 2.5.dp, modifier = Modifier.size(PayLayout.spinner))
        }
    }
}

/** What stands in the button's place while this store sells nothing yet: as large, grey, and it says so. */
@Composable
internal fun SoonButton() {
    PrimaryButton(brandString(R.string.paywall_soon), {}, enabled = false, tone = ButtonTone.Money)
}

/** The line under [SoonButton]: buying has not begun; null once something is sold. */
@Composable
internal fun soonLine(state: StoreUiState, storeName: String): String? =
    if (state.preview) brandString(R.string.paywall_soon_line, storeName) else null

/** How tall the button is, and its shape. */
@Composable
private fun payHeight(): Dp = maxOf(PayLayout.height, AppTheme.template.sizes.buttonH)

/** The button's shape while its price is read. */
@Composable
internal fun PayButtonShape() {
    Box(Modifier.fillMaxWidth().height(payHeight()).clearAndSetSemantics { }.skeleton(buttonShape()))
}

/** The label on one line at the size that fits, or on two that stand still. One text to a screen reader. */
@Composable
private fun PayLabel(label: String, amount: String, icon: ImageVector, color: Color, modifier: Modifier) {
    val style = AppTheme.template.type.label
    val spoken = remember(label) { AnnotatedString(label) }
    BoxWithConstraints(modifier.clearAndSetSemantics { text = spoken }, contentAlignment = Alignment.Center) {
        val least = labelLeast()
        val size = largestFit(listOf(label), style, (maxWidth - PayLayout.icon - PayLayout.iconGap) / LABEL_SLACK, least)
        Row(horizontalArrangement = Arrangement.spacedBy(PayLayout.iconGap), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = null, tint = color, modifier = Modifier.size(PayLayout.icon))
            if (size == null) {
                Text(
                    label,
                    style = style.copy(fontSize = least.sp, lineHeight = style.lineHeight * LABEL_TIGHT, lineBreak = LineBreak.Heading),
                    color = color,
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            } else {
                RollingSentence(label, amount, style.copy(fontSize = size), color)
            }
        }
    }
}

/** «ادامه با ۴۵۰٬۰۰۰ تومان»، «۹ تا داری»: a short line whose words stand while its [amount] rolls to the next one. */
@Composable
internal fun RollingSentence(sentence: String, amount: String, style: TextStyle, color: Color, modifier: Modifier = Modifier) {
    val at = sentence.indexOf(amount)
    val before = (if (at < 0) sentence else sentence.substring(0, at)).filterNot { it in ISOLATES }
    val after = if (at < 0) "" else sentence.substring(at + amount.length).filterNot { it in ISOLATES }
    // A space at a text's end takes no room, so the words are set apart by its width instead.
    val space = with(LocalDensity.current) { style.fontSize.toDp() } * SPACE_OF_EM
    Row(modifier) {
        if (before.isNotBlank()) Text(before.trim(), style = style, color = color, maxLines = 1, softWrap = false, modifier = Modifier.alignByBaseline().padding(end = if (before.last().isWhitespace()) space else 0.dp))
        if (at >= 0) RollingPrice(amount, style, color, Modifier.alignByBaseline())
        if (after.isNotBlank()) Text(after.trim(), style = style, color = color, maxLines = 1, softWrap = false, modifier = Modifier.alignByBaseline().padding(start = if (after.first().isWhitespace()) space else 0.dp))
    }
}

/** The least a label steps down to: 12 sp, and with larger text about what a label is without it. */
@Composable
private fun labelLeast(): Float = LocalDensity.current.fontScale.let { if (it > 1f) minOf(LABEL_MIN_SP, LABEL_USUAL_SP / it) else LABEL_MIN_SP }

/** Marks that keep a foreign price whole inside a sentence; here the price stands apart from it. */
private const val ISOLATES = "\u2066\u2067\u2068\u2069"
private const val LABEL_MIN_SP = 12f
private const val LABEL_USUAL_SP = 15f
private const val LABEL_TIGHT = 0.8f

/** The words in pieces are a hair wider than in one. */
private const val LABEL_SLACK = 1.02f
private const val SPACE_OF_EM = 0.26f
