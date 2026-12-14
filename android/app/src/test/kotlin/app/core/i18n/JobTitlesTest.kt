package app.core.i18n

import app.core.feature.profile.EditProfileModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The job titles offered while someone types their job. */
class JobTitlesTest {

    @Test
    fun aShortOrUnknownQuerySuggestsNothing() {
        assertEquals(emptyList<String>(), JobTitles.suggest("e", AppLanguage.EN))
        assertEquals(emptyList<String>(), JobTitles.suggest("   ", AppLanguage.EN))
        assertEquals(emptyList<String>(), JobTitles.suggest("xyzq", AppLanguage.EN))
    }

    @Test
    fun titlesThatBeginWithTheQueryComeFirstThenThoseWithAWordThatDoes() {
        assertEquals(
            listOf("Engineer", "Software Engineer", "Civil Engineer", "Mechanical Engineer", "Electrical Engineer"),
            JobTitles.suggest("eng", AppLanguage.EN),
        )
        assertEquals(listOf("Software Engineer", "Software Developer"), JobTitles.suggest("softw", AppLanguage.EN))
        assertEquals(2, JobTitles.suggest("eng", AppLanguage.EN, limit = 2).size)
    }

    @Test
    fun aTitleTypedExactlyIsNotOfferedAgainButItsLongerFormsAre() {
        val shown = JobTitles.suggest("Engineer", AppLanguage.EN)
        assertFalse("Engineer" in shown)
        assertEquals("Software Engineer", shown.first())
        val persian = JobTitles.suggest("مهندس", AppLanguage.FA)
        assertFalse("مهندس" in persian)
        assertTrue("مهندس عمران" in persian)
    }

    @Test
    fun accentsCapitalsAndTheDotlessIDoNotMatter() {
        assertEquals("Mühendis", JobTitles.suggest("muhendis", AppLanguage.TR).first())
        assertEquals(listOf("Yazılım Mühendisi", "Yazılımcı"), JobTitles.suggest("YAZILIM", AppLanguage.TR))
    }

    @Test
    fun persianIsFoundWithOrWithoutItsJoinerAndInArabicLetters() {
        val programmer = "برنامه‌نویس"
        assertEquals(listOf(programmer), JobTitles.suggest("برنامهنویس", AppLanguage.FA))
        assertEquals(listOf(programmer), JobTitles.suggest("برنامه نو", AppLanguage.FA))
        // An Arabic kaf types the same title as the Persian one; the title it spells comes first.
        assertEquals("کارمند", JobTitles.suggest("كارمند", AppLanguage.FA).first())
    }

    @Test
    fun theListFollowsTheScriptTyped() {
        assertEquals(listOf("Teacher"), JobTitles.suggest("teach", AppLanguage.FA))
        assertEquals(listOf("برنامه‌نویس"), JobTitles.suggest("برنامهنویس", AppLanguage.EN))
        assertEquals(listOf("Öğretmen", "Öğretim Görevlisi"), JobTitles.suggest("ogret", AppLanguage.TR))
    }

    @Test
    fun everyListIsDistinctTrimmedAndFitsTheField() {
        for (language in AppLanguage.entries) {
            val titles = JobTitles.titles(language)
            assertTrue(language.tag, titles.size >= 100)
            assertEquals(language.tag, titles.size, titles.map { JobTitles.fold(it).trim() }.toSet().size)
            for (title in titles) {
                assertEquals(title, title.trim(), title)
                assertTrue(title, title.isNotEmpty() && title.length <= EditProfileModel.JOB_MAX)
            }
        }
    }
}
