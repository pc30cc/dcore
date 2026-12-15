package app.core.feature.social

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.model.PlanStatus
import app.core.model.SocialCard
import app.core.model.SocialConfig
import app.core.model.SocialPlan
import app.core.model.SocialPurpose
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.Duration
import java.time.Instant

/** A plan's title, note or join message refused for contact details says why under that field, until it is edited. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class SocialPlanRefusalTest {

    @get:Rule val compose = createComposeRule()

    private val contact = "Contact details can’t go here: no numbers, e-mails, links or usernames."
    private val social = SocialConfig(enabled = true, purposes = listOf(SocialPurpose(1, "Coffee")), plans = true)
    private var edits = 0

    private fun field(tag: String) = hasSetTextAction() and (hasTestTag(tag) or hasAnyAncestor(hasTestTag(tag)))

    private fun refusedWith(text: String) = SemanticsMatcher.expectValue(SemanticsProperties.Error, text)

    private fun noError() = SemanticsMatcher.keyNotDefined(SemanticsProperties.Error)

    @Test
    fun aRefusedNoteSaysWhyUnderItUntilATextIsEdited() {
        var refused by mutableStateOf<PlanField?>(PlanField.Note)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                NewPlanSheet(
                    social = social,
                    posting = false,
                    inTime = { true },
                    onPost = { _, _, _, _, _ -> },
                    onDismiss = {},
                    refused = refused,
                    onEdit = {
                        edits++
                        refused = null
                    },
                )
            }
        }
        compose.onNode(field(PLAN_NOTE_TAG)).assert(refusedWith(contact))
        compose.onNode(field(PLAN_TITLE_TAG)).assert(noError())
        compose.onNode(field(PLAN_NOTE_TAG)).performTextInput("x")
        compose.onNodeWithText(contact).assertDoesNotExist()
        assertEquals(1, edits)

        refused = PlanField.Title
        compose.onNode(field(PLAN_TITLE_TAG)).assert(refusedWith(contact))
        compose.onNode(field(PLAN_NOTE_TAG)).assert(noError())
    }

    @Test
    fun aRefusedJoinMessageSaysWhyUnderIt() {
        val plan = SocialPlan(
            id = "1",
            host = SocialCard("h1", "Host"),
            purpose = 1,
            title = "Coffee at noon",
            startsAt = Instant.now().plus(Duration.ofDays(1)),
            capacity = 3,
            status = PlanStatus.Open,
        )
        var refused by mutableStateOf(true)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    PlanSheet(
                        plan = plan,
                        labels = mapOf(1 to "Coffee"),
                        busy = false,
                        onAsk = {},
                        onWithdraw = {},
                        onReport = {},
                        onBlock = {},
                        onDismiss = {},
                        refused = refused,
                        onEdit = {
                            edits++
                            refused = false
                        },
                    )
                }
            }
        }
        compose.onNode(field(PLAN_MESSAGE_TAG)).assert(refusedWith(contact))
        compose.onNode(field(PLAN_MESSAGE_TAG)).performTextInput("hi")
        compose.onNode(field(PLAN_MESSAGE_TAG)).assert(noError())
        assertEquals(1, edits)
    }
}
