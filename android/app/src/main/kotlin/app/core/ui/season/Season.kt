package app.core.ui.season

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.core.common.Clock
import app.core.model.SeasonConfig
import app.core.model.SeasonDays
import kotlinx.coroutines.delay
import java.time.Duration
import java.time.LocalDate
import java.time.ZoneId

/**
 * The season today belongs to: a festival of the Persian year, or a [calm]
 * day of mourning on which nothing celebrates. The panel writes it; the app
 * gives it its lights, something small that drifts, and Home's greeting.
 */
@Immutable
data class Season(
    val id: String,
    val calm: Boolean = false,
    val motif: SeasonMotif = SeasonMotif.None,
    /** The two lights of the festive ground; null: the app's own. */
    val lights: SeasonLights? = null,
    val name: String = "",
    val greeting: String? = null,
    val line: String? = null,
    /** What the day's ghazal is called while the season lasts. */
    val poem: String? = null,
    /** Opening questions to suggest before the usual ones. */
    val questions: List<String> = emptyList(),
    /** Its path in the panel's library ([app.core.media.LibraryPicture]). */
    val picture: String? = null,
)

@Immutable
data class SeasonLights(val first: Color, val second: Color) {
    /** The two and the one between them, each deep enough for white words. */
    fun stops(): List<Color> = listOf(first, lerp(first, second, 0.5f), second).map { it.underWhiteWords() }
}

/** What drifts over a season's ground; one this build cannot draw is [None]. */
enum class SeasonMotif(val wire: String) {
    None("none"),
    Petals("petals"),
    Leaves("leaves"),
    Sparks("sparks"),
    Stars("stars"),
    Hearts("hearts"),
    ;

    companion object {
        fun of(wire: String): SeasonMotif = entries.firstOrNull { it.wire == wire } ?: None
    }
}

/** Today's season; null on an ordinary day. */
val LocalSeason = compositionLocalOf<Season?> { null }

object Seasons {
    /** The days are the platform's, wherever the phone is. */
    val ZONE: ZoneId = ZoneId.of("Asia/Tehran")

    /** The season of [today]: the first of [seasons] whose days hold it, a calm one before a bright one. */
    fun on(seasons: List<SeasonConfig>, today: LocalDate): Season? {
        val on = seasons.filter { season -> season.days.any { it.holds(today) } }
        return (on.firstOrNull { it.mood == CALM } ?: on.firstOrNull())?.let(::seasonOf)
    }

    private fun seasonOf(season: SeasonConfig) = Season(
        id = season.id,
        calm = season.mood == CALM,
        motif = SeasonMotif.of(season.motif),
        lights = season.lights.mapNotNull(::colorOf).takeIf { it.size == 2 }?.let { (first, second) -> SeasonLights(first, second) },
        name = season.name,
        greeting = season.greeting?.takeIf { it.isNotBlank() },
        line = season.line?.takeIf { it.isNotBlank() },
        poem = season.poem?.takeIf { it.isNotBlank() },
        questions = season.questions.filter { it.isNotBlank() },
        picture = season.picture,
    )

    private fun SeasonDays.holds(day: LocalDate) = day.toString() in from..until

    private fun colorOf(hex: String): Color? = HEX.matchEntire(hex)?.let { Color(0xFF000000 or it.groupValues[1].toLong(16)) }

    private val HEX = Regex("#([0-9a-fA-F]{6})")
    private const val CALM = "calm"
}

/** [Seasons.on] today, turning at midnight in Tehran and whenever the app comes back to the front on another day. */
@Composable
fun rememberSeason(seasons: List<SeasonConfig>, clock: Clock): Season? {
    var today by remember { mutableStateOf(clock.dayInTehran()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle, clock) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                today = clock.dayInTehran()
                val now = clock.now().atZone(Seasons.ZONE)
                delay(Duration.between(now, today.plusDays(1).atStartOfDay(Seasons.ZONE)).toMillis().coerceAtLeast(MINUTE_MS))
            }
        }
    }
    return remember(seasons, today) { Seasons.on(seasons, today) }
}

private fun Clock.dayInTehran(): LocalDate = now().atZone(Seasons.ZONE).toLocalDate()

/** This colour, darkened until white words on it have the contrast body text needs, and a little more. */
internal fun Color.underWhiteWords(): Color {
    var color = copy(alpha = 1f)
    while (whiteContrast(color) < WHITE_CONTRAST) color = lerp(color, Color.Black, 0.04f)
    return color
}

/** The contrast of white on [ground]. */
internal fun whiteContrast(ground: Color): Float = 1.05f / (ground.luminance() + 0.05f)

/** Body text needs 4.5; the light a festive ground adds takes some of it. */
private const val WHITE_CONTRAST = 6f
private const val MINUTE_MS = 60_000L
