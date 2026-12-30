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
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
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
    // The radio sits in the lower corner: a rounder one there would cut a piece of its ring.
    val shape = RoundedCornerShape(t.radii.md, t.radii.md, RADIO / 2, RADIO / 2)
    Column(
        modifier
            .clip(shape)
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
 * Home in small, on a 100-unit width: the greeting, the own card with a
 * person on it and their words, the likes and the visits, and the floating
 * bar with its first tab chosen. Physical, as Persian reads it, the same in
 * every language.
 */
private fun DrawScope.miniature(t: AppTemplate) {
    val u = size.width / 100f
    val h = size.height / u
    val c = t.colors

    /** A line of words or a plate, [left] to [right] and [top] to [bottom] in units. */
    fun plate(left: Float, right: Float, top: Float, bottom: Float, color: Color, radius: Float = (bottom - top) / 2f) =
        drawRoundRect(color, Offset(left * u, top * u), Size((right - left) * u, (bottom - top) * u), CornerRadius(radius * u))
    drawRect(c.bg)
    plate(64f, 92f, 8.5f, 14f, c.text)
    drawCircle(c.surface2, radius = 4.6f * u, center = Offset(12.6f * u, 11.2f * u))

    // The own card: a person in soft colours, the shade under their words, the words.
    val tilesTop = h - 50f
    val cardBottom = tilesTop - 4f
    val person = t.tints.violet
    val card = Path().apply { addRoundRect(RoundRect(8f * u, CARD_TOP * u, 92f * u, cardBottom * u, CornerRadius(8f * u))) }
    clipPath(card) {
        val head = CARD_TOP + (cardBottom - CARD_TOP) * 0.38f
        drawRect(person.fill)
        drawCircle(person.ink.copy(alpha = PERSON), radius = 10.5f * u, center = Offset(50f * u, head * u))
        drawOval(person.ink.copy(alpha = PERSON), topLeft = Offset(26f * u, (head + 14f) * u), size = Size(48f * u, 56f * u))
        drawRect(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.6f)), startY = (cardBottom - 30f) * u, endY = cardBottom * u))
    }
    plate(56f, 85f, cardBottom - 16.5f, cardBottom - 11.5f, Color.White)
    plate(66f, 85f, cardBottom - 8.5f, cardBottom - 5.2f, Color.White.copy(alpha = 0.7f))
    drawCircle(Color.White, radius = 4.6f * u, center = Offset(18f * u, (cardBottom - 10.5f) * u), style = Stroke(1.6f * u))

    // Likes and visits, each on its own tint.
    for ((left, tint) in listOf(8f to t.tints.violet, 52f to t.tints.rose)) {
        val right = left + 40f
        plate(left, right, tilesTop, tilesTop + 25f, tint.fill, radius = 6f)
        plate(right - 15f, right - 5f, tilesTop + 7f, tilesTop + 12.5f, tint.ink)
        plate(right - 24f, right - 5f, tilesTop + 16.5f, tilesTop + 19.7f, c.text3.copy(alpha = 0.7f))
    }

    // The floating bar: five tabs, the first chosen.
    val bar = h - 19f
    plate(8f, 92f, bar, bar + 13f, c.surface2)
    plate(75f, 91f, bar + 1f, bar + 12f, c.surface3)
    for (tab in 1 until SWATCH_TABS) drawCircle(c.text3, radius = 2.3f * u, center = Offset((83f - tab * 16.5f) * u, (bar + 6.5f) * u))
    // Its gradient spans the dot, not the whole swatch.
    val x = 83f
    val y = bar + 6.5f
    inset(left = (x - SWATCH_CHOSEN) * u, top = (y - SWATCH_CHOSEN) * u, right = size.width - (x + SWATCH_CHOSEN) * u, bottom = size.height - (y + SWATCH_CHOSEN) * u) {
        drawCircle(t.paints.likeFill)
    }
}

/** Where a swatch's card begins and how strong the person on it is; its tabs, and how large the chosen one's dot is. */
private const val CARD_TOP = 19f
private const val PERSON = 0.34f
private const val SWATCH_TABS = 5
private const val SWATCH_CHOSEN = 3.6f

/** A swatch's width to its height: a page of the app, a little shorter than a phone. */
private const val SWATCH_ASPECT = 0.74f
private val SWATCH_RADIUS = 18.dp
private val PICKER_GAP = 12.dp
private val RADIO = 20.dp
private val RADIO_GAP = 8.dp

/** A stacked row's swatch. */
private val ROW_SWATCH = 48.dp
