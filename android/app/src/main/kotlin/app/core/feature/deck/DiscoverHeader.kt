package app.core.feature.deck

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.AppIconButton
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.IconButtonKind
import app.core.ui.components.LocalProfileButton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DeckStyle

/**
 * Discover's header, the same over the deck and over Explore so nothing
 * moves between the two: the way to one's own profile at the start, «پیشنهادی
 * | کاوش» in the middle, the filters at the end. The rewind sits small beside
 * the profile, only while there is a pass to undo ([onRewind]). [glass]: it
 * lies on a photo ([backdrop]).
 */
@Composable
fun DiscoverHeader(
    exploring: Boolean,
    onExploring: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    glass: Boolean = false,
    backdrop: GlassBackdrop? = null,
    onRewind: (() -> Unit)? = null,
    onFilters: (() -> Unit)? = null,
    onSocial: (() -> Unit)? = null,
) {
    val statusTop = maxOf(WindowInsets.statusBars.asPaddingValues().calculateTopPadding(), DeckLayout.statusBar)
    val bleed = AppTheme.template.switches.deck == DeckStyle.Bleed
    val kind = if (glass) IconButtonKind.Photo else IconButtonKind.Plain
    Row(
        modifier
            .padding(
                top = statusTop + if (bleed) DeckLayout.headerTopBleed else DeckLayout.headerTopCard,
                start = DeckLayout.headerSide,
                end = DeckLayout.headerSide,
            )
            .fillMaxWidth()
            .height(DeckLayout.header),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Two sides of one width, two buttons each, so the switch keeps the middle whatever they hold.
        Row(Modifier.width(DeckLayout.headerButtons), verticalAlignment = Alignment.CenterVertically) {
            LocalProfileButton.current?.invoke()
            if (onRewind != null) {
                AppIconButton(AppIcons.Rewind, brandString(R.string.ui_rewind), onRewind, kind = kind, size = DeckLayout.headerDisc, iconSize = 20.dp, backdrop = backdrop)
            }
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { DiscoverSwitch(exploring, onExploring, glass, backdrop) }
        Row(Modifier.width(DeckLayout.headerButtons), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
            if (onSocial != null) {
                AppIconButton(AppIcons.People, brandString(R.string.social_title), onSocial, Modifier.testTag(SOCIAL_TAG), kind = kind, size = DeckLayout.headerDisc, backdrop = backdrop)
            }
            if (onFilters != null) AppIconButton(AppIcons.Tune, brandString(R.string.deck_filters), onFilters, kind = kind, size = DeckLayout.headerDisc, backdrop = backdrop)
        }
    }
}

/** «پیشنهادی | کاوش»: the deck or Explore's lists. Its words grow with the reader's text size only as far as the header has room. */
@Composable
private fun DiscoverSwitch(exploring: Boolean, onExploring: (Boolean) -> Unit, glass: Boolean, backdrop: GlassBackdrop?) {
    val c = AppTheme.template.colors
    val density = LocalDensity.current
    val words: @Composable () -> Unit = {
        CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale.coerceAtMost(MAX_TEXT))) {
            Row(Modifier.height(DeckLayout.header).selectableGroup()) {
                SwitchWord(brandString(R.string.discover_for_you), !exploring, glass, Modifier.weight(1f, fill = false)) { onExploring(false) }
                SwitchWord(brandString(R.string.tab_explore), exploring, glass, Modifier.weight(1f, fill = false)) { onExploring(true) }
            }
        }
    }
    Box(contentAlignment = Alignment.Center) {
        val ground = Modifier.matchParentSize().padding(vertical = DeckLayout.switchInset)
        if (glass) GlassBox(CircleShape, GlassStyle.photoChip(), ground, backdrop) {} else Box(ground.background(c.surface2, CircleShape))
        words()
    }
}

/** One word of the switch: its touch is the header's full height, the chosen one's pill is not. */
@Composable
private fun SwitchWord(label: String, on: Boolean, glass: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val t = AppTheme.template
    val c = t.colors
    val thumb = if (glass) c.onPhoto.copy(alpha = 0.24f) else c.segThumb
    Box(
        modifier
            .fillMaxHeight()
            .clip(CircleShape)
            .selectable(selected = on, role = Role.Tab, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (on) Box(Modifier.matchParentSize().padding(horizontal = 3.dp, vertical = DeckLayout.switchInset + 3.dp).background(thumb, CircleShape))
        Text(
            label,
            style = if (on) t.type.chipStrong else t.type.labelSm,
            color = when {
                glass -> if (on) c.onPhoto else c.onPhoto2
                on -> c.onSegThumb
                else -> c.text2
            },
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = DeckLayout.switchWord),
        )
    }
}

private const val MAX_TEXT = 1.15f
