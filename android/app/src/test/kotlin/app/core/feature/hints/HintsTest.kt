package app.core.feature.hints

import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.i18n.AppLanguage
import app.core.model.Catalog
import app.core.model.City
import app.core.model.OwnProfile
import app.core.model.ProfileCard
import app.core.model.ProfileFieldValue
import app.core.model.ProfilePrompt
import app.core.ui.season.Season
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Locale
import kotlin.random.Random

/**
 * First words say what stands on the profiles and nothing else: a table over
 * everything the starter catalogue has, in the app's three languages, and
 * then many pairs of whole profiles made from it.
 */
@RunWith(AndroidJUnit4::class)
class HintsTest {

    private val languages = AppLanguage.entries
    private val tehran = City(112931, "تهران", "IR")
    private val shiraz = City(115019, "شیراز", "IR")

    // ─── The table ──────────────────────────────────────────────────────────

    /** Each choice of each list, chosen by the other alone and by both: what is said names it, or it is one of the plain ones. */
    @Test
    fun noHintSaysSomethingTheProfilesDoNot() {
        for (language in languages) {
            val catalog = ServerFiles.catalog(language)
            assertTrue(catalog.fields.size >= 15 && catalog.prompts.size >= 15)
            var said = 0
            for (field in catalog.fields) for (option in field.options) for (both in listOf(false, true)) {
                val value = if (field.kind == "single") ProfileFieldValue(field.id, option = option.id) else ProfileFieldValue(field.id, options = listOf(option.id))
                for (their in PEOPLE.take(6)) {
                    val source = source(card(their, listOf(value)), OwnProfile("me", fields = if (both) listOf(value) else emptyList()), catalog, language)
                    val hints = hints(source)
                    assertEquals("three for ${option.label}", MAX_HINTS, hints.size)
                    for (hint in hints) check(hint, source)
                    said += hints.count { it.frame !in PLAIN }
                }
            }
            assertTrue("$language: something is said about most of them, not $said", said > 700)
        }
    }

