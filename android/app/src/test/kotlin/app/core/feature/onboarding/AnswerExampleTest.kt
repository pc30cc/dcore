package app.core.feature.onboarding

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Every question the server starts a catalogue with has the example of its own subject, in each language; a question about something else has none. */
class AnswerExampleTest {
    @Test
    fun everyQuestionTheServerBringsHasItsExample() {
        for ((example, questions) in STARTERS) for (question in questions) assertEquals(question, example, AnswerExample.of(question))
    }

    @Test
    fun aQuestionAboutSomethingElseHasNone() {
        for (question in listOf("بدترین سفری که رفتم…", "غذایی که اصلاً دوست ندارم…", "My worst trip…", "A food I can’t stand…", "En kötü seyahatim…", "", "…")) {
            assertNull(question, AnswerExample.of(question))
        }
    }

    private companion object {
        val STARTERS = mapOf(
            AnswerExample.Trip to listOf("بهترین سفر من…", "My best trip…", "En güzel seyahatim…"),
            AnswerExample.Day to listOf("یک روز خوب برای من یعنی…", "A good day for me is…", "Benim için güzel bir gün…"),
            AnswerExample.LookingFor to listOf("در یک رابطه دنبال این هستم…", "In a relationship I’m looking for…", "Bir ilişkide aradığım şey…"),
            AnswerExample.Simple to listOf("ساده‌ترین چیزی که خوشحالم می‌کند…", "The simplest thing that makes me happy…", "Beni mutlu eden en basit şey…"),
            AnswerExample.Weekend to listOf("آخر هفته‌ی ایده‌آل من…", "My ideal weekend…", "İdeal hafta sonum…"),
            AnswerExample.FirstDate to listOf("اولین قرار ایده‌آل من…", "My ideal first date…", "İdeal ilk buluşmam…"),
            AnswerExample.Food to listOf("غذایی که هیچ‌وقت از آن خسته نمی‌شوم…", "A food I never get tired of…", "Asla bıkmadığım yemek…"),
            AnswerExample.BookOrFilm to listOf("کتاب یا فیلمی که رویم اثر گذاشت…", "A book or film that stayed with me…", "Beni etkileyen bir kitap ya da film…"),
            AnswerExample.Unknown to listOf("چیزی که درباره‌ی من نمی‌دانی…", "Something you don’t know about me…", "Hakkımda bilmediğin bir şey…"),
            AnswerExample.Habit to listOf("عادت عجیب من…", "My strangest habit…", "En tuhaf alışkanlığım…"),
            AnswerExample.Dream to listOf("بزرگ‌ترین آرزوی من…", "My biggest dream…", "En büyük hayalim…"),
            AnswerExample.GetAlong to listOf("با هم کنار می‌آییم اگر…", "We’ll get along if…", "Anlaşırız, eğer…"),
            AnswerExample.Skill to listOf("مهارتی که دوست دارم یاد بگیرم…", "A skill I’d love to learn…", "Öğrenmek istediğim bir beceri…"),
            AnswerExample.Advice to listOf("بهترین توصیه‌ای که شنیده‌ام…", "The best advice I’ve had…", "Aldığım en iyi tavsiye…"),
            AnswerExample.Friends to listOf("چیزی که در دوستانم دوست دارم…", "What I love in my friends…", "Arkadaşlarımda sevdiğim şey…"),
        )
    }
}
