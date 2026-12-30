package app.core.feature.settings

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.model.WireEnum
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint

/** A page the brand may have elsewhere, in the order they stand in. The panel says which there are and where ([app.core.controls.AppControls.BrandLinks]). */
enum class BrandPage(override val wire: String, @param:StringRes internal val label: Int, private val mark: () -> ImageVector) : WireEnum {
    Instagram("instagram", R.string.settings_page_instagram, { PageIcons.Instagram }),
    Telegram("telegram", R.string.settings_page_telegram, { PageIcons.Telegram }),
    Bale("bale", R.string.settings_page_bale, { PageIcons.Bale }),
    Eitaa("eitaa", R.string.settings_page_eitaa, { PageIcons.Eitaa }),
    Rubika("rubika", R.string.settings_page_rubika, { PageIcons.Rubika }),
    X("x", R.string.settings_page_x, { PageIcons.X }),
    Aparat("aparat", R.string.settings_page_aparat, { PageIcons.Aparat }),
    Website("website", R.string.settings_page_website, { AppIcons.Globe }),
    ;

    internal val icon: ImageVector get() = mark()
}

/**
 * «ما رو دنبال کن», under the last group of Settings: a round button for
 * each of the brand's own [pages], which opens it in its app or the browser.
 * Nothing at all while the panel names none.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BrandPages(pages: Map<BrandPage, String>, onOpen: (String) -> Unit, modifier: Modifier = Modifier) {
    if (pages.isEmpty()) return
    val t = AppTheme.template
    Column(
        modifier.fillMaxWidth().padding(top = Space.md, bottom = Space.xs),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Text(brandString(R.string.settings_follow), style = t.type.bodySm, color = t.colors.text3, modifier = Modifier.semantics { heading() })
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Space.xs, Alignment.CenterHorizontally),
            verticalArrangement = Arrangement.spacedBy(Space.md),
            maxItemsInEachRow = PagesLayout.ROW,
        ) {
            for (page in BrandPage.entries) {
                val address = pages[page] ?: continue
                PageButton(page) { onOpen(address) }
            }
        }
    }
}

@Composable
private fun PageButton(page: BrandPage, onClick: () -> Unit) {
    val t = AppTheme.template
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed, to = 0.92f)
    val tint = page.tint()
    Column(
        Modifier
            .widthIn(min = PagesLayout.cell)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(PagesLayout.nameGap),
    ) {
        Box(
            Modifier
                .graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                }
                .size(PagesLayout.disc)
                .background(tint.fill, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(page.icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(PagesLayout.icon))
        }
        Text(brandString(page.label), style = t.type.caption, color = t.colors.text2, maxLines = 1)
    }
}

/** The colours of the app's own tiles, a neighbour never in the same. */
@Composable
private fun BrandPage.tint(): Tint {
    val t = AppTheme.template
    return when (this) {
        BrandPage.Instagram, BrandPage.Aparat -> t.tints.rose
        BrandPage.Telegram, BrandPage.Website -> t.tints.sky
        BrandPage.Bale -> t.tints.mint
        BrandPage.Eitaa -> t.tints.sand
        BrandPage.Rubika -> t.tints.violet
        BrandPage.X -> Tint(t.colors.surface3, t.colors.text2)
    }
}

private object PagesLayout {
    /** The most of them in a line. */
    const val ROW = 4
    val cell = 72.dp
    val disc = 48.dp
    val icon = 22.dp
    val nameGap = 6.dp
}
