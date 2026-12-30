package app.core.feature.announce

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.swipeLeft
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.Announcement
import app.core.model.AnnouncementKind
import app.core.model.AnnouncementLink
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * An announcement as it is drawn: a banner opens its link with a tap and is
 * closed by its button or by sweeping it away (a short pull lets it spring
 * back), one that may not be closed stays; a dialog's action first, and
 * «الان نه» only when the action leads somewhere.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class AnnouncementViewsTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private val item = Announcement(
        id = 7,
        kind = AnnouncementKind.Banner,
        title = "Finish your profile",
        body = "Fuller profiles are seen more often.",
        action = "Edit profile",
        link = AnnouncementLink("profile_edit"),
    )

    private fun banner(closable: Boolean = true) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                AnnouncementBanner(item, onOpen = { calls += "open" }, onClose = if (closable) ({ calls += "close" }) else null)
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun aTapOpensAndTheButtonCloses() {
        banner()
        compose.onAllNodes(hasText("Edit profile")).assertCountEquals(1)
        compose.onNodeWithTag(BANNER_TAG).performSemanticsAction(SemanticsActions.OnClick)
        compose.onNodeWithTag(CLOSE_TAG).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf("open", "close"), calls)
    }

    @Test
    fun sweptAwayItCloses() {
        banner()
        compose.onNodeWithTag(BANNER_TAG).performTouchInput { swipeLeft() }
        compose.waitForIdle()
        assertEquals(listOf("close"), calls)
    }

    @Test
    fun aShortPullLetsItSpringBack() {
        banner()
        val before = compose.onNodeWithTag(BANNER_TAG).fetchSemanticsNode().positionInRoot
        compose.onNodeWithTag(BANNER_TAG).performTouchInput { swipe(center, center.copy(x = center.x - width * 0.2f), durationMillis = 900) }
        compose.waitForIdle()
        assertEquals(emptyList<String>(), calls)
        assertEquals(before, compose.onNodeWithTag(BANNER_TAG).fetchSemanticsNode().positionInRoot)
    }

    @Test
    fun oneThatStaysHasNoWayToCloseItAndAPullIsNoTap() {
        banner(closable = false)
        compose.onAllNodes(hasTestTag(CLOSE_TAG)).assertCountEquals(0)
        compose.onNodeWithTag(BANNER_TAG).performTouchInput { swipeLeft() }
        compose.waitForIdle()
        assertEquals(emptyList<String>(), calls)
    }

    @Test
    fun aDialogThatLeadsSomewhereCanWait() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                AnnouncementDialog(item, hasLink = true, onAction = { calls += "action" }, onDismiss = { calls += "later" })
            }
        }
        compose.waitForIdle()
        compose.onNode(hasText("Not now")).performSemanticsAction(SemanticsActions.OnClick)
        compose.onNode(hasText("Edit profile")).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf("later", "action"), calls)
    }

    @Test
    fun aDialogWithoutALinkHasOneButton() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                AnnouncementDialog(item.copy(action = null, link = null), hasLink = false, onAction = { calls += "action" }, onDismiss = {})
            }
        }
        compose.waitForIdle()
        compose.onAllNodes(hasText("Not now")).assertCountEquals(0)
        compose.onNode(hasText("OK")).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf("action"), calls)
    }
}
