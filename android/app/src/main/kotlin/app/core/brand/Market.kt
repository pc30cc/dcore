package app.core.brand

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import app.core.BuildConfig

/**
 * Where the app is for: the [countries] brand.json names, none for an app
 * that is for every country. An app for one country asks nobody for a
 * country: a phone number has that country's code with no list behind it,
 * and a place is one of its provinces or cities.
 */
@Immutable
data class Market(val countries: List<String> = emptyList()) {
    /** The one country the app is for; null when there are several, or no limit. */
    val only: String? = countries.singleOrNull()

    /** Places are chosen from the app's own list of Iran's provinces and cities ([app.core.places.Places]). */
    val iran: Boolean get() = only == "IR"

    companion object {
        /** This build's, from brand.json. */
        val ofBuild: Market = parse(BuildConfig.COUNTRIES)

        fun parse(codes: String): Market = Market(codes.split(',').map(String::trim).filter(String::isNotEmpty))
    }
}

val LocalMarket = staticCompositionLocalOf { Market.ofBuild }
