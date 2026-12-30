package app.core.places

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalContext
import app.core.i18n.AppLanguage
import app.core.i18n.PersianOrder
import app.core.i18n.screenLanguage
import app.core.i18n.searchFold
import app.core.model.City
import app.core.ui.LocalIoDispatcher
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

/** What somebody may choose: a province, or one of its cities. */
@Immutable
sealed interface Place {
    /** In the language the list was read in. */
    val name: String

    /** What an answer keeps: `p:4` for a province, `c:112931` for a city. */
    val code: String

    /** The province it is, or the one it is in. */
    val within: Province
}

/** A province: the first step to any of its cities. */
@Immutable
class Province internal constructor(
    val id: Int,
    override val name: String,
    /** The id of its capital, one of its [towns]. */
    val capital: Int,
    outline: String,
    /** Its cities, the bigger first. */
    val towns: List<Town>,
    names: List<String>,
) : Place {
    override val code: String get() = CODE + id
    override val within: Province get() = this

    /** Its shape on the map of the country ([Places.map]). */
    val shape: Path by lazy(LazyThreadSafetyMode.PUBLICATION) { PathParser().parsePathString(outline).toPath() }

    /** Where [shape] lies on that map. */
    val bounds: Rect by lazy(LazyThreadSafetyMode.PUBLICATION) { shape.getBounds() }

    /** Its cities by the alphabet, where a name is looked for among many. */
    val townsByName: List<Town> by lazy(LazyThreadSafetyMode.PUBLICATION) { towns.sortedWith(compareBy(PersianOrder) { it.name }) }

    internal val called = names.map(::Called)

    companion object {
        /** What a province's code begins with. */
        const val CODE = "p:"
    }
}

/** A city, by the id the server knows it by. */
@Immutable
class Town internal constructor(
    val id: Int,
    override val name: String,
    /** About how many people live there. */
    val people: Int,
    /** Where it lies on the map the provinces are drawn on ([Places.map]). */
    val at: Offset,
    override val within: Province,
    names: List<String>,
) : Place {
    override val code: String get() = codeOf(id)

    /** As the rest of the app knows a city. */
    val city: City get() = City(id, name, COUNTRY)

    internal val called = names.map(::Called)

    companion object {
        /** What a city's code begins with. */
        const val CODE = "c:"

        fun codeOf(id: Int): String = CODE + id
    }
}

/** What a search found: [provinces] before [towns]. */
@Immutable
data class PlacesFound(val provinces: List<Province> = emptyList(), val towns: List<Town> = emptyList()) {
    val none: Boolean get() = provinces.isEmpty() && towns.isEmpty()
}

/**
 * Iran's 31 provinces and their cities, bundled with the app
 * (`assets/places/iran.txt`, written from the server's own table): a place is
 * chosen at once, by province or by name, without a connection, and it is
 * always one the server knows.
 */