    /** Lists that say who somebody is (what they believe, how tall they are, a family) never start a conversation. */
    @Test
    fun whatIsNotALikingIsNeverBroughtUp() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        val spoken = setOf("interests", "sports", "food", "pets", "languages", "birth_month")
        for (field in catalog.fields.filter { it.key !in spoken }) for (option in field.options) {
            val value = ProfileFieldValue(field.id, option = option.id)
            val hints = hints(source(card("a", listOf(value)), OwnProfile("me", fields = listOf(value)), catalog))
            assertTrue("${field.key}: ${hints.map { it.text }}", hints.all { it.frame in PLAIN })
        }
    }

    /** A list's ways out («سایر», «ندارم», «هیچ‌کدام», «دوست دارم داشته باشم») and the languages everybody has say nothing. */
    @Test
    fun aListsWaysOutSayNothing() {
        for (language in languages) {
            val catalog = ServerFiles.catalog(language)
            val at = listOf(AppLanguage.FA, AppLanguage.EN, AppLanguage.TR).indexOf(language)
            val out = ServerFiles.fields.flatMap { it.options }.filter { it[1] in setOf("Other", "None", "Would like one", "English") || it[0] == "فارسی" }.map { it[at] }.toSet()
            assertTrue("$out", out.size >= 5)
            for (field in catalog.fields.filter { it.key in setOf("sports", "pets", "languages") }) for (option in field.options.filter { it.label in out }) {
                val value = ProfileFieldValue(field.id, options = listOf(option.id))
                val hints = hints(source(card("a", listOf(value)), OwnProfile("me", fields = listOf(value)), catalog, language))
                assertTrue("${option.label}: ${hints.map { it.text }}", hints.all { it.frame in PLAIN })
            }
        }
    }

    /** Every choice that names something gets a question of its own, not the one that fits anything. */
    @Test
    fun theAppKnowsAQuestionAboutEverythingTheCatalogueStartsWith() {
        for (field in ServerFiles.fields.filter { it.key == "interests" || it.key == "sports" }) for (option in field.options) for (name in option) {
            if (option[1] != "None") assertTrue(name, Topic.of(name) != null)
        }
        for (name in ServerFiles.fields.first { it.key == "food" }.options.flatten()) assertTrue(name, Dish.of(name) != null)
        for (name in ServerFiles.fields.first { it.key == "birth_month" }.options.flatten()) assertTrue(name, isMonth(name))
        // The three languages say one thing.
        for (option in ServerFiles.fields.first { it.key == "interests" }.options) assertEquals(option.toString(), 1, option.map { Topic.of(it) }.toSet().size)
    }

    /** Many pairs, whole profiles each: at most three, none twice, each short, each one question, none with a word the app is not for. */
    @Test
    fun manyPairsOfWholeProfiles() {
        val dice = Random(20)
        for (language in languages) {
            val catalog = ServerFiles.catalog(language)
            repeat(400) {
                val source = source(
                    their = randomCard(dice, catalog),
                    mine = OwnProfile("me${dice.nextInt(50)}", city = CITIES.random(dice), traveling = dice.nextInt(8) == 0, fields = randomFields(dice, catalog)),
                    catalog = catalog,
                    language = language,
                    day = 20_000L + it,
                )
                val hints = hints(source)
                val texts = hints.map { hint -> hint.text }
                assertEquals(MAX_HINTS, hints.size)
                assertEquals("twice: $texts", texts.size, texts.toSet().size)
                assertEquals("about one thing twice: $texts", texts.size, hints.map { hint -> hint.question ?: hint.text }.toSet().size)
                hints.forEach { hint -> check(hint, source) }
                assertEquals("the same every time it is asked", texts, hints(source).map { hint -> hint.text })
                assertEquals("fewer are the first of them", texts.take(2), hints(source, count = 2).map { hint -> hint.text })
            }
        }
    }

    // ─── What comes first ───────────────────────────────────────────────────

    @Test
    fun whatBothChoseComesFirstThenTheirOwnWords() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        val travel = value(catalog, "interests", "سفر")
        val source = source(card("a", listOf(travel), prompts = listOf(ProfilePrompt(1, "دماوند، تابستون پارسال")), job = "معمار"), OwnProfile("me", city = tehran, fields = listOf(travel)), catalog)
        val hints = hints(source)
        assertTrue(hints[0].text, hints[0].frame in setOf(R.string.hint_both, R.string.hint_both_2) && "سفر" in hints[0].text)
        assertEquals("نوشتی «دماوند، تابستون پارسال»؛ کجاش بیشتر یادت مونده؟", hints[1].text)
        assertTrue(hints[2].text, hints[2].frame in setOf(R.string.hint_job, R.string.hint_city_theirs, R.string.hint_city_both, R.string.hint_city_both_2))
    }

    /** One of each kind before a second of any: three lines that all begin alike would read like a form. */
    @Test
    fun manyThingsInCommonAreStillOneLine() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        val likes = value(catalog, "interests", "سفر", "موسیقی", "کتاب", "قهوه", "شعر")
        val hints = hints(source(card("a", listOf(likes), prompts = listOf(ProfilePrompt(9, "سوت زدن بلد نیستم")), job = "معمار"), OwnProfile("me", fields = listOf(likes)), catalog))
        assertEquals(hints.joinToString { it.text }, 1, hints.count { it.frame == R.string.hint_both || it.frame == R.string.hint_both_2 })
    }

    /** An animal at home on both sides beats everything else two people can share. */
    @Test
    fun bothHaveACat() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        val fields = listOf(value(catalog, "interests", "سفر"), value(catalog, "pets", "گربه"))
        assertEquals("هر دومون گربه داریم! مال تو اسمش چیه؟", hints(source(card("a", fields), OwnProfile("me", fields = fields), catalog)).first().text)
    }

    /** Who draws which is the pair's lot: one person does not get the same sentence from everybody. */
    @Test
    fun notTheSameFromEverybody() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        val likes = value(catalog, "interests", "سفر", "موسیقی", "کتاب", "قهوه")
        val firsts = (1..40).map { hints(source(card("a", listOf(likes)), OwnProfile("reader$it", fields = listOf(likes)), catalog)).first().text }
        assertTrue("$firsts", firsts.toSet().size >= 6)
    }

    // ─── Nothing to begin with ──────────────────────────────────────────────

    @Test
    fun threePlainOnesOthersEveryDay() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        fun on(day: Long) = hints(source(card("a"), OwnProfile("me"), catalog, day = day)).map { it.text }
        val days = (20_000L until 20_004L).map(::on)
        assertTrue(days.all { it.size == MAX_HINTS })
        assertEquals("twelve sentences, four days", 12, days.flatten().toSet().size)
        assertEquals(on(20_000), on(20_004))
        // Their card not known yet: the plain ones too.
        assertEquals(MAX_HINTS, hints(source(null, OwnProfile("me"), catalog)).count { it.frame in PLAIN })
    }

    @Test
    fun theOwnersSentencesStandInForThePlainOnes() {
        val own = listOf("اهل آشپزی هستی؟", " اهل سفر چی؟ ", "", "اهل آشپزی هستی؟")
        val texts = hints(source(card("a"), OwnProfile("me"), ServerFiles.catalog(AppLanguage.FA)).copy(sentences = own)).map { it.text }
        assertEquals(setOf("اهل آشپزی هستی؟", "اهل سفر چی؟"), texts.toSet())
        assertEquals(2, texts.size)
    }

    @Test
    fun aFestivalsQuestionStandsForTheThird() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        val travel = value(catalog, "interests", "سفر")
        val yalda = Season("yalda", questions = listOf("انار یا هندونه؟", "فال یلدات چی اومد؟"))
        val full = source(card("a", listOf(travel), prompts = listOf(ProfilePrompt(1, "دماوند، تابستون پارسال")), job = "معمار"), OwnProfile("me", city = tehran, fields = listOf(travel)), catalog)
        assertTrue(hints(full.copy(season = yalda))[2].text in yalda.questions)
        assertEquals(hints(full).take(2).map { it.text }, hints(full.copy(season = yalda)).take(2).map { it.text })
        // With nothing to begin with it comes before the plain ones.
        assertTrue(hints(source(card("a"), OwnProfile("me"), catalog).copy(season = yalda)).first().text in yalda.questions)
    }

    /** On a day of mourning nobody is asked which song gets them dancing, or how large their party is. */
    @Test
    fun aQuietDayBringsUpNothingLoud() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        val loud = listOf(value(catalog, "interests", "رقص", "کنسرت"), value(catalog, "birth_month", "مهر"))
        val source = source(card("a", loud), OwnProfile("me", fields = loud), catalog)
        assertTrue(hints(source).any { it.frame !in PLAIN })
        assertTrue(hints(source.copy(season = Season("ashura", calm = true, questions = listOf("؟")))).all { it.frame in PLAIN })
    }

    @Test
    fun noneAsked() = assertEquals(emptyList<String>(), hintsFor(source(card("a"), OwnProfile("me"), ServerFiles.catalog(AppLanguage.FA)), 0) { _, _ -> error("nothing is read") })

    // ─── Where they are, what they do ───────────────────────────────────────

    @Test
    fun theirCityWhileNobodyIsOnTheWay() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        fun city(their: ProfileCard, mine: OwnProfile) = hints(source(their, mine, catalog)).map { it.text }.filter { "تهران" in it || "شیراز" in it }
        assertEquals(listOf("اگه یه روز بیام شیراز، اول کجا برم؟"), city(card("a", city = shiraz), OwnProfile("me", city = tehran)))
        assertTrue(city(card("a", city = tehran), OwnProfile("me", city = tehran)).single().startsWith("هر دومون توی تهران هستیم!"))
        assertEquals(emptyList<String>(), city(card("a", city = shiraz, traveling = true), OwnProfile("me", city = tehran)))
        assertEquals(emptyList<String>(), city(card("a", city = shiraz), OwnProfile("me", city = tehran, traveling = true)))
        assertEquals("their own city, where mine is not known", emptyList<String>(), city(card("a", city = shiraz), OwnProfile("me")))
    }

    @Test
    fun whereTheyAreFromWhenItIsNotWhereTheyLive() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        val from = catalog.fields.first { it.key == "origin" }.id
        fun of(code: String, name: String) = listOf(ProfileFieldValue(from, text = code, place = name))
        fun said(their: ProfileCard, mine: OwnProfile) = hints(source(their, mine, catalog)).filter { it.frame == R.string.hint_origin_both || it.frame == R.string.hint_origin_theirs }.map { it.text }
        assertEquals(listOf("سوغات شیراز چیه که حتماً باید امتحانش کنم؟"), said(card("a", of("c:115019", "شیراز")), OwnProfile("me")))
        assertEquals("a province too", listOf("سوغات گیلان چیه که حتماً باید امتحانش کنم؟"), said(card("a", of("p:25", "گیلان"), city = tehran), OwnProfile("me", fields = of("c:115019", "شیراز"))))
        assertEquals(listOf("هر دومون اهل گیلان هستیم! کجاش رو از همه بیشتر دوست داری؟"), said(card("a", of("p:25", "گیلان"), city = tehran), OwnProfile("me", fields = of("p:25", "گیلان"))))
        // They live there: the city is what is said, not both.
        assertEquals(emptyList<String>(), said(card("a", of("c:115019", "شیراز"), city = shiraz), OwnProfile("me", city = tehran)))
        // An answer whose name did not come says nothing, and never its code.
        assertEquals(emptyList<String>(), said(card("a", listOf(ProfileFieldValue(from, text = "c:115019"))), OwnProfile("me")))
    }

    @Test
    fun theirWorkWhereItIsOne() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        fun work(job: String) = hints(source(card("a", job = job), OwnProfile("me"), catalog)).firstOrNull { it.frame !in PLAIN }?.text
        assertEquals("بگو ببینم، معمار بودن چه شکلیه؟", work("معمار"))
        assertEquals("بگو ببینم، مهندس نرم‌افزار بودن چه شکلیه؟", work("مهندس نرم‌افزار"))
        assertEquals("گفتی دانشجویی؛ چی می‌خونی؟", work("دانشجو"))
        assertEquals("نوشتی «مدیر یه کافه‌ی کوچیک»؛ بهترین قسمت کارت چیه؟", work("مدیر یه کافه‌ی کوچیک"))
        assertEquals("نوشتی «Architect»؛ بهترین قسمت کارت چیه؟", work("Architect"))
        for (none in listOf("بیکار", "دنبال کار", "شغل آزاد", "خانه‌دار", "بازنشسته", "نظامی", "معمار سابق", "به تو چه", "عاشق", "0912 معمار", "")) assertNull(none, work(none))
    }

    // ─── Their words ────────────────────────────────────────────────────────

    @Test
    fun twoOrThreeOfTheirWordsAsTheyStand() {
        val quotes = mapOf(
            "دماوند، تابستون پارسال" to "دماوند، تابستون پارسال",
            "صبحونهٔ مفصل جمعه" to "صبحونهٔ مفصل جمعه",
            "یه سفر بی‌برنامه به شمال" to "یه سفر بی‌برنامه…",
            "کتاب‌فروشی‌های انقلاب و یه چای داغ" to "کتاب‌فروشی‌های انقلاب…",
            "قدم زدن کنار دریا موقع غروب" to "قدم زدن…",
            "عکاسی با فیلم هنوز بهتره" to "عکاسی با فیلم…",
            "چای و نون سنگک" to "چای و نون…",
            "سلام! من عاشق شب‌های کویرم." to "من عاشق شب‌های…",
            "قرمه‌سبزی." to "قرمه‌سبزی",
            "کوه 🏔️ و چای 🍵" to "کوه 🏔️ و چای",
            "Late night noodles with friends" to "Late night noodles…",
            "«بوف کور» صادق هدایت" to "بوف کور صادق…",
        )
        for ((answer, quote) in quotes) assertEquals(answer, quote, quote(answer))
        for (nothing in listOf("", "   ", "🌿🌿", "و", "یه", "که از این و اون", "۱۲۳", "@negar", "به 0912345 زنگ بزن", "Sunset by the sea in Kish", "پیجم www.example.com", "روزی که مرگ رو فهمیدم", "بعد از طلاق خوشحال‌ترم")) assertNull(nothing, quote(nothing))
        // «جنگل», «فوتبال» and «قبرس» are not the words they begin with.
        assertEquals("جنگل‌های فوتبال قبرس", quote("جنگل‌های فوتبال قبرس"))
    }

    /** An answer with nothing in it is not brought back («نوشتی «نمی‌دونم»؛ برام تعریف می‌کنی؟»), nor one no first message should open with. */
    @Test
    fun nothingIsAskedAboutAnAnswerThatSaysNothing() {
        for (nothing in listOf(
            "نمی‌دونم", "نمیدونم والا", "هیچی", "هیچ نظری ندارم", "ندارم", "هیچ چیز خاصی نیست", "نه", "آره!", "خوب", "عالی 🌹", "بعداً می‌گم", "بعدا میگم",
            "Nothing", "No idea", "Not sure", "I don't know", "I don’t know yet", "Bilmiyorum", "hiçbir şey", "yok",
            "سکس", "Sex", "sexy time", "seks",
        )) assertNull(nothing, quote(nothing))
        val said = mapOf(
            "بپرس تا بگم" to "بپرس تا بگم",
            "خودت حدس بزن" to "خودت حدس بزن",
            "هیچ‌وقت دیر نیست" to "هیچ‌وقت دیر نیست",
            "یه خواب خوب" to "یه خواب خوب",
            "Good food" to "Good food",
            "Seksenler müziği" to "Seksenler müziği",
        )
        for ((answer, quote) in said) assertEquals(answer, quote, quote(answer))
    }

    @Test
    fun aVoiceAnswerHasNoWords() {
        val catalog = ServerFiles.catalog(AppLanguage.FA)
        val voice = catalog.prompts.first { it.category == "voice" }.id
        val prompts = listOf(ProfilePrompt(voice, audioMs = 4000, audioUrl = "https://media.test/v.m4a"), ProfilePrompt(voice, answer = "یه سلام گرم"))
        assertTrue(hints(source(card("a", prompts = prompts), OwnProfile("me"), catalog)).all { it.frame in PLAIN })
    }

    /** A question the panel wrote itself gets the question back that fits anything. */
    @Test
    fun theQuestionBackFitsWhatWasAsked() {
        for (at in 0..2) {
            val asked = ServerFiles.prompts.filter { it.kind == "text" }.map { Answered.of(it.texts[at]) }
            assertEquals(listOf(Answered.Trip, Answered.Day, null, null, Answered.Day, Answered.Date, Answered.Food, Answered.Book, null, Answered.Habit, Answered.Dream, null, Answered.Skill, Answered.Advice, null), asked)
        }
        assertNull(Answered.of("اولین چیزی که توی سفر برمی‌دارم"))
    }

    // ─── What every hint has to be ──────────────────────────────────────────

    /** The rules one hint is held to, by the sentence it was made from. */
    private fun check(hint: Said, source: HintSource) {
        val text = hint.text
        val their = source.their!!
        val catalog = source.catalog
        fun chosen(fields: List<ProfileFieldValue>, vararg keys: String): Set<String> = catalog.fields.filter { it.key in keys }.flatMap { field ->
            val value = fields.firstOrNull { it.fieldId == field.id }
            field.options.filter { it.id == value?.option || it.id in value?.options.orEmpty() }.map { it.label }
        }.toSet()
        fun theirs(vararg keys: String) = chosen(their.fields, *keys)
        fun both(vararg keys: String) = theirs(*keys) intersect chosen(source.mine!!.fields, *keys)
        val thing = hint.thing.orEmpty()
        val liked = arrayOf("interests", "sports", "food")
        when (hint.frame) {
            R.string.hint_both, R.string.hint_both_2 -> assertTrue("$text: both", both(*liked).any { it == thing || words(source.language).say(R.string.hint_dish, it) == thing })
            R.string.hint_theirs, R.string.hint_theirs_2 -> assertTrue("$text: theirs", theirs(*liked).any { it == thing || words(source.language).say(R.string.hint_dish, it) == thing })
            R.string.hint_pet_both -> assertTrue(text, thing in both("pets"))
            R.string.hint_pet_theirs -> assertTrue(text, thing in theirs("pets"))
            R.string.hint_language_both -> assertTrue(text, thing in both("languages"))
            R.string.hint_language_theirs -> assertTrue(text, thing in theirs("languages"))
            R.string.hint_month -> assertTrue(text, thing in both("birth_month"))
            R.string.hint_city_both, R.string.hint_city_both_2 -> assertTrue(text, thing == their.city?.name && their.city?.id == source.mine?.city?.id && !their.traveling && !source.mine!!.traveling)
            R.string.hint_city_theirs -> assertTrue(text, thing == their.city?.name && their.city?.id != source.mine?.city?.id && !their.traveling && !source.mine!!.traveling)
            R.string.hint_origin_both, R.string.hint_origin_theirs -> {
                val field = catalog.fields.first { it.key == "origin" }.id
                val origin = their.fields.first { it.fieldId == field }
                val same = source.mine!!.fields.any { it.fieldId == field && it.text == origin.text }
                assertTrue(text, thing == origin.place && same == (hint.frame == R.string.hint_origin_both) && origin.text != "c:${their.city?.id}")
            }
            R.string.hint_job -> assertEquals(their.job, thing)
            R.string.hint_job_student -> assertTrue(text, their.job in setOf("دانشجو", "Student", "Öğrenci"))
            R.string.hint_wrote -> assertTrue("$text: their words", thing == their.job || their.prompts.any { thing.removeSuffix("…") in it.answer.orEmpty() })
            in PLAIN -> Unit
            else -> error("a sentence nobody checks: $text")
        }
        assertTrue("$text ends in its question", text.last() in "?؟")
        assertEquals("$text asks one thing", 1, text.count { it in "?؟" } - thing.count { it in "?؟" })
        assertTrue("$text (${text.length}) is short", text.length <= LONGEST)
        assertNull("$text holds a word the app is not for", ServerFiles.refusedIn(text))
        assertFalse("$text carries direction marks", text.any { it in '\u200E'..'\u200F' || it in '\u202A'..'\u202E' || it in '\u2066'..'\u2069' })
        assertFalse("$text has a hole", "%" in text || "  " in text || "null" in text || text != text.trim())
    }

    // ─── Making them ────────────────────────────────────────────────────────

    /** A hint and what it was made of: its sentence, the thing named in it and the question asked. */
    private class Said(val text: String, val frame: Int?, val thing: String?, val question: String?)

    private fun hints(source: HintSource, count: Int = MAX_HINTS): List<Said> {
        val made = HashMap<String, Triple<Int, String?, String?>>()
        val words = words(source.language)
        val texts = hintsFor(source, count) { id, args -> words.say(id, *args).also { made[it] = Triple(id, args.getOrNull(0) as String?, args.getOrNull(1) as String?) } }
        return texts.map { text -> made[text]?.let { Said(text, it.first, it.second, it.third) } ?: Said(text, null, null, null) }
    }

    private val resources = HashMap<AppLanguage, Resources>()

    private fun words(language: AppLanguage): HintWords {
        val texts = resources.getOrPut(language) {
            val app = ApplicationProvider.getApplicationContext<Context>()
            app.createConfigurationContext(Configuration(app.resources.configuration).apply { setLocale(Locale.forLanguageTag(language.tag)) }).resources
        }
        return HintWords { id, args -> texts.getString(id, *args) }
    }

    private fun source(their: ProfileCard?, mine: OwnProfile?, catalog: Catalog, language: AppLanguage = AppLanguage.FA, day: Long = 20_818) = HintSource(their, mine, catalog, day, language)

    private fun card(id: String, fields: List<ProfileFieldValue> = emptyList(), prompts: List<ProfilePrompt> = emptyList(), job: String? = null, city: City? = null, traveling: Boolean = false) =
        ProfileCard(id = id, name = "نگار", job = job, city = city, traveling = traveling, fields = fields, prompts = prompts)

    private fun value(catalog: Catalog, key: String, vararg labels: String): ProfileFieldValue {
        val field = catalog.fields.first { it.key == key }
        val ids = labels.map { label -> field.options.first { it.label == label }.id }
        return if (field.kind == "single") ProfileFieldValue(field.id, option = ids.single()) else ProfileFieldValue(field.id, options = ids)
    }

    private fun randomFields(dice: Random, catalog: Catalog): List<ProfileFieldValue> = catalog.fields.mapNotNull { field ->
        when {
            field.kind == "place" -> ORIGINS.random(dice)?.let { (code, name) -> ProfileFieldValue(field.id, text = code, place = name) }
            field.options.isEmpty() || dice.nextInt(3) == 0 -> null
            field.kind == "single" -> ProfileFieldValue(field.id, option = field.options.random(dice).id)
            else -> ProfileFieldValue(field.id, options = field.options.shuffled(dice).take(1 + dice.nextInt(4)).map { it.id })
        }
    }

    private fun randomCard(dice: Random, catalog: Catalog) = card(
        id = PEOPLE.random(dice),
        fields = randomFields(dice, catalog),
        prompts = catalog.prompts.shuffled(dice).take(dice.nextInt(4)).map { ProfilePrompt(it.id, answer = ANSWERS.random(dice)) },
        job = JOBS.random(dice),
        city = CITIES.random(dice),
        traveling = dice.nextInt(8) == 0,
    )

    private companion object {
        /** Two lines of a chip on a small phone. */
        const val LONGEST = 90

        val PLAIN = setOf(
            null, R.string.hint_plain_1, R.string.hint_plain_2, R.string.hint_plain_3, R.string.hint_plain_4, R.string.hint_plain_5, R.string.hint_plain_6,
            R.string.hint_plain_7, R.string.hint_plain_8, R.string.hint_plain_9, R.string.hint_plain_10, R.string.hint_plain_11, R.string.hint_plain_12,
        )
        val PEOPLE = (1..40).map { "person$it" }
        val CITIES = listOf(null, City(112931, "تهران", "IR"), City(115019, "شیراز", "IR"), City(745044, "İstanbul", "TR"), City(2643743, "London", "GB"))
        val ORIGINS = listOf(null, "c:112931" to "تهران", "c:115019" to "شیراز", "p:25" to "گیلان", "p:9" to "چهارمحال و بختیاری")
        val JOBS = listOf(null, "", "معمار", "مهندس نرم‌افزار", "دانشجو", "Student", "Öğrenci", "Architect", "بیکار", "مدیر یه کافه‌ی کوچیک", "به تو چه", "Yazılımcı")
        val ANSWERS = listOf(
            "دماوند، تابستون پارسال", "یه سفر بی‌برنامه به شمال", "صبحونهٔ مفصل جمعه", "چای و نون سنگک", "کتاب‌فروشی‌های انقلاب و یه چای داغ",
            "عکاسی با فیلم هنوز بهتره", "سلام! من عاشق شب‌های کویرم.", "Sunset by the sea in Kish", "Late night noodles with friends", "🌿", "نمی‌دونم…",
        )
    }
}
