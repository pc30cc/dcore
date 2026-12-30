package app.core.feature.hints

import androidx.annotation.StringRes
import app.core.R
import app.core.i18n.searchFold

/**
 * What people like and do, as far as the app knows a good question about it:
 * the catalogue's interests and sports by the names they start with in its
 * three languages. The panel may rename or add to them; a thing that is not
 * here gets the question that fits anything ([R.string.hint_ask_since]).
 * One of the [asks] is asked, not by everybody the same.
 */
internal enum class Topic(@param:StringRes val asks: IntArray, vararg val names: String) {
    Travel(intArrayOf(R.string.hint_ask_travel, R.string.hint_ask_travel_2), "سفر", "Travel", "Seyahat"),
    Music(intArrayOf(R.string.hint_ask_music, R.string.hint_ask_music_2), "موسیقی", "Music", "Müzik"),
    Films(intArrayOf(R.string.hint_ask_films, R.string.hint_ask_films_2), "فیلم", "سینما", "Films", "Cinema", "Film", "Sinema"),
    Books(intArrayOf(R.string.hint_ask_books, R.string.hint_ask_books_2), "کتاب", "کتاب‌خوانی", "Books", "Reading", "Kitap"),
    Cooking(intArrayOf(R.string.hint_ask_cooking, R.string.hint_ask_cooking_2), "آشپزی", "Cooking", "Yemek yapmak"),
    Photography(intArrayOf(R.string.hint_ask_photos, R.string.hint_ask_photos_2), "عکاسی", "Photography", "Fotoğrafçılık"),
    Art(intArrayOf(R.string.hint_ask_art), "هنر", "Art", "Sanat"),
    Nature(intArrayOf(R.string.hint_ask_nature, R.string.hint_ask_nature_2), "طبیعت", "Nature", "Doğa"),
    Coffee(intArrayOf(R.string.hint_ask_coffee), "قهوه", "Coffee", "Kahve"),
    Games(intArrayOf(R.string.hint_ask_games), "بازی", "Games", "Oyunlar"),
    Tech(intArrayOf(R.string.hint_ask_tech), "تکنولوژی", "Tech", "Teknoloji"),
    Fashion(intArrayOf(R.string.hint_ask_fashion), "مد", "Fashion", "Moda"),
    Dance(intArrayOf(R.string.hint_ask_dance), "رقص", "Dancing", "Dance", "Dans"),
    Theatre(intArrayOf(R.string.hint_ask_theatre), "تئاتر", "Theatre", "Tiyatro"),
    Podcasts(intArrayOf(R.string.hint_ask_podcasts), "پادکست", "Podcasts", "Podcast"),
    Volunteering(intArrayOf(R.string.hint_ask_volunteering), "کار داوطلبانه", "Volunteering", "Gönüllülük"),
    Gardening(intArrayOf(R.string.hint_ask_gardening), "باغبانی", "Gardening", "Bahçecilik"),
    Cars(intArrayOf(R.string.hint_ask_cars), "ماشین", "Cars", "Arabalar"),
    History(intArrayOf(R.string.hint_ask_history), "تاریخ", "History", "Tarih"),
    Tongues(intArrayOf(R.string.hint_ask_tongues), "یادگیری زبان", "Learning languages", "Dil öğrenmek"),
    Poetry(intArrayOf(R.string.hint_ask_poetry, R.string.hint_ask_poetry_2), "شعر", "Poetry", "Şiir"),
    BoardGames(intArrayOf(R.string.hint_ask_board_games), "بازی‌های رومیزی", "Board games", "Kutu oyunları"),
    Concerts(intArrayOf(R.string.hint_ask_concerts), "کنسرت", "Concerts", "Konserler"),
    Museums(intArrayOf(R.string.hint_ask_museums), "موزه", "Museums", "Müzeler"),
    Camping(intArrayOf(R.string.hint_ask_camping), "کمپینگ", "Camping", "Kamp"),
    Meditation(intArrayOf(R.string.hint_ask_meditation), "مدیتیشن", "Meditation", "Meditasyon"),
    Writing(intArrayOf(R.string.hint_ask_writing), "نویسندگی", "Writing", "Yazmak"),
    Design(intArrayOf(R.string.hint_ask_design), "طراحی", "Design", "Tasarım"),
    Animals(intArrayOf(R.string.hint_ask_animals), "حیوانات", "Animals", "Hayvanlar"),
    Startups(intArrayOf(R.string.hint_ask_startups), "استارتاپ", "Startups", "Girişimcilik"),

    Football(intArrayOf(R.string.hint_ask_football, R.string.hint_ask_play), "فوتبال", "Football", "Futbol"),
    Volleyball(intArrayOf(R.string.hint_ask_play), "والیبال", "Volleyball", "Voleybol"),
    Basketball(intArrayOf(R.string.hint_ask_play), "بسکتبال", "Basketball", "Basketbol"),
    Swimming(intArrayOf(R.string.hint_ask_swimming), "شنا", "Swimming", "Yüzme"),
    Running(intArrayOf(R.string.hint_ask_hour), "دویدن", "Running", "Koşu"),
    Gym(intArrayOf(R.string.hint_ask_hour), "بدنسازی", "Gym", "Spor salonu"),
    Yoga(intArrayOf(R.string.hint_ask_yoga), "یوگا", "Yoga"),
    Hiking(intArrayOf(R.string.hint_ask_trail), "طبیعت‌گردی", "Hiking", "Doğa yürüyüşü"),
    Mountains(intArrayOf(R.string.hint_ask_mountain), "کوهنوردی", "کوه", "Mountaineering", "Dağcılık"),
    Cycling(intArrayOf(R.string.hint_ask_cycling), "دوچرخه‌سواری", "Cycling", "Bisiklet"),
    Tennis(intArrayOf(R.string.hint_ask_play), "تنیس", "Tennis", "Tenis"),
    MartialArts(intArrayOf(R.string.hint_ask_martial), "هنرهای رزمی", "Martial arts", "Dövüş sanatları"),
    Skiing(intArrayOf(R.string.hint_ask_skiing), "اسکی", "Skiing", "Kayak"),
    ;