@Immutable
class Places internal constructor(
    /** By the Persian alphabet. */
    val provinces: List<Province>,
    /** The box the provinces' shapes and the cities' positions are given in. */
    val map: Size,
) {
    /** Every city, the bigger first. */
    val towns: List<Town> = provinces.flatMap { it.towns }.sortedByDescending { it.people }

    /** The cities most people look for, offered before any typing. */
    val biggest: List<Town> = towns.take(BIGGEST)

    private val townsById = towns.associateBy { it.id }

    fun town(id: Int?): Town? = townsById[id]

    fun province(id: Int): Province? = provinces.firstOrNull { it.id == id }

    /** The place an answer's [code] names; null for one this list does not hold. */
    fun of(code: String?): Place? {
        val id = code?.substringAfter(':', "")?.toIntOrNull() ?: return null
        return when {
            code.startsWith(Town.CODE) -> town(id)
            code.startsWith(Province.CODE) -> province(id)
            else -> null
        }
    }

    /**
     * What [query] names, in Persian or in Latin letters, by an older name
     * too, with or without the space or the non-joiner of a two-part name:
     * the closest match first; among equals those of [near] and then the
     * bigger ones.
     */
    fun search(query: String, near: Province? = null, limit: Int = FOUND_MOST): PlacesFound {
        val words = searchFold(query).trim()
        val tight = words.replace(" ", "")
        if (tight.isEmpty()) return PlacesFound()
        fun List<Called>.rank() = minOf { it.rank(words, tight) }
        return PlacesFound(
            provinces.map { it to it.called.rank() }.filter { it.second < Called.NOT }.sortedBy { it.second }.map { it.first },
            towns.map { it to it.called.rank() * 2 + if (near == null || it.within === near) 0 else 1 }
                .filter { it.second < Called.NOT * 2 }.sortedBy { it.second }.take(limit).map { it.first },
        )
    }

    companion object {
        private const val FILE = "places/iran.txt"
        private const val BIGGEST = 8
        private const val FOUND_MOST = 40

        @Volatile
        private var read: Pair<AppLanguage, Places>? = null

        /** The list in [language] when it was read before; null until then. */
        fun ready(language: AppLanguage): Places? = read?.takeIf { it.first == language }?.second

        suspend fun load(context: Context, language: AppLanguage, io: CoroutineDispatcher): Places =
            ready(language) ?: withContext(io) {
                context.assets.open(FILE).bufferedReader().useLines { parse(it, language) }
            }.also { read = language to it }

        /**
         * The file's lines: `map, width, height`, then for each province
         * `#id, fa, en, tr, capital, outline` and after it
         * `id, fa, en, people, x, y, other names` for each of its cities.
         */
        internal fun parse(lines: Sequence<String>, language: AppLanguage): Places {
            var map = Size.Zero
            val provinces = ArrayList<Province>()
            var towns = ArrayList<Town>()
            for (line in lines) {
                val cells = line.split('\t')
                if (line.startsWith("map")) {
                    map = Size(cells[1].toFloat(), cells[2].toFloat())
                } else if (line.startsWith('#')) {
                    towns = ArrayList()
                    val names = cells.subList(1, 4)
                    val name = when (language) {
                        AppLanguage.FA -> names[0]
                        AppLanguage.EN -> names[1]
                        AppLanguage.TR -> names[2]
                    }
                    provinces += Province(cells[0].drop(1).toInt(), name, cells[4].toInt(), cells[5], towns, names)
                } else if (cells.size >= TOWN_CELLS) {
                    towns += Town(
                        id = cells[0].toInt(),
                        name = if (language == AppLanguage.FA) cells[1] else cells[2],
                        people = cells[3].toInt(),
                        at = Offset(cells[4].toFloat(), cells[5].toFloat()),
                        within = provinces.last(),
                        names = listOf(cells[1], cells[2]) + cells.getOrNull(TOWN_CELLS).orEmpty().split('|').filter(String::isNotEmpty),
                    )
                }
            }
            return Places(provinces, map)
        }

        private const val TOWN_CELLS = 6
    }
}

/** A name as a search compares it: its words apart, and all of them together («خمینی شهر», «خمینیشهر»). */
internal class Called(name: String) {
    private val words = searchFold(name).trim()
    private val tight = words.replace(" ", "")

    /** How near the name is to what was typed: all of it (0), its start (1), the start of a later word (2), or [NOT] at all. */
    fun rank(query: String, together: String): Int = when {
        tight == together -> 0
        tight.startsWith(together) -> 1
        words.contains(" $query") -> 2
        else -> NOT
    }

    companion object {
        const val NOT = 3
    }
}

private const val COUNTRY = "IR"

/** The list in the screen's language, read off the main thread the first time; null until then. */
@Composable
fun rememberPlaces(): Places? {
    val context = LocalContext.current.applicationContext
    val language = screenLanguage()
    val io = LocalIoDispatcher.current
    val places by produceState(Places.ready(language), language) { value = Places.load(context, language, io) }
    return places
}

/** Reads the list while the page a sheet of places opens from is looked at, so that the sheet opens full. */
@Composable
fun ReadPlacesAhead() {
    rememberPlaces()
}
