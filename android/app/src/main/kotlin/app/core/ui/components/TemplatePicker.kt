package app.core.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.inset
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.template.TemplateRule
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics

/**
 * The template picker (a sheet of Settings): «پیش‌فرض» and each offered
 * template this build ships, in the server's order, each a small page of the
 * app drawn from that template's own tokens ([TemplateSwatch]; «پیش‌فرض» is
 * the two split on a diagonal) and under it the radio with the name beside
 * it. When a name and its radio do not fit their column on one line (a long
 * word, a large font scale), the options go one a row instead, the swatch at
 * the end: a name is never cut short, broken inside a word or pushed under
 * its radio.
 *
 * The checked option is the stored [choice], not the template being drawn
 * (except while the switch below follows the phone): a person on `default`
 * sees «پیش‌فرض» checked whichever template that is. A stored choice that is
 * not among the options (no longer offered, or a template a newer build
 * ships) is drawn as the default, which is what the rule then draws, so
 * «پیش‌فرض» is checked ([shownChoice]).
 *
 * Under the swatches, while both of its templates are offered
 * ([TemplateRule.followsPhone]), a switch follows the phone's dark mode
 * (the choice [TemplateRule.SYSTEM]). While it is on, the radio of the
 * template being drawn ([drawn]) is checked; picking a swatch turns it off
 * and keeps that pick, and turning it off keeps the template being drawn.
 */
@Composable
fun TemplatePicker(
    choice: String,
    offered: List<String>,
    /** The template drawn now: the one checked while the switch follows the phone. */
    drawn: String,
    onChoose: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val options = templateOptions(offered)
    val followsPhone = choice == TemplateRule.SYSTEM && TemplateRule.followsPhone(offered)
    val checked = shownChoice(if (followsPhone) drawn else choice, offered)
    val choose = { id: String ->
        haptics(Touch.Select)
        onChoose(id)
    }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        val names = options.map { brandString(templateName(it)) }
        val measurer = rememberTextMeasurer()
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val gap = PICKER_GAP
            val column = (maxWidth - gap * (options.size - 1)) / options.size
            val density = LocalDensity.current
            val columnPx = with(density) { column.toPx() }
            val radioPx = with(density) { (RADIO + RADIO_GAP).toPx() }
            // Side by side while every name fits beside its radio on one line; else one option a row (a long word, a large font scale).
            val sideBySide = names.all { radioPx + measurer.measure(it, t.type.bodyStrong, maxLines = 1, softWrap = false).size.width <= columnPx }
            if (sideBySide) {
                Row(Modifier.fillMaxWidth().selectableGroup(), horizontalArrangement = Arrangement.spacedBy(gap)) {
                    options.forEachIndexed { i, id ->
                        TemplateOption(id, names[i], selected = id == checked, onClick = { choose(id) }, modifier = Modifier.weight(1f))
                    }
                }
            } else {
                Column(Modifier.fillMaxWidth().selectableGroup()) {
                    options.forEachIndexed { i, id ->
                        TemplateOptionRow(id, names[i], selected = id == checked, onClick = { choose(id) })
                    }
                }
            }
        }
        if (TemplateRule.followsPhone(offered)) {
            // Off keeps what is drawn now, so turning it off changes nothing on screen.
            PhoneModeRow(followsPhone) { on -> choose(if (on) TemplateRule.SYSTEM else checked) }
        }
    }
}

/** «پیش‌فرض» and the [offered] templates this build ships. */
private fun templateOptions(offered: List<String>): List<String> = listOf(TemplateRule.DEFAULT) + offered.filter { it in Templates.ids }.distinct()

/** The option that stands for a stored [choice]: itself while it can be picked, else the default, which the rule then draws. */
fun shownChoice(choice: String, offered: List<String>): String = if (choice in templateOptions(offered)) choice else TemplateRule.DEFAULT

/** The switch that follows the phone's dark mode: the whole row toggles, one TalkBack stop. */
@Composable
private fun PhoneModeRow(on: Boolean, onChange: (Boolean) -> Unit) {
    val t = AppTheme.template
    val reach = LocalRowReach.current
    Row(
        Modifier
            .reaching(reach)
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .toggleable(value = on, role = Role.Switch, onValueChange = onChange)
            .padding(horizontal = reach),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(brandString(R.string.template_system), style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.weight(1f))
        AppSwitch(checked = on, onCheckedChange = null)
    }
}

/** The swatch in its frame: a 2 dp `--primary-ring` when selected, a 1 dp `--line-strong` edge otherwise. */
@Composable
private fun FramedSwatch(id: String, selected: Boolean, modifier: Modifier, radius: Dp = SWATCH_RADIUS) {
    val t = AppTheme.template
    val outer = RoundedCornerShape(radius)
    Box(
        modifier
            .then(if (selected) Modifier.border(2.dp, t.paints.primaryRing, outer) else Modifier.border(1.dp, t.colors.lineStrong, outer))
            .padding(4.dp),
    ) {
        TemplateSwatch(id, Modifier.fillMaxWidth().aspectRatio(SWATCH_ASPECT).clip(RoundedCornerShape(radius - 4.dp)))
    }
}

