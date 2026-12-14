package app.core.feature.card

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.ProfileLinks
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** «لینک‌ها» on a profile from a conversation: each row opens its own address, and nothing else is drawn. */
@RunWith(AndroidJUnit4::class)
class ProfileLinksBlockTest {

    @get:Rule val compose = createComposeRule()

    private val opened = mutableListOf<String>()
    private val uriHandler = object : UriHandler {
        override fun openUri(uri: String) {
            opened += uri
        }
    }

    private fun show(links: ProfileLinks) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalUriHandler provides uriHandler) { ProfileLinksBlock(links) }
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun eachRowOpensItsAddress() {
        show(ProfileLinks(instagram = "sara.k_92", spotify = "playlist:37i9dQZF1DXcBWIGoYBM5M"))
        compose.onNodeWithText("@sara.k_92").performClick()
        compose.onNodeWithText("Playlist").performClick()
        assertEquals(
            listOf("https://instagram.com/sara.k_92", "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"),
            opened,
        )
    }

    @Test
    fun valuesTheServerWouldNotKeepAreNotDrawn() {
        show(ProfileLinks(instagram = "x/../evil", spotify = "track:https://evil.test"))
        compose.onAllNodesWithTag(PROFILE_LINKS_TAG).assertCountEquals(0)
        assertTrue(opened.isEmpty())
    }
}
