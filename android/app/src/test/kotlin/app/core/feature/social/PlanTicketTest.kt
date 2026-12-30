package app.core.feature.social

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.chat.ChatClockText
import app.core.feature.chat.rememberChatClock
import app.core.media.LocalRemoteImages
import app.core.model.City
import app.core.model.Distance
import app.core.model.PlanRequestStatus
import app.core.model.PlanStatus
import app.core.model.SocialCard
import app.core.model.SocialPlan
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.LocalDate
import java.time.ZoneId

/**
 * A ticket is one thing for TalkBack: one sentence that says all it shows,
 * where it stands in words too, and one tap that opens it.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "en-w411dp-h891dp")
class PlanTicketTest {

    @get:Rule val compose = createComposeRule()

    private val today: LocalDate = LocalDate.of(2026, 12, 23)
    private val zone = ZoneId.systemDefault()

    private val hike = SocialPlan(
        id = "1",
        host = SocialCard("h", "Sara", 30),
        purpose = 1,
        title = "Friday hike",
        startsAt = today.plusDays(1).atTime(7, 0).atZone(zone).toInstant(),
        city = City(1, "Tehran"),
        distance = Distance(4),
        capacity = 4,
        going = 1,
        status = PlanStatus.Open,
    )

    private var plan by mutableStateOf(hike)
    private var opened = 0
    private lateinit var clock: ChatClockText

    private fun show() = compose.setContent {
        AppTheme(template = Templates.of(Templates.WHITE)) {
            clock = rememberChatClock()
            CompositionLocalProvider(LocalRemoteImages provides false) {
                PlanTicket(plan, "Sport", clock, today, Modifier.fillMaxWidth().testTag("ticket"), onOpen = { opened++ })
            }
        }
    }

    /** What TalkBack says of [plan], without the marks that keep names apart in the other direction. */
    private fun said(plan: SocialPlan): String {
        this.plan = plan
        compose.waitForIdle()
        val node = compose.onNodeWithTag("ticket").fetchSemanticsNode()
        assertEquals("one thing, with nothing to read inside it", 0, node.children.size)
        return node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty().single().filter { it != '\u2068' && it != '\u2069' }
    }

    @Test
    fun itIsReadAsOneSentence() {
        show()
        assertEquals("Friday hike. Sport. Tomorrow, at ${clock.time(hike.startsAt)}. 4 km, Tehran. Host: Sara, 30. 1 of 4 going", said(hike))
    }

    @Test
    fun whereItStandsIsSaidInWords() {
        show()
        fun word(plan: SocialPlan) = said(plan).split(". ")[1]
        assertEquals("Full", word(hike.copy(status = PlanStatus.Full, going = 4)))
        assertEquals("You said you’d come", word(hike.copy(myRequest = PlanRequestStatus.Pending)))
        assertEquals("You’re going", word(hike.copy(myRequest = PlanRequestStatus.Accepted)))
        // Their own places are theirs even when it is full now.
        assertEquals("You’re going", word(hike.copy(status = PlanStatus.Full, going = 4, myRequest = PlanRequestStatus.Accepted)))
        assertEquals("Not this time", word(hike.copy(myRequest = PlanRequestStatus.Declined)))
        assertEquals("Cancelled", word(hike.copy(status = PlanStatus.Cancelled, myRequest = PlanRequestStatus.Accepted)))
        // Called off, nobody is going any more.
        assertEquals(false, "going" in said(hike.copy(status = PlanStatus.Cancelled)))
    }

    @Test
    fun aHostHearsHowManyAreWaiting() {
        show()
        val own = said(hike.copy(mine = true, pending = 2))
        assertEquals(true, own.endsWith("You’re hosting. 1 of 4 going. 2 people want to come"))
        assertEquals(false, "Host:" in own)
    }

    @Test
    fun aTapAnywhereOpensIt() {
        show()
        compose.onNodeWithTag("ticket").performClick()
        assertEquals(1, opened)
        assertEquals("See plan: Friday hike", compose.onNodeWithTag("ticket").fetchSemanticsNode().config[SemanticsActions.OnClick].label?.filter { it != '\u2068' && it != '\u2069' })
    }
}
