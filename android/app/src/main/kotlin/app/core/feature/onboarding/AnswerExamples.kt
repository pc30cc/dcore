package app.core.feature.onboarding

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import app.core.R
import app.core.i18n.brandString
import app.core.i18n.searchFold

/**
 * How somebody could answer a question, to show how little it takes. The
 * catalogue brings its questions alone, so the app tells what one is about
 * by its words, in the three languages: each phrase as it stands, «…» where
 * others may stand between. A question about something else has no example.
 */
internal enum class AnswerExample(@param:StringRes private val text: Int, vararg about: String) {
    Trip(R.string.onboarding_example_trip, "بهترین سفر", "best trip", "güzel seyahat", "iyi seyahat"),
    Day(R.string.onboarding_example_day, "روز خوب", "روز عالی", "good day", "perfect day", "great day", "güzel bir gün", "mükemmel bir gün"),
    LookingFor(R.string.onboarding_example_looking_for, "رابطه…دنبال", "relationship…looking for", "ilişkide ara"),
    Simple(R.string.onboarding_example_simple, "ساده‌ترین چیز", "simplest thing", "en basit şey"),
    Weekend(R.string.onboarding_example_weekend, "آخر هفته", "weekend", "hafta son"),
    FirstDate(R.string.onboarding_example_first_date, "اولین قرار", "first date", "ilk buluşma"),
    Food(R.string.onboarding_example_food, "غذا…خسته نمی", "food…never", "bıkmadığım yemek"),
    BookOrFilm(R.string.onboarding_example_book, "کتاب یا فیلم", "book or film", "kitap ya da film"),
    Unknown(R.string.onboarding_example_unknown, "درباره…نمی‌دان", "درباره…نمی‌دون", "don’t know about me", "don't know about me", "hakkımda bilmediğin"),
    Habit(R.string.onboarding_example_habit, "عادت عجیب", "strangest habit", "tuhaf alışkanlı"),
    Dream(R.string.onboarding_example_dream, "بزرگ‌ترین آرزو", "بزرگترین آرزو", "biggest dream", "büyük hayal"),
    GetAlong(R.string.onboarding_example_get_along, "کنار می‌آ", "کنار میا", "get along if", "anlaşırız"),
    Skill(R.string.onboarding_example_skill, "مهارت…یاد بگیرم", "skill…learn", "öğrenmek…beceri"),
    Advice(R.string.onboarding_example_advice, "بهترین توصیه", "بهترین نصیحت", "best advice", "iyi tavsiye"),
    Friends(R.string.onboarding_example_friends, "دوستانم دوست دارم", "دوستام دوست دارم", "love in my friends", "arkadaşlarımda sevdiğim"),
    Breakfast(R.string.onboarding_example_breakfast, "بهترین صبحونه", "بهترین صبحانه", "best breakfast", "iyi kahvaltı", "güzel kahvaltı"),
    Opinion(R.string.onboarding_example_opinion, "نظر غیرمحبوب", "نظر نامحبوب", "unpopular opinion", "popüler olmayan"),
    Notice(R.string.onboarding_example_notice, "اولین چیز…می‌فهم", "first thing…notice", "ilk fark"),
    ;

    private val phrases = about.map { phrase -> phrase.split('…').map(::searchFold) }

    private fun fits(question: String): Boolean = phrases.any { parts ->
        var from = 0
        parts.all { part ->
            val at = question.indexOf(part, from)
            from = at + part.length
            at >= 0
        }
    }

    /** «مثلاً: …», in the reader's language. */
    @Composable
    fun words(): String = brandString(R.string.onboarding_example, brandString(text))

    companion object {
        fun of(question: String): AnswerExample? = searchFold(question).let { asked -> entries.firstOrNull { it.fits(asked) } }
    }
}
