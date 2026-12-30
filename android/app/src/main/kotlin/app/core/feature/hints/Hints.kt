package app.core.feature.hints

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalResources
import app.core.R
import app.core.common.Clock
import app.core.common.runCatchingUnlessCancelled
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.card.LocalOwnProfile
import app.core.feature.card.ORIGIN_KEY
import app.core.feature.poem.lot
import app.core.i18n.AppLanguage
import app.core.i18n.JobTitles
import app.core.i18n.LocalAppName
import app.core.i18n.LocalTextOverrides
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.i18n.searchFold
import app.core.model.Catalog
import app.core.model.FieldOption
import app.core.model.OwnProfile
import app.core.model.ProfileCard
import app.core.model.ProfileFieldValue
import app.core.places.Town
import app.core.ui.season.LocalSeason
import app.core.ui.season.Season
import app.core.ui.season.Seasons

/** The most first words offered at once; the panel may ask for fewer ([AppControls.HintsCount]). */
internal const val MAX_HINTS = 3

/**
 * What first words are made of: the two profiles as this phone holds them,
 * the catalogue's words, and the day (in Tehran, as a count of days).
 */
@Immutable
internal data class HintSource(
    /** The other's card; null: not known, so nothing is said about them. */
    val their: ProfileCard?,
    /** The reader's own; null: not known, so nothing is said to be shared. */
    val mine: OwnProfile?,
    val catalog: Catalog,
    val day: Long,
    val language: AppLanguage = AppLanguage.FA,
    val season: Season? = null,
    /** The owner's sentences for two people with nothing to begin with; none: the app's. */
    val sentences: List<String> = emptyList(),
)

/** The app's strings, however they are read (a screen's, a test's). */
internal fun interface HintWords {
    fun say(@StringRes id: Int, vararg args: Any): String
}

/**
 * First words for one person, made here: fixed sentences filled from the two
 * profiles, so nothing is asked of a server and nothing is thought up. Each
 * is a message as it stands («هر دومون سفر دوست داریم؛ آخرین بار کجا رفتی؟»),
 * says only what stands on the profiles, and ends in one easy question.
 *
 * The best first: what both chose, then the other's own words back as a
 * question, then something about them, one of each before a second of any;
 * the plain ones only fill what is left. A festival's question stands for
 * the third. Which of several things is taken, and in which of its wordings,
 * is the pair's own lot: the same on every screen and every day, and not
 * what the next person sends them. The plain ones change with the day.
 */
internal fun hintsFor(source: HintSource, count: Int, words: HintWords): List<String> {
    if (count <= 0) return emptyList()
    val maker = source.their?.let { HintMaker(source, it, words) }
    val lot = maker?.lot ?: 0
    val festive = source.season?.takeIf { !it.calm }?.questions.orEmpty().from(lot).take(1).map { Hint(FESTIVAL, null, it) }
    val groups = listOf(maker?.shared().orEmpty(), maker?.written().orEmpty(), festive + maker?.theirs().orEmpty())
    val picked = ArrayList<Hint>(count)
    for (round in 0 until groups.maxOf { it.size }) {
        for (group in groups) {
            val hint = group.getOrNull(round) ?: continue
            if (picked.size < count && picked.none { it.about == hint.about || it.text == hint.text || (it.ask != null && it.ask == hint.ask) }) picked += hint
        }
    }
    val texts = picked.map { it.text }
    return texts + plain(source, lot, words).filter { plain -> texts.none { it.endsWith(plain) } }.take(count - texts.size)
}

/** The plain ones in the order of the day: [MAX_HINTS] others tomorrow, until all of them have had their day. */
private fun plain(source: HintSource, lot: Long, words: HintWords): List<String> {
    val all = source.sentences.map { it.trim() }.filter { it.isNotEmpty() }.distinct().ifEmpty { PLAIN.map { words.say(it) } }
    return all.from((source.day + (lot and LOT_PART)) * MAX_HINTS)
}

/** One thing to say: what it is [about] and what it asks, so that no two ask the same or are about the same. */
private class Hint(val about: Any, @param:StringRes val ask: Int?, val text: String)

/** Everything that can be said to [their] from [source], in [words]. */
private class HintMaker(private val source: HintSource, private val their: ProfileCard, private val words: HintWords) {
    private val catalog = source.catalog
    private val mine = source.mine?.takeIf { it.id != their.id }

