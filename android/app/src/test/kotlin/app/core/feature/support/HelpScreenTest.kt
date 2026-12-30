package app.core.feature.support

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLinkStyles
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.HelpArticle
import app.core.model.HelpDocument
import app.core.model.HelpTopic
import app.core.model.HelpTopicKind
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * «سؤال‌های رایج»: the questions under their topics, an answer opened by its
 * question, a few to start with once there are many, the search on the
 * phone, the way to write to the team at the end (also with nothing to
 * show), and a failed read with its retry.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class HelpScreenTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private val document = HelpDocument(
        v = 3,
        topics = listOf(
            HelpTopic(
                HelpTopicKind.Account,
                listOf(HelpArticle(1, "How do I delete my account?", "Settings → Account → Delete account.")),
            ),
            HelpTopic(
                HelpTopicKind.Safety,
                listOf(
                    HelpArticle(2, "What happens when I report someone?", "Our team reviews every report."),
                    HelpArticle(3, "How do I block someone?", "Open their profile and choose Block."),
                ),
            ),
            // A topic this build does not know, and one with nothing in it.
            HelpTopic(HelpTopicKind.Unknown, listOf(HelpArticle(4, "Something new?", "An answer."))),
            HelpTopic(HelpTopicKind.Privacy, emptyList()),
        ),
    )

    private fun show(state: HelpState) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                HelpScreen(state, onBack = {}, onRetry = { calls += "retry" }, onContact = { calls += "contact" })
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun aQuestionOpensToItsAnswer() {
        show(HelpState(document = document))
        compose.onAllNodes(hasText("Account")).assertCountEquals(1)
        compose.onAllNodes(hasText("Safety")).assertCountEquals(1)
        compose.onAllNodes(hasText("Other")).assertCountEquals(1)
        compose.onAllNodes(hasText("Privacy")).assertCountEquals(0)
        compose.onAllNodes(hasText("Our team reviews every report.")).assertCountEquals(0)
        compose.onNode(hasText("What happens when I report someone?")).performClick()
        compose.onAllNodes(hasText("Our team reviews every report.")).assertCountEquals(1)
        compose.onNode(hasText("What happens when I report someone?")).performClick()
        compose.onAllNodes(hasText("Our team reviews every report.")).assertCountEquals(0)
        compose.onNode(hasText("Contact us")).performClick()
        assertEquals(listOf("contact"), calls)
    }

    /** [count] topics with two questions each, numbered through. */
    private fun long(count: Int) = HelpDocument(
        v = 1,
        topics = HelpTopicKind.entries.take(count).mapIndexed { i, kind ->
            HelpTopic(kind, listOf(HelpArticle(i * 2 + 1, "First of $i?", "Answer $i."), HelpArticle(i * 2 + 2, "Second of $i?", "More $i.")))
        },
    )

    @Test
    fun aLongDocumentStartsWithTheFirstOfEachTopic() {
        assertEquals(emptyList<String>(), long(3).starts().map { it.second.question })
        assertEquals(listOf("First of 0?", "First of 1?", "First of 2?", "First of 3?"), long(4).starts().map { it.second.question })
        assertEquals("never more than five", 5, long(7).starts().size)
        // A topic with nothing in it has nothing to start with.
        assertEquals(4, long(4).copy(topics = long(4).topics + HelpTopic(HelpTopicKind.Unknown, emptyList())).starts().size)
    }

    @Test
    fun aQuestionToStartWithOpensItsAnswerInASheet() {
        show(HelpState(document = long(4)))
        compose.onAllNodes(hasText("Answer 0.")).assertCountEquals(0)
        compose.onAllNodes(hasText("First of 0?") and hasTestTag(HELP_START_TAG)).assertCountEquals(1)
        compose.onNode(hasText("First of 0?") and hasTestTag(HELP_START_TAG)).performClick()
        compose.waitForIdle()
        compose.onAllNodes(hasText("Answer 0.")).assertCountEquals(1)
    }

    @Test
    fun theSearchKeepsWhatHoldsEveryWord() {
        show(HelpState(document = document))
        compose.onNode(hasSetTextAction()).performTextInput("block PROFILE")
        compose.waitForIdle()
        compose.onAllNodes(hasText("How do I block someone?")).assertCountEquals(1)
        compose.onAllNodes(hasText("What happens when I report someone?")).assertCountEquals(0)
        compose.onAllNodes(hasText("Account")).assertCountEquals(0)
        // The only one left opens by itself.
        compose.onAllNodes(hasText("Open their profile and choose Block.")).assertCountEquals(1)
    }

    @Test
    fun nothingFoundSaysSoAndStillOffersToWrite() {
        show(HelpState(document = document))
        compose.onNode(hasSetTextAction()).performTextInput("refund")
        compose.waitForIdle()
        compose.onAllNodes(hasText("No questions match", substring = true)).assertCountEquals(1)
        compose.onAllNodes(hasText("Didn’t find your answer?")).assertCountEquals(1)
    }

    @Test
    fun anEmptyDocumentOffersOnlyToWrite() {
        show(HelpState(document = HelpDocument(v = 1)))
        compose.onAllNodes(hasSetTextAction()).assertCountEquals(0)
        compose.onAllNodes(hasText("Contact us")).assertCountEquals(1)
    }

    @Test
    fun aFailedReadOffersARetry() {
        show(HelpState(failed = true, offline = true))
        compose.onAllNodes(hasText("Try again")).assertCountEquals(1)
        compose.onNode(hasText("Try again")).performClick()
        assertEquals(listOf("retry"), calls)
    }

    @Test
    fun persianLettersMatchWhicheverFormTheyAreTypedIn() {
        val persian = HelpDocument(
            topics = listOf(HelpTopic(HelpTopicKind.Safety, listOf(HelpArticle(9, "چطور کسی رو مسدود کنم؟", "پروفایلش رو باز کن.")))),
        )
        // Arabic kaf and yeh, and a ZWNJ the question does not have.
        assertEquals(1, persian.matching("كسي").size)
        assertEquals(1, persian.matching("پروفایل‌ش").size)
        assertEquals(0, persian.matching("گزارش").size)
    }

    @Test
    fun turkishCapitalsAndAccentsMatchHowEverTheyAreTyped() {
        val turkish = HelpDocument(
            topics = listOf(HelpTopic(HelpTopicKind.Safety, listOf(HelpArticle(8, "Şikâyet ne olur?", "İnceledikten sonra size bildiririz.")))),
        )
        assertEquals(1, turkish.matching("inceled").size)
        assertEquals(1, turkish.matching("INCELED").size)
        assertEquals(1, turkish.matching("sikayet").size)
        assertEquals(0, turkish.matching("engelle").size)
    }

    @Test
    fun twoTopicsThisBuildDoesNotKnowBothShow() {
        show(
            HelpState(
                document = HelpDocument(
                    v = 4,
                    topics = listOf(
                        HelpTopic(HelpTopicKind.Unknown, listOf(HelpArticle(5, "First new question?", "One."))),
                        HelpTopic(HelpTopicKind.Unknown, listOf(HelpArticle(6, "Second new question?", "Two."))),
                    ),
                ),
            ),
        )
        compose.onAllNodes(hasText("First new question?")).assertCountEquals(1)
        compose.onAllNodes(hasText("Second new question?")).assertCountEquals(1)
    }

    @Test
    fun anAddressInAnAnswerIsALinkWithoutItsFullStop() {
        val text = linked("More: https://example.com/help. Or write to us.", TextLinkStyles())
        val links = text.getLinkAnnotations(0, text.length)
        assertEquals(1, links.size)
        assertEquals("https://example.com/help", (links.single().item as LinkAnnotation.Url).url)
        assertEquals("More: https://example.com/help. Or write to us.", text.text)
    }
}
