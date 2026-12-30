@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.settings

import android.content.res.Resources
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.isolate
import app.core.i18n.brandString
import app.core.ui.LocalIoDispatcher
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.SheetBody
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlinx.coroutines.withContext

/** What others made and let the app use: its [name], who made it ([by]; null in a font's own text), the [licence] and that licence's text. */
internal class Credit(val name: String, val by: String?, val licence: String, val text: List<LicenceBlock>)

/** The open-source work in the app that is not a font: name, maker, licence and the licence's file. */
private val WORK = listOf(
    Credited("AndroidLiquidGlass (backdrop)", "Kyant", APACHE, R.raw.license_apache_2),
    Credited("Lottie for Android", "Airbnb", APACHE, R.raw.license_apache_2),
    Credited("Zoomable", "usuiat", APACHE, R.raw.license_apache_2),
    Credited("Noto animated emoji", "Google", "CC BY 4.0", R.raw.license_noto_emoji),
)

private class Credited(val name: String, val by: String, val licence: String, val raw: Int)

private const val APACHE = "Apache License 2.0"
private const val OPEN_FONT = "SIL Open Font License 1.1"

/** The credits with their licences: the brand's two fonts first (a commercial font's licence file is empty and not listed), then [WORK]. */
internal fun credits(resources: Resources): List<Credit> {
    fun text(raw: Int) = resources.openRawResource(raw).bufferedReader().use { it.readText() }
    val fonts = listOf(R.string.brand_font_fa_name to R.raw.license_brand_fa, R.string.brand_font_latin_name to R.raw.license_brand_latin)
        .map { (name, raw) -> resources.getString(name) to text(raw) }
        .filter { (_, licence) -> licence.isNotBlank() }
        .map { (name, licence) -> Credit(resources.brandString(R.string.licences_font, name), by = null, licence = if ("OPEN FONT LICENSE" in licence.uppercase()) OPEN_FONT else "", text = licenceBlocks(licence)) }
    val texts = WORK.map { it.raw }.distinct().associateWith { licenceBlocks(text(it)) }
    return fonts + WORK.map { Credit(it.name, it.by, it.licence, texts.getValue(it.raw)) }
}

/**
 * «مجوزهای متن‌باز»: a row for each bundled font and each piece of open
 * work, with who made it and its licence; a tap unfolds the licence's text.
 * The files are read off the main thread when the sheet opens. The licences
 * are English: laid out left to right in every language, their hard-wrapped
 * lines joined into paragraphs and their dashed rules drawn as hairlines.
 */
@Composable
internal fun LicencesSheet(onDismiss: () -> Unit) {
    val resources = LocalResources.current
    val io = LocalIoDispatcher.current
    val all by produceState<List<Credit>>(emptyList(), resources) { value = withContext(io) { credits(resources) } }
    val height = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = brandString(R.string.settings_licences), scrollable = false) {
            Column(Modifier.fillMaxWidth().heightIn(max = height * LicenceLayout.HEIGHT).verticalScroll(rememberScrollState())) {
                all.forEachIndexed { index, credit -> CreditRow(credit, first = index == 0) }
            }
        }
    }
}