    /** What this pair draws: whose words come first and in which wording. */
    val lot: Long = lot(mine?.id.orEmpty(), their.id)

    /** What both chose, the most telling first: an animal at home, where they are from, what they like and do, a language few here speak, a kitchen, the month they were born in. */
    fun shared(): List<Hint> {
        fun both(key: String) = chosen(key, their.fields).filter { it.id in mineToo(key) }
        return both(PETS).filter { isAnimal(it.label) }.from(lot).map { Hint(PETS, null, words.say(R.string.hint_pet_both, it.name)) } +
            listOfNotNull(origin(both = true)) +
            LIKES.flatMap(::both).from(lot).mapNotNull { liked(it, both = true) } +
            both(LANGUAGES).filter { spoken(it) }.from(lot).map { Hint(LANGUAGES, null, words.say(R.string.hint_language_both, it.name)) } +
            both(FOOD).from(lot).mapNotNull { eaten(it, both = true) } +
            both(MONTH).filter { isMonth(it.label) && source.season?.calm != true }.map { Hint(MONTH, null, words.say(R.string.hint_month, it.name)) }
    }

    /** The other's written answers as questions back, each with two or three of their own words in it. */
    fun written(): List<Hint> {
        val questions = catalog.prompts.associateBy { it.id }
        return their.prompts.mapNotNull { prompt ->
            val question = questions[prompt.promptId]
            if (prompt.audioUrl != null || question?.category == VOICE) return@mapNotNull null
            val quote = quote(prompt.answer.orEmpty()) ?: return@mapNotNull null
            val ask = question?.let { Answered.of(it.text) }?.ask ?: TELL.drawn(prompt.promptId)
            Hint("prompt ${prompt.promptId}", ask, words.say(R.string.hint_wrote, quote, words.say(ask)))
        }.from(lot)
    }

    /** Something about them alone: what they like, where they live or are from, their work, their animal, a language, a kitchen; one of each before a second. */
    fun theirs(): List<Hint> {
        val likes = LIKES.flatMap { key -> chosen(key, their.fields).filter { it.id !in mineToo(key) } }.from(lot).mapNotNull { liked(it, both = false) }
        val one = listOfNotNull(
            likes.firstOrNull(),
            city(),
            origin(both = false),
            work(),
            chosen(PETS, their.fields).filter { isAnimal(it.label) }.from(lot).firstOrNull()?.let { Hint(PETS, null, words.say(R.string.hint_pet_theirs, it.name)) },
            chosen(LANGUAGES, their.fields).filter(::spoken).from(lot).firstOrNull()?.let { Hint(LANGUAGES, null, words.say(R.string.hint_language_theirs, it.name)) },
            chosen(FOOD, their.fields).from(lot).firstNotNullOfOrNull { eaten(it, both = false) },
        )
        return one.from(lot) + likes.drop(1)
    }

    /** What [values] chose in the public list [key], as the catalogue orders and words it. */
    private fun chosen(key: String, values: List<ProfileFieldValue>): List<FieldOption> {
        val field = catalog.fields.firstOrNull { it.key == key && !it.isPrivate && !it.sensitive } ?: return emptyList()
        val value = values.firstOrNull { it.fieldId == field.id } ?: return emptyList()
        return field.options.filter { it.id == value.option || it.id in value.options.orEmpty() }
    }

    /** What the reader chose there too. */
    private fun mineToo(key: String): Set<Int> = chosen(key, mine?.fields.orEmpty()).mapTo(HashSet()) { it.id }

    private fun liked(option: FieldOption, both: Boolean): Hint? {
        val topic = Topic.of(option.label)
        if (topic == null && !tells(option.label)) return null
        if (topic in Topic.lively && source.season?.calm == true) return null
        val ask = topic?.asks?.drawn(option.id) ?: R.string.hint_ask_since
        return Hint(topic ?: nameKey(option.label), ask, liking(both, option.name, ask, option.id))
    }

    private fun eaten(option: FieldOption, both: Boolean): Hint? {
        val dish = Dish.of(option.label) ?: return null
        val food = if (dish.kitchen) words.say(R.string.hint_dish, option.name) else option.name
        return Hint(FOOD, dish.ask, liking(both, food, dish.ask, option.id))
    }

    private fun liking(both: Boolean, thing: String, @StringRes ask: Int, option: Int): String =
        words.say((if (both) BOTH_LIKE else THEY_LIKE).drawn(option, FRAME_BITS), thing, words.say(ask))