    companion object {
        private val named = entries.flatMap { topic -> topic.names.map { nameKey(it) to topic } }.toMap()

        fun of(label: String): Topic? = named[nameKey(label)]

        /** What nobody brings up on a day of mourning. */
        val lively: Set<Topic> = setOf(Dance, Concerts)
    }
}

/**
 * The catalogue's kitchens. [kitchen]: the name says whose food it is and
 * needs the word for it («غذای ایرانی»); the others are food by themselves.
 * One the panel adds is passed over: whether it is a kitchen or a dish
 * cannot be told from its name.
 */
internal enum class Dish(@param:StringRes val ask: Int, val kitchen: Boolean, vararg val names: String) {
    Persian(R.string.hint_ask_food_persian, true, "ایرانی", "Persian", "İran mutfağı"),
    Turkish(R.string.hint_ask_food_turkish, true, "ترکی", "Turkish", "Türk mutfağı"),
    Italian(R.string.hint_ask_food_italian, true, "ایتالیایی", "Italian", "İtalyan mutfağı"),
    Asian(R.string.hint_ask_food_asian, true, "آسیایی", "Asian", "Uzak Doğu"),
    FastFood(R.string.hint_ask_food_fast, false, "فست‌فود", "Fast food"),
    Vegetarian(R.string.hint_ask_favourite, true, "گیاهی", "Vegetarian", "Vejetaryen"),
    Seafood(R.string.hint_ask_food_sea, false, "غذای دریایی", "Seafood", "Deniz ürünleri"),
    Sweets(R.string.hint_ask_food_sweet, false, "شیرینی و دسر", "Sweets", "Tatlılar"),
    ;

    companion object {
        private val named = entries.flatMap { dish -> dish.names.map { nameKey(it) to dish } }.toMap()

        fun of(label: String): Dish? = named[nameKey(label)]
    }
}

/**
 * What a written answer answers, where its question is one of the
 * catalogue's own: the question back then fits it. Any other question gets
 * one of the two that fit everything.
 */
internal enum class Answered(@param:StringRes val ask: Int, vararg val questions: String) {
    Trip(R.string.hint_tell_trip, "بهترین سفر", "best trip", "güzel seyahat"),
    Day(R.string.hint_tell_day, "روز خوب", "آخر هفته‌ی ایده‌آل", "آخر هفته ایده‌آل", "good day", "ideal weekend", "güzel bir gün", "ideal hafta sonu"),
    Date(R.string.hint_tell_date, "قرار ایده‌آل", "ideal first date", "ideal ilk buluşma"),
    Food(R.string.hint_tell_food, "غذایی که هیچ‌وقت", "food i never", "bıkmadığım yemek"),
    Book(R.string.hint_tell_book, "کتاب یا فیلم", "book or film", "kitap ya da film"),
    Habit(R.string.hint_ask_since, "عادت عجیب", "strangest habit", "tuhaf alışkanl"),
    Dream(R.string.hint_tell_dream, "بزرگ‌ترین آرزو", "biggest dream", "büyük hayal"),
    Skill(R.string.hint_tell_skill, "مهارتی که", "skill i", "bir beceri"),
    Advice(R.string.hint_tell_advice, "بهترین توصیه", "best advice", "iyi tavsiye"),
    ;

    companion object {
        fun of(question: String): Answered? = nameKey(question).let { key -> entries.firstOrNull { it.questions.any { said -> nameKey(said) in key } } }
    }
}

/** Animals people live with. A pet the panel adds under another name may be no animal at all («ندارم»), so it is not said to be at home. */
private val Animals = setOf(
    "سگ", "گربه", "پرنده", "ماهی", "خرگوش", "همستر", "طوطی", "لاک‌پشت",
    "Dog", "Cat", "Bird", "Fish", "Rabbit", "Hamster", "Parrot", "Turtle",
    "Köpek", "Kedi", "Kuş", "Balık", "Tavşan", "Papağan", "Kaplumbağa",
).mapTo(HashSet(), ::nameKey)

internal fun isAnimal(label: String): Boolean = nameKey(label) in Animals

/** The months by their Persian names, and what the catalogue calls them in the other languages: the sign. */
private val Months = setOf(
    "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند",
    "Aries", "Taurus", "Gemini", "Cancer", "Leo", "Virgo", "Libra", "Scorpio", "Sagittarius", "Capricorn", "Aquarius", "Pisces",
    "Koç", "Boğa", "İkizler", "Yengeç", "Aslan", "Başak", "Terazi", "Akrep", "Yay", "Oğlak", "Kova", "Balık",
).mapTo(HashSet(), ::nameKey)

internal fun isMonth(label: String): Boolean = nameKey(label) in Months

/** Languages nearly everybody here has on their profile: no common ground, and nothing to ask about. */
private val EverybodysLanguages = setOf("فارسی", "Persian", "Farsça", "انگلیسی", "English", "İngilizce").mapTo(HashSet(), ::nameKey)

internal fun isEverybodysLanguage(label: String): Boolean = nameKey(label) in EverybodysLanguages

/** [name] however it is typed: its half spaces, spaces, accents and capitals do not count. */
internal fun nameKey(name: String): String = searchFold(name, joiner = "").replace(" ", "")
