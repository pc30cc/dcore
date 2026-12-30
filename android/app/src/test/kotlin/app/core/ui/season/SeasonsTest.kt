package app.core.ui.season

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import app.core.model.Config
import app.core.model.SeasonConfig
import app.core.model.SeasonDays
import app.core.model.Wire
import app.core.ui.components.auroraColors
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class SeasonsTest {
    private val nowruz = SeasonConfig(
        id = "nowruz",
        motif = "petals",
        days = listOf(SeasonDays("2027-03-21", "2027-04-01"), SeasonDays("2028-03-20", "2028-03-31")),
        lights = listOf("#2FA36B", "#F28AB2"),
        name = "نوروز",
        greeting = "نوروزت مبارک",
        line = "سال نو، آدمای نو.",
    )
    private val quiet = SeasonConfig(id = "quiet", mood = "calm", days = listOf(SeasonDays("2027-03-23", "2027-03-23")), name = "روز سوگواری")

    private fun on(day: String, vararg seasons: SeasonConfig) = Seasons.on(seasons.toList(), LocalDate.parse(day))

    @Test
    fun `a festival is on from its first day to its last, in every year it was counted for`() {
        assertNull(on("2027-03-20", nowruz))
        assertEquals("nowruz", on("2027-03-21", nowruz)?.id)
        assertEquals("nowruz", on("2027-04-01", nowruz)?.id)
        assertNull(on("2027-04-02", nowruz))
        assertEquals("nowruz", on("2028-03-25", nowruz)?.id)
    }

    @Test
    fun `a quiet day wins over the festival it falls in`() {
        assertEquals("quiet", on("2027-03-23", nowruz, quiet)?.id)
        assertTrue(on("2027-03-23", nowruz, quiet)!!.calm)
        assertEquals("nowruz", on("2027-03-24", nowruz, quiet)?.id)
    }

    @Test
    fun `what a newer panel says and this build does not know is nothing special`() {
        val odd = nowruz.copy(motif = "fireworks", mood = "loud", lights = listOf("#2FA36B", "green"), greeting = " ")
        val season = on("2027-03-21", odd)!!
        assertEquals(SeasonMotif.None, season.motif)
        assertEquals(false, season.calm)
        assertNull(season.lights)
        assertNull(season.greeting)
    }

    @Test
    fun `one season that does not read leaves the others and the configuration alone`() {
        val config = Wire.json.decodeFromString<Config>(
            """{"v":3,"seasons":[{"mood":"bright"},{"id":"yalda","motif":"stars","days":[{"from":"2026-12-21","until":"2026-12-21"}],"extra":1},7]}""",
        )
        assertEquals(listOf("yalda"), config.seasons.map { it.id })
        assertEquals(emptyList<SeasonConfig>(), Wire.json.decodeFromString<Config>("""{"v":3}""").seasons)
        assertEquals(emptyList<SeasonConfig>(), Wire.json.decodeFromString<Config>("""{"v":3,"seasons":{}}""").seasons)
    }

    /** Every light of a season's ground, as it lies there, against white: whatever two colours the panel picks. */
    @Test
    fun `white words are readable on every season's ground`() {
        val pairs = listOf("#F2622E" to "#B01E5B", "#2FA36B" to "#F28AB2", "#5DAA3A" to "#1F8E7D", "#E08A1E" to "#B23A48", "#B3123F" to "#4B1D7A", "#FFFFFF" to "#FFFF00", "#000000" to "#00FF88")
        for ((first, second) in pairs) {
            val lights = on("2027-03-21", nowruz.copy(lights = listOf(first, second)))!!.lights!!
            for (template in listOf(Templates.White, Templates.Neon)) {
                val colors = auroraColors(template, lights)
                assertTrue("$first ground", whiteContrast(colors.ground) >= 4.5f)
                // The most a point can get: every light over the ground, one on the other.
                var all: Color = colors.ground
                colors.lights.forEach {
                    assertTrue("$first $second", whiteContrast(it.compositeOver(colors.ground)) >= 4.5f)
                    all = it.compositeOver(all)
                }
                assertTrue("$first $second together", whiteContrast(all) >= 4.5f)
            }
        }
    }
}