    /** Where they live, while neither is on the way somewhere: together there, or a place to be shown one day. */
    private fun city(): Hint? {
        val theirs = their.city?.takeIf { it.name.isNotBlank() && !their.traveling } ?: return null
        val own = mine?.takeIf { !it.traveling }?.city ?: return null
        val frame = if (theirs.id == own.id) SAME_CITY.drawn(theirs.id) else R.string.hint_city_theirs
        return Hint(CITY, null, words.say(frame, theirs.name.trim()))
    }

    /** Where they are from, where that is not the city they live in ([city]): both from there, or something of theirs to try. */
    private fun origin(both: Boolean): Hint? {
        val field = catalog.fields.firstOrNull { it.key == ORIGIN_KEY && !it.isPrivate && !it.sensitive } ?: return null
        val theirs = their.fields.firstOrNull { it.fieldId == field.id && it.placeCode != null } ?: return null
        if (theirs.placeCode == their.city?.let { Town.codeOf(it.id) }) return null
        val same = mine?.fields.orEmpty().any { it.fieldId == field.id && it.placeCode == theirs.placeCode }
        if (same != both) return null
        return Hint(ORIGIN_KEY, null, words.say(if (both) R.string.hint_origin_both else R.string.hint_origin_theirs, theirs.place.orEmpty().trim()))
    }

    /**
     * Their work, where it is one: a title of the app's own list as it is,
     * a longer text with such a title in it in their words. Anything else
     * typed there («دنبال کار») is left alone.
     */
    private fun work(): Hint? {
        val job = their.job?.trim()?.takeIf { it.isNotEmpty() && it.length <= JOB_MAX && it.all { c -> c.isLetter() || c in JOB_MARKS } } ?: return null
        val key = JobTitles.fold(job).trim()
        if (NO_WORK.any { key == it || " $key ".contains(" $it ") }) return null
        if (key in STUDENTS) return Hint(WORK, null, words.say(R.string.hint_job_student))
        if (Titles.any { (title, language) -> title == key && language == source.language }) return Hint(WORK, null, words.say(R.string.hint_job, job))
        if (Titles.none { (title, _) -> " $key ".contains(" $title ") }) return null
        return Hint(WORK, R.string.hint_tell_job, words.say(R.string.hint_wrote, job, words.say(R.string.hint_tell_job)))
    }

    private fun spoken(option: FieldOption): Boolean = !isEverybodysLanguage(option.label) && tells(option.label)

    private val FieldOption.name: String get() = label.trim()

    /** One of these by the pair's lot, each thing's own ([salt]); another part of the lot ([bits]) for each choice, so that no two always go together. */
    private fun IntArray.drawn(salt: Int, bits: Int = ASK_BITS): Int = this[((lot ushr bits) + salt).mod(size)]
}

/** These from the one the [lot] falls on, round to the one before it. */
private fun <T> List<T>.from(lot: Long): List<T> = if (size < 2) this else lot.mod(size).let { drop(it) + take(it) }

/** Whether [label] names something, where the app does not know it: short, and not one of a list's ways out («سایر», «ندارم», «ورزش نمی‌کنم»). */
internal fun tells(label: String): Boolean {
    val text = label.trim()
    if (text.length > LABEL_MAX || text.none(Char::isLetter)) return false
    return searchFold(text).split(' ').none { word -> WAYS_OUT.any { word.startsWith(it) } }
}

/**
 * The first two or three words of [answer] as they stand in it («یه سفر
 * بی‌برنامه…»), whole where there are no more of them. Null where they would
 * say nothing without the rest or say nothing at all («نمی‌دونم»), where a
 * stranger had better not bring them up, and where there is something to
 * write or call elsewhere by.
 */
