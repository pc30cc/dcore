package app.core.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import app.core.i18n.screenLanguage
import app.core.model.City
import app.core.ui.theme.AppTheme
import java.util.Locale

/**
 * The cities a search found, one 52 dp row each (`--type-body-strong`) with
 * a 1 dp `--line` hairline between them, drawn inside the row; the country
 * after the name (`--text-3`) only when the cities span more than one. A
 * tap picks that city; [enabled] false while a pick is being kept.
 */
@Composable
fun CityList(cities: List<City>, enabled: Boolean, modifier: Modifier = Modifier, onPick: (City) -> Unit) {
    val t = AppTheme.template
    val line = t.colors.line
    // The country only tells cities apart when the results span more than one.
    val countries = cities.mapNotNull { it.country?.takeIf(String::isNotBlank) }.distinct().size > 1
    Column(modifier.fillMaxWidth()) {
        cities.forEachIndexed { index, city ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .then(if (index > 0) Modifier.drawBehind { drawRect(line, size = Size(size.width, 1.dp.toPx())) } else Modifier)
                    .heightIn(min = 52.dp)
                    .clickable(enabled = enabled, role = Role.Button) { onPick(city) },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(city.name, style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.weight(1f))
                if (countries) countryName(city.country)?.let { Text(it, style = t.type.bodySm, color = t.colors.text3, maxLines = 1) }
            }
        }
    }
}

/** A country's name in the screen's language, from its ISO 3166-1 code. */
@Composable
private fun countryName(iso: String?): String? {
    if (iso.isNullOrBlank()) return null
    val language = screenLanguage()
    return Locale.Builder().setRegion(iso).build().getDisplayCountry(Locale.forLanguageTag(language.tag)).ifBlank { null }
}
