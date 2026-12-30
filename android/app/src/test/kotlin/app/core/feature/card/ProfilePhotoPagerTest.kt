package app.core.feature.card

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.model.ItemKind
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * Tapping the full profile's photo pages both ways, however many taps came
 * before: the gesture reads where the pager stands now (it once kept the
 * first photo's index, so after one step forward a tap back did nothing).
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ProfilePhotoPagerTest {

    @get:Rule val compose = createComposeRule()

    private val liked = mutableListOf<LikeTarget>()

    private fun show(neon: Boolean, direction: LayoutDirection, startPhoto: Int = 0) {
        compose.setContent {
            AppTheme(template = Templates.of(if (neon) Templates.NEON else Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false, LocalLayoutDirection provides direction) {
                    Box(Modifier.fillMaxSize()) {
                        ProfileDetails(
                            ScreenTestData.negar,
                            ScreenTestData.catalog,
                            DetailsSource.Deck,
                            onDismiss = {},
                            onPass = {},
                            onLike = {},
                            onSuperlike = null,
                            onLikeItem = { liked += it },
                            startPhoto = startPhoto,
                        )
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private val pager get() = compose.onNodeWithContentDescription("\u2068Negar\u2069’s photos")

    private fun position(): String? =
        pager.fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription)

    /** A tap on the left or right tenth of the photo, halfway down. */
    private fun tap(right: Boolean) {
        pager.performTouchInput { click(Offset(if (right) width * 0.9f else width * 0.1f, height * 0.5f)) }
        compose.waitForIdle()
    }

    private fun pagesBothWays(neon: Boolean, direction: LayoutDirection) {
        show(neon, direction)
        // The end side of the reading direction is "next": the right in LTR, the left in RTL.
        val forward = direction == LayoutDirection.Ltr
        assertEquals("Photo 1 of 4", position())
        tap(right = forward)
        assertEquals("Photo 2 of 4", position())
        tap(right = forward)
        assertEquals("Photo 3 of 4", position())
        tap(right = !forward)
        assertEquals("Photo 2 of 4", position())
        tap(right = forward)
        tap(right = forward)
        assertEquals("Photo 4 of 4", position())
        tap(right = forward)
        assertEquals("after the last photo the first comes round", "Photo 1 of 4", position())
        repeat(3) { tap(right = forward) }
        repeat(3) { tap(right = !forward) }
        assertEquals("Photo 1 of 4", position())
        tap(right = !forward)
        assertEquals("at the first photo a tap back stays", "Photo 1 of 4", position())
    }

    @Test
    fun pagesForwardAndBackOnWhiteLtr() = pagesBothWays(neon = false, direction = LayoutDirection.Ltr)

    @Test
    fun pagesForwardAndBackOnNeonRtl() = pagesBothWays(neon = true, direction = LayoutDirection.Rtl)

    /** A finger drawn across the photo. */
    private fun drag(toRight: Boolean) {
        pager.performTouchInput {
            swipe(Offset(width * (if (toRight) 0.3f else 0.7f), height * 0.5f), Offset(width * (if (toRight) 0.7f else 0.3f), height * 0.5f), 200)
        }
        compose.waitForIdle()
    }

    private fun swipesBothWays(direction: LayoutDirection) {
        show(false, direction)
        val nextIsRight = direction == LayoutDirection.Rtl
        drag(toRight = nextIsRight)
        assertEquals("Photo 2 of 4", position())
        drag(toRight = !nextIsRight)
        assertEquals("Photo 1 of 4", position())
        drag(toRight = !nextIsRight)
        assertEquals("before the first comes the last", "Photo 4 of 4", position())
        drag(toRight = nextIsRight)
        assertEquals("Photo 1 of 4", position())
    }

    @Test
    fun itOpensAtThePhotoTheCardShowed() {
        show(false, LayoutDirection.Rtl, startPhoto = 2)
        assertEquals("Photo 3 of 4", position())
    }

    @Test
    fun aSwipePagesLtr() = swipesBothWays(LayoutDirection.Ltr)

    @Test
    fun aSwipePagesRtl() = swipesBothWays(LayoutDirection.Rtl)

    @Test
    fun aLongPressLikesThePhotoShownNow() {
        show(neon = false, direction = LayoutDirection.Ltr)
        tap(right = true)
        tap(right = true)
        assertEquals("Photo 3 of 4", position())
        pager.performTouchInput { longClick(center) }
        compose.waitForIdle()
        val target = liked.single()
        assertEquals(ItemKind.Photo, target.item.kind)
        assertEquals(2, target.photoIndex)
        assertEquals(ScreenTestData.negar.photos[2].id, target.item.ref)
    }

    /** The words open the profile on the deck's card; here, in the same place, they lead on to it (the badge at their end answers for itself). */
    @Test
    fun aTapOnTheWordsLeadsOnToWhatTheySay() {
        show(neon = false, direction = LayoutDirection.Ltr)
        val name = compose.onNodeWithContentDescription("Negar\u2069, 27", substring = true).fetchSemanticsNode().boundsInRoot
        pager.performTouchInput { click(name.centerLeft + Offset(2f, 0f)) }
        compose.waitForIdle()
        compose.onNodeWithText("Looking for").assertIsDisplayed()
        assertEquals("the photo stays", "Photo 1 of 4", position())
    }
}