internal fun quote(answer: String): String? {
    if (UNSAID.containsMatchIn(searchFold(answer)) || ELSEWHERE.containsMatchIn(answer)) return null
    val sentences = answer.filter { it !in BRACKETS }.split(SENTENCE_END).filter { it.any(Char::isLetterOrDigit) }
    fun wordsOf(sentence: String) = WORD.findAll(sentence).filter { word -> word.value.any(Char::isLetterOrDigit) }.toList()
    val sentence = sentences.firstOrNull { wordsOf(it).size > 1 } ?: sentences.singleOrNull() ?: return null
    val words = wordsOf(sentence)
    fun cut(n: Int) = sentence.substring(words[0].range.first, words[n - 1].range.last + 1).trim(::isEdge)
    fun waits(word: MatchResult) = searchFold(word.value.trim(::isEdge)) in WAITING
    if (words.all { waits(it) || nameKey(it.value.trim(::isEdge)) in NOTHING }) return null
    var n = minOf(words.size, QUOTED)
    while (n > 0 && (cut(n).length > QUOTE_MAX || (n < words.size && waits(words[n - 1])))) n--
    val whole = n == words.size
    if (n == 0 || (!whole && n < 2)) return null
    val said = cut(n).takeIf { it.any(Char::isLetter) } ?: return null
    return if (whole) said else "$said…"
}

/** What a quote does not begin or end with: everything but letters, digits and the marks a letter carries. */
private fun isEdge(c: Char): Boolean = !c.isLetterOrDigit() && c.category != CharCategory.NON_SPACING_MARK

/**
 * First words to offer to [card] here, the best first, as many as the panel
 * asks for; none while it has them off, or before the reader's own profile
 * was looked at (a moment, from the phone), so that none changes under a
 * finger. [mine] where the screen knows it already.
 */
@Composable
internal fun rememberHints(card: ProfileCard?, catalog: Catalog, mine: OwnProfileRead = rememberOwnProfileRead()): List<String> {
    val offered = rememberControl(AppControls.Hints)
    val count = rememberControl(AppControls.HintsCount)
    val sentences = rememberControl(AppControls.HintSentences)
    if (!offered || mine !is OwnProfileRead.Done) return emptyList()
    val resources = LocalResources.current
    val overrides = LocalTextOverrides.current
    val appName = LocalAppName.current
    val season = LocalSeason.current
    val language = screenLanguage()
    val day = remember { hintDay(Clock.System) }
    return remember(card, mine, catalog, day, language, season, sentences, count, resources, overrides, appName) {
        hintsFor(HintSource(card, mine.profile, catalog, day, language, season, sentences), count) { id, args -> resources.brandString(id, *args, overrides = overrides, appName = appName) }
    }
}

/** The reader's own profile, as far as a screen has looked for it. */
@Immutable
internal sealed interface OwnProfileRead {
    data object Reading : OwnProfileRead

    /** Null: this phone has none (nobody provides it, or it could not be read). */
    data class Done(val profile: OwnProfile?) : OwnProfileRead
}

/** The reader's own profile from the phone ([LocalOwnProfile]). */
@Composable
internal fun rememberOwnProfileRead(): OwnProfileRead {
    val own = LocalOwnProfile.current ?: return OwnProfileRead.Done(null)
    val read by produceState<OwnProfileRead>(OwnProfileRead.Reading, own) { value = OwnProfileRead.Done(runCatchingUnlessCancelled { own() }.getOrNull()) }
    return read
}

/** The day the plain ones change with: Tehran's, wherever the phone is. */
internal fun hintDay(clock: Clock): Long = clock.now().atZone(Seasons.ZONE).toLocalDate().toEpochDay()

private const val PETS = "pets"
private const val LANGUAGES = "languages"
private const val FOOD = "food"
private const val MONTH = "birth_month"
private const val CITY = "city"
private const val WORK = "job"
private const val FESTIVAL = "festival"
private const val VOICE = "voice"

/** The catalogue's lists of things people like and do. */
private val LIKES = listOf("interests", "sports")

private val BOTH_LIKE = intArrayOf(R.string.hint_both, R.string.hint_both_2)
private val THEY_LIKE = intArrayOf(R.string.hint_theirs, R.string.hint_theirs_2)
private val SAME_CITY = intArrayOf(R.string.hint_city_both, R.string.hint_city_both_2)
private val TELL = intArrayOf(R.string.hint_tell, R.string.hint_tell_2)

private val PLAIN = intArrayOf(
    R.string.hint_plain_1, R.string.hint_plain_2, R.string.hint_plain_3, R.string.hint_plain_4, R.string.hint_plain_5, R.string.hint_plain_6,
    R.string.hint_plain_7, R.string.hint_plain_8, R.string.hint_plain_9, R.string.hint_plain_10, R.string.hint_plain_11, R.string.hint_plain_12,
)

/** Which parts of the lot choose the question and the sentence around it; its lowest part begins the day's plain ones. */
private const val ASK_BITS = 17
private const val FRAME_BITS = 29
private const val LOT_PART = 0xffL

