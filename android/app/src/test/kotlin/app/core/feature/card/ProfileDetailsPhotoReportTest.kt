package app.core.feature.card

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performCustomAccessibilityActionWithLabel
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.model.Photo
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * «گزارش این عکس» in the profile's «بیشتر»: offered over the photos, for the
 * photo shown when «بیشتر» was opened; not from the app bar once the photos
 * have scrolled away, nor without a handler.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ProfileDetailsPhotoReportTest {

    @get:Rule val compose = createComposeRule()

    private val reported = mutableListOf<String>()

    private fun show(photoReport: Boolean = true) {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ProfileDetails(
                        ScreenTestData.negar,
                        ScreenTestData.catalog,
                        DetailsSource.Deck,
                        onDismiss = {},
                        onPass = {},
                        onLike = {},
                        onSuperlike = null,
                        onLikeItem = {},
                        onReport = { reported += "profile" },
                        onBlock = {},
                        onReportPhoto = if (photoReport) { photo: Photo -> reported += "photo:${photo.id}" } else null,
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun thePhotoShownIsTheOneReported() {
        show()
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report this photo").onLast().performClick()
        compose.waitForIdle()
        // The second photo, paged to before «بیشتر» was opened.
        compose.onNode(hasStateDescription("Photo 1 of 4")).performCustomAccessibilityActionWithLabel("Next photo")
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report this photo").onLast().performClick()
        // Asked for once the sheet has gone.
        compose.waitForIdle()
        assertEquals(listOf("photo:9001", "photo:9002"), reported)
    }

    @Test
    fun fromTheAppBarOnlyTheProfileIsReported() {
        show()
        compose.onNode(hasScrollAction()).performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 3000f) }
        compose.waitForIdle()
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report \u2068Negar\u2069").onLast().assertIsDisplayed()
        compose.onNodeWithText("Report this photo").assertDoesNotExist()
    }

    @Test
    fun withoutAHandlerThereIsNoPhotoReport() {
        show(photoReport = false)
        compose.onNodeWithContentDescription("More").performClick()
        compose.onAllNodesWithText("Report \u2068Negar\u2069").onLast().assertIsDisplayed()
        compose.onNodeWithText("Report this photo").assertDoesNotExist()
    }
}
