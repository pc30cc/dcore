package app.core.places

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.i18n.AppLanguage
import app.core.i18n.PersianOrder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.GraphicsMode

/** The provinces and cities the app carries: whole, in order, found however a name is typed, and drawn where they are. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PlacesTest {

    private fun read(language: AppLanguage): Places = ApplicationProvider.getApplicationContext<Context>().assets.open("places/iran.txt")
        .bufferedReader().useLines { Places.parse(it, language) }

    private val places = read(AppLanguage.FA)

    private fun town(name: String): Town = places.search(name).towns.first()

    @Test
    fun thirtyOneProvincesByTheAlphabetEachWithItsCapitalAmongItsCities() {
        assertEquals(31, places.provinces.size)
        assertEquals("آذربایجان شرقی", places.provinces.first().name)
        assertEquals("یزد", places.provinces.last().name)
        assertEquals(places.provinces.map { it.name }.sortedWith(PersianOrder), places.provinces.map { it.name })
        for (province in places.provinces) {
            assertTrue(province.name, province.towns.any { it.id == province.capital })
            assertTrue("${province.name} has cities", province.towns.size >= 5)
            assertTrue("the bigger first", province.towns.zipWithNext().all { (a, b) -> a.people >= b.people })
            assertTrue(province.name, province.towns.all { it.within === province })
            assertEquals(province.towns.toSet(), province.townsByName.toSet())
        }
        assertTrue("${places.towns.size} cities", places.towns.size > 1200)
        assertEquals("no id twice", places.towns.size, places.towns.map { it.id }.toSet().size)
    }

    @Test
    fun theBiggestCitiesAreTheOnesEverybodyKnows() {
        assertEquals(listOf("تهران", "مشهد", "اصفهان"), places.biggest.take(3).map { it.name })
        assertTrue(places.biggest.map { it.name }.containsAll(listOf("شیراز", "تبریز", "کرج")))
    }

    @Test
    fun aCodeNamesItsPlaceAndNothingElseDoes() {
        val shiraz = town("شیراز")
        assertEquals("c:115019", shiraz.code)
        assertSame(shiraz, places.of("c:115019"))
        assertSame(shiraz.within, places.of(shiraz.within.code))
        assertEquals("فارس", places.of("p:17")?.name)
        for (none in listOf(null, "", "c:", "c:1", "p:0", "p:32", "IR", "115019", "c:115019x", "x:115019")) assertNull(none, places.of(none))
        assertEquals("IR", shiraz.city.country)
        assertEquals(115019, shiraz.city.id)
    }

    // ─── A name ─────────────────────────────────────────────────────────────

    @Test
    fun aNameIsFoundHoweverItIsTyped() {
        val khomeinishahr = town("خمینی‌شهر").id
        for (typed in listOf("خمینی شهر", "خمینیشهر", "خمینی", "خميني شهر", "  خمینی‌شهر ")) assertEquals(typed, khomeinishahr, town(typed).id)
        // An Arabic keyboard's ye and kaf, a mad left out, Latin letters.
        assertEquals("کرج", town("كرج").name)
        assertEquals("آمل", town("امل").name)
        assertEquals("شیراز", town("Shiraz").name)
        assertEquals("شیراز", town("shir").name)
        assertEquals("کرمانشاه", town("کرمانش").name)
    }

    @Test
    fun theClosestAndThenTheBiggestComesFirst() {
        // «قم» is a city before it is the beginning of «قمصر».
        val qom = places.search("قم")
        assertEquals("قم", qom.towns.first().name)
        assertEquals("قم", qom.provinces.first().name)
        // «کرمان» itself before «کرمانشاه».
        assertEquals(listOf("کرمان", "کرمانشاه"), places.search("کرمان").towns.take(2).map { it.name })
        // The second word of a name counts, after the names that begin with it.
        assertTrue(places.search("بختیاری").provinces.any { it.name == "چهارمحال و بختیاری" })
    }

    @Test
    fun theCitiesOfAnOpenProvinceComeBeforeOthersOfThatName() {
        val names = places.towns.groupBy { it.name }.filterValues { twins -> twins.map { it.within.id }.toSet().size > 1 }
        assertTrue("some cities share a name", names.isNotEmpty())
        for ((name, twins) in names) for (twin in twins) {
            val first = places.search(name, near = twin.within).towns.first()
            assertSame("$name in ${twin.within.name}", twin.within, first.within)
        }
    }

    @Test
    fun nothingIsFoundForNothing() {
        for (none in listOf("", "  ", "\u200c", "پاریس", "zzz")) assertTrue(none, places.search(none).none)
        assertTrue("a letter finds a page, not the country", places.search("ا").towns.size <= 40)
    }

    // ─── The map ────────────────────────────────────────────────────────────

    @Test
    fun everyProvinceIsDrawnAndEveryCityLiesInItsOwn() {
        assertTrue(places.map.width > 0 && places.map.height > 0)
        for (province in places.provinces) {
            val box = province.bounds
            assertTrue(province.name, box.width > 40 && box.height > 40)
            assertTrue(province.name, box.left >= 0 && box.top >= 0 && box.right <= places.map.width && box.bottom <= places.map.height)
            for (town in province.towns) assertTrue("${town.name} in ${province.name}", box.inflate(14f).contains(town.at))
        }
        // North is up, and Tabriz is west of Mashhad.
        assertTrue(town("رشت").at.y < town("شیراز").at.y)
        assertTrue(town("تبریز").at.x < town("مشهد").at.x)
    }

    // ─── The three languages ────────────────────────────────────────────────

    @Test
    fun theSamePlacesInEveryLanguage() {
        val english = read(AppLanguage.EN)
        val turkish = read(AppLanguage.TR)
        assertEquals(places.provinces.map { it.id }, english.provinces.map { it.id })
        assertEquals(places.towns.map { it.id }, turkish.towns.map { it.id })
        assertEquals("Fars", english.province(17)?.name)
        assertEquals("Shiraz", english.town(115019)?.name)
        // Whoever reads English may type Persian.
        assertEquals("Shiraz", english.search("شیراز").towns.first().name)
    }

    @Test
    fun theListIsReadOnceForALanguage() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val first = Places.load(context, AppLanguage.FA, Dispatchers.Unconfined)
        assertSame(first, Places.load(context, AppLanguage.FA, Dispatchers.Unconfined))
        assertSame(first, Places.ready(AppLanguage.FA))
        val english = Places.load(context, AppLanguage.EN, Dispatchers.Unconfined)
        assertEquals("Fars", english.province(17)?.name)
        assertNotNull(Places.ready(AppLanguage.EN))
        assertNull("one list is kept, the screen's", Places.ready(AppLanguage.FA))
    }
}