/** One credit: the row, and under it the licence once it was tapped. */
@Composable
private fun CreditRow(credit: Credit, first: Boolean) {
    val t = AppTheme.template
    var open by rememberSaveable(credit.name) { mutableStateOf(false) }
    val reduced = LocalReducedMotion.current
    val turned = animateFloatAsState(if (open) 180f else 0f, tween(if (reduced) 0 else Motion.MEDIUM_MS, easing = Motion.Standard), label = "credit")
    if (!first) HorizontalDivider(thickness = 1.dp, color = t.colors.line)
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClickLabel = brandString(if (open) R.string.licences_hide else R.string.licences_show)) { open = !open }
            .heightIn(min = LicenceLayout.row)
            .padding(vertical = Space.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Column(Modifier.weight(1f)) {
            Text(isolate(credit.name), style = t.type.bodyStrong, color = t.colors.text)
            val line = listOfNotNull(credit.by, credit.licence.takeIf { it.isNotBlank() }).joinToString(" · ")
            if (line.isNotEmpty()) Text(isolate(line), style = t.type.bodySm, color = t.colors.text3)
        }
        Icon(AppIcons.ChevronDown, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(LicenceLayout.chevron).graphicsLayer { rotationZ = turned.value })
    }
    val ms = if (reduced) Motion.REDUCED_MS else Motion.MEDIUM_MS
    AnimatedVisibility(
        open,
        enter = if (reduced) fadeIn(tween(ms)) else fadeIn(tween(ms)) + expandVertically(tween(ms, easing = Motion.Standard)),
        exit = if (reduced) fadeOut(tween(ms)) else fadeOut(tween(ms)) + shrinkVertically(tween(ms, easing = Motion.Standard)),
    ) {
        Column(Modifier.fillMaxWidth().padding(bottom = Space.lg)) {
            credit.text.forEach { block ->
                when (block) {
                    is LicenceBlock.Paragraph -> LicenceText(block.text, Modifier.padding(top = LicenceLayout.paragraphGap))
                    LicenceBlock.Rule -> HorizontalDivider(Modifier.padding(top = LicenceLayout.paragraphGap), thickness = 1.dp, color = t.colors.line)
                }
            }
        }
    }
}

/** A piece of a licence as the sheet draws it. */
internal sealed interface LicenceBlock {
    data class Paragraph(val text: String) : LicenceBlock

    /** A line of dashes in the file: a hairline. */
    data object Rule : LicenceBlock
}

/**
 * A licence file as paragraphs: blank lines split them, the lines inside one
 * are joined with spaces (the files are wrapped for a terminal), a heading in
 * capitals keeps its own line, and a line of dashes or equals signs becomes a
 * [LicenceBlock.Rule].
 */
internal fun licenceBlocks(raw: String): List<LicenceBlock> {
    val blocks = mutableListOf<LicenceBlock>()
    val lines = mutableListOf<String>()
    fun flush() {
        if (lines.isEmpty()) return
        val text = buildString {
            lines.forEachIndexed { i, line ->
                if (i > 0) append(if (isHeading(lines[i - 1])) '\n' else ' ')
                append(line)
            }
        }
        blocks += LicenceBlock.Paragraph(text)
        lines.clear()
    }
    raw.replace("\r\n", "\n").lines().forEach { rawLine ->
        val line = rawLine.trim()
        when {
            line.isEmpty() -> flush()
            line.length >= RULE_MIN && line.all { it == '-' || it == '=' } -> {
                flush()
                if (blocks.lastOrNull() != LicenceBlock.Rule) blocks += LicenceBlock.Rule
            }
            else -> lines += line
        }
    }
    flush()
    return blocks
}

/** A short line in capitals ("PREAMBLE", "PERMISSION & CONDITIONS"): a heading over its paragraph. */
private fun isHeading(line: String): Boolean = line.any { it.isLetter() } && line.none { it.isLowerCase() } && line.length <= HEADING_MAX

/** A licence's own text: English, so in the Latin face, left to right and starting at the left whatever the screen's language. */
@Composable
internal fun LicenceText(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Text(
            text,
            style = t.type.bodySm.copy(textDirection = TextDirection.Ltr, fontFamily = t.type.fontLat),
            color = t.colors.text2,
            modifier = modifier.fillMaxWidth(),
        )
    }
}

private const val RULE_MIN = 3
private const val HEADING_MAX = 40

private object LicenceLayout {
    /** The list's share of the window's height at most; the rest shows the page behind. */
    const val HEIGHT = 0.7f
    val row = 60.dp
    val chevron = 20.dp
    val paragraphGap = 8.dp
}