private const val LABEL_MAX = 22
private const val JOB_MAX = 24
private const val JOB_MARKS = " \u200c-،,/&"

/** Every job title the app knows, folded, with the language it is in. */
private val Titles by lazy { AppLanguage.entries.flatMap { language -> JobTitles.titles(language).map { JobTitles.fold(it).trim() to language } } }

/** What is typed as a job and is none, or none to be asked about like this. */
private val NO_WORK = setOf(
    "بیکار", "ندارم", "دنبال کار", "جویای کار", "آزاد", "بازنشسته", "خانه دار", "نظامی", "پلیس", "سابق",
    "unemployed", "none", "looking", "retired", "homemaker", "self employed", "soldier", "police officer", "former", "ex",
    "işsiz", "yok", "emekli", "ev", "serbest", "asker", "polis", "eski",
).mapTo(HashSet()) { JobTitles.fold(it).trim() }
private val STUDENTS = setOf("دانشجو", "student", "öğrenci").mapTo(HashSet()) { JobTitles.fold(it).trim() }

/** How the words of a list's way out begin: "other", "none", and whole sentences about not having or not doing. */
private val WAYS_OUT = listOf("سایر", "هیچ", "ندار", "نمی", "نیست", "نکرد", "غیره", "دیگه", "دوست", "other", "none", "not", "don", "would", "diger", "hic", "yok", "degil", "istem", "iste")

/** «یه سفر بی‌برنامه به…»: what waits for the word after it is left out with it. */
private val WAITING = setOf(
    "و", "به", "از", "با", "تو", "توی", "در", "که", "یا", "برای", "واسه", "یه", "یک", "این", "اون", "آن", "هر", "رو", "را", "تا", "من", "ما", "بی", "بدون", "روی", "کنار", "بعد", "قبل", "مثل",
    "چون", "اگه", "اگر", "ولی", "اما", "یعنی", "فقط", "خیلی", "بین", "سر", "هیچ", "همه", "چند", "دو", "سه", "بهترین", "بزرگ ترین", "اولین", "آخرین",
    "the", "a", "an", "and", "or", "of", "to", "in", "on", "at", "with", "for", "my", "your", "our", "that", "i", "is", "are", "by", "from", "but", "if", "as", "no", "not", "very", "it", "be", "me",
    "ve", "bir", "ile", "de", "da", "için", "ama", "çok", "en", "bu", "o", "ya", "gibi", "her", "ne", "benim", "hiç",
).mapTo(HashSet()) { searchFold(it) }

/** What is written where somebody has nothing to say: an answer of these alone is none to ask about. */
private val NOTHING = setOf(
    "نمی‌دونم", "نمی‌دانم", "هیچی", "هیچ‌کدوم", "ندارم", "نداره", "نیست", "نظری", "ایده‌ای", "چیز", "چیزی", "خاص", "خاصی", "والا", "نه", "آره", "بله", "خوب", "خوبه", "عالی", "بعداً", "فعلاً", "می‌گم", "نمی‌گم",
    "nothing", "none", "idea", "sure", "know", "don't", "don’t", "dont", "yet", "yes", "nope", "later", "idk",
    "bilmiyorum", "hiçbir", "şey", "yok", "hayır", "evet", "sonra",
).mapTo(HashSet(), ::nameKey)

/** What an answer may tell and a first message does not open with. */
private val UNSAID = Regex("(?<!\\p{L})(مرگ|فوت|مرحوم|طلاق|سرطان|بیماری|سوگ|زندان|خودکشی|افسرد\\p{L}*|سکس\\p{L}*|پورن\\p{L}*|sex\\p{L}*|seksi?|porn\\p{L}*|death|died|funeral|divorc\\p{L}*|cancer|depress\\p{L}*|suicid\\p{L}*|olum|vefat|bosan\\p{L}*|kanser|intihar|depres\\p{L}*)(?!\\p{L})")

/** An address, a user name or a number in an answer is not carried on. */
private val ELSEWHERE = Regex("@|https?:|www\\.|\\p{Nd}{4,}")
private val SENTENCE_END = Regex("[.!?؟…؛;:\\n\\r]+")
private val WORD = Regex("\\S+")
private const val BRACKETS = "()[]{}«»\"“”„"
private const val QUOTED = 3
private const val QUOTE_MAX = 28