/** One option in a column: the swatch, and under it the radio with the name beside it (the picker checked that they fit). */
@Composable
private fun TemplateOption(id: String, name: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier) {
    val t = AppTheme.template
    Column(
        modifier
            .clip(RoundedCornerShape(t.radii.md))
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        FramedSwatch(id, selected, Modifier.fillMaxWidth())
        Row(horizontalArrangement = Arrangement.spacedBy(RADIO_GAP), verticalAlignment = Alignment.CenterVertically) {
            AppRadio(selected, size = RADIO)
            Text(name, style = t.type.bodyStrong, color = t.colors.text, maxLines = 1, softWrap = false)
        }
    }
}

/**
 * One option a row (when the names do not fit side by side): the radio at
 * the start, as every choice row has it, the name (which may wrap), and a
 * smaller swatch at the end, so the group stays short.
 */
@Composable
private fun TemplateOptionRow(id: String, name: String, selected: Boolean, onClick: () -> Unit) {
    val t = AppTheme.template
    val reach = LocalRowReach.current
    Row(
        Modifier
            .reaching(reach)
            .fillMaxWidth()
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = reach, vertical = PICKER_GAP / 2),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        AppRadio(selected, size = RADIO)
        Text(name, style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.weight(1f))
        FramedSwatch(id, selected, Modifier.width(ROW_SWATCH), radius = t.radii.sm)
    }
}

/** The name a template goes by in the picker. */
fun templateName(id: String): Int = when (id) {
    Templates.NEON -> R.string.template_neon
    Templates.WHITE -> R.string.template_white
    else -> R.string.template_default
}

/** A template drawn small from its own tokens; `default` is neon and white split on a diagonal. */
@Composable
fun TemplateSwatch(id: String, modifier: Modifier = Modifier) {
    val neon = Templates.of(Templates.NEON)
    val white = Templates.of(Templates.WHITE)
    Canvas(modifier) {
        when (id) {
            Templates.NEON -> miniature(neon)
            Templates.WHITE -> miniature(white)
            else -> {
                miniature(white)
                val split = Path().apply {
                    moveTo(0f, 0f)
                    lineTo(size.width * 0.78f, 0f)
                    lineTo(size.width * 0.22f, size.height)
                    lineTo(0f, size.height)
                    close()
                }
                clipPath(split) { miniature(neon) }
            }
        }
    }
}

/**
 * The deck in small, on a 100-unit width: a portrait on its card with two
 * lines of words, the three actions under it (pass, message, like) and the
 * tab bar with its first tab chosen. Physical, the same in every language.
 */
private fun DrawScope.miniature(t: AppTemplate) {
    val u = size.width / 100f
    val h = size.height / u
    drawRect(t.colors.bg)
    // The card, a person on it and their words.
    val cardBottom = h - 47f
    val card = Path().apply { addRoundRect(RoundRect(8f * u, 9f * u, 92f * u, cardBottom * u, CornerRadius(9f * u))) }
    clipPath(card) {
        val tint = t.tints.violet
        drawRect(tint.fill)
        drawCircle(tint.ink.copy(alpha = 0.34f), radius = 13f * u, center = Offset(50f * u, (cardBottom * 0.42f) * u))
        drawOval(tint.ink.copy(alpha = 0.34f), topLeft = Offset(22f * u, (cardBottom * 0.42f + 17f) * u), size = Size(56f * u, 60f * u))
        drawRect(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.55f)), startY = (cardBottom - 30f) * u, endY = cardBottom * u))
    }
    drawRoundRect(Color.White, topLeft = Offset(50f * u, (cardBottom - 17f) * u), size = Size(35f * u, 5f * u), cornerRadius = CornerRadius(2.5f * u))
    drawRoundRect(Color.White.copy(alpha = 0.7f), topLeft = Offset(62f * u, (cardBottom - 9f) * u), size = Size(23f * u, 3.5f * u), cornerRadius = CornerRadius(2f * u))
    // The actions, each fill in its own box, so a gradient spans the disc, not the whole swatch.
    val y = cardBottom + 12.5f
    fun disc(x: Float, r: Float, paint: Brush) = inset(left = (x - r) * u, top = (y - r) * u, right = size.width - (x + r) * u, bottom = size.height - (y + r) * u) { drawCircle(paint) }
    disc(SWATCH_LIKE_X, SWATCH_DISC, t.paints.likeFill)
    disc(50f, SWATCH_DISC + 1f, t.paints.primaryFill)
    disc(100f - SWATCH_LIKE_X, SWATCH_DISC, SolidColor(t.colors.surface3))
    // The tab bar.
    val barTop = h - 19f
    drawRoundRect(t.colors.surface2, topLeft = Offset(12f * u, barTop * u), size = Size(76f * u, 12f * u), cornerRadius = CornerRadius(6f * u))
    for (i in 0 until 4) {
        val x = 24f + i * 17.3f
        drawCircle(if (i == 3) t.colors.primary else t.colors.text3.copy(alpha = 0.55f), radius = 2.6f * u, center = Offset(x * u, (barTop + 6f) * u))
    }
}

/** Where the like disc lies in a swatch, and how large it is, on its 100-unit width. */
private const val SWATCH_LIKE_X = 27f
private const val SWATCH_DISC = 7f

/** A swatch's width to its height: a page of the app, a little shorter than a phone. */
private const val SWATCH_ASPECT = 0.74f
private val SWATCH_RADIUS = 18.dp
private val PICKER_GAP = 12.dp
private val RADIO = 20.dp
private val RADIO_GAP = 8.dp

/** A stacked row's swatch. */
private val ROW_SWATCH = 48.dp
