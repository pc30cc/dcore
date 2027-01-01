package app.core.feature.verify

import androidx.activity.ComponentActivity
import androidx.annotation.StringRes
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.feature.home.HomeActions
import app.core.feature.home.HomeScreen
import app.core.feature.profile.OwnProfileUi
import app.core.model.Intention
import app.core.model.Me
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The face check on Home: one step among the others, sent away with its cross, and the badge's empty place after the name. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class FaceOnHomeTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val calls = mutableListOf<String>()
    private var face by mutableStateOf<FaceOffer?>(FaceOffer.Try)
    private var on by mutableStateOf(true)
    private var me by mutableStateOf(me())

    private fun me(completeness: Int = 80, verified: Boolean = false, about: String? = "Hi") = Me(
        id = ME,
        profile = OwnProfile(
            id = ME,
            name = "Arash",
            age = 25,
            verified = verified,
            about = about,
            intention = Intention.Serious,
            // Two approved ones: nothing about waiting stands above the step.
            photos = listOf("8101", "8102").mapIndexed { i, id -> OwnPhoto(id, i, PhotoStatus.Approved, url = "https://media.example.com/p/$id/1/640.webp") },
            completeness = completeness,
        ),
    )

    private fun show() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                HomeScreen(
                    own = OwnProfileUi(loading = false, me = me),
                    entitlements = null,
                    planNames = emptyMap(),
                    actions = HomeActions(
                        onEdit = { calls += "edit" },
                        onPreview = { calls += "preview" },
                        onPlan = {},
                        onMessages = {},
                        onBoost = {},
                        onSuperlikes = {},
                        onFace = { calls += "face" }.takeIf { on },
                        onFaceLater = {
                            calls += "later"
                            face = null
                        },
                    ),
                    face = face,
                )
            }
        }
        compose.waitForIdle()
    }

    private fun str(@StringRes id: Int) = compose.activity.getString(id)

    private fun there(@StringRes id: Int) = compose.onAllNodes(hasText(str(id)) or hasContentDescription(str(id))).fetchSemanticsNodes().isNotEmpty()

    private fun top(@StringRes id: Int): Float = compose.onAllNodes(hasText(str(id)), useUnmergedTree = true).fetchSemanticsNodes().first().positionInRoot.y

    /** Where the first thing under the strip begins. */
    private fun below(): Float = top(R.string.home_likes)

    private fun press(@StringRes id: Int) {
        compose.onNode((hasText(str(id)) or hasContentDescription(str(id))) and hasClickAction()).performScrollTo().performClick()
        compose.waitForIdle()
    }

    @Test
    fun itLeadsToThePageAndSentAwayTheStepBehindItStandsThere() {
        show()
        assertFalse("one step at a time", there(R.string.me_step_photo))
        press(R.string.verify_title)
        press(R.string.verify_home_later)
        assertEquals(listOf("face", "later"), calls)
        assertFalse(there(R.string.verify_title))
        assertTrue(there(R.string.me_step_photo))
    }

    @Test
    fun withNothingBehindItTheStripFoldsUp() {
        me = me(completeness = 100)
        show()
        press(R.string.verify_home_later)
        assertEquals(listOf("later"), calls)
        assertFalse(there(R.string.verify_title))
    }

    @Test
    fun whileThePhonesOwnMarksAreReadTheStripKeepsItsPlace() {
        me = me(completeness = 100)
        face = FaceOffer.Soon
        show()
        assertFalse(there(R.string.verify_title))
        val before = below()
        face = FaceOffer.Try
        compose.waitForIdle()
        assertTrue(there(R.string.verify_title))
        assertEquals("nothing under it moved", before, below())
    }

    @Test
    fun aYesThatComesWhileThePageIsLookedAtUnfolds() {
        me = me(completeness = 100, verified = true)
        face = null
        show()
        val before = below()
        compose.mainClock.autoAdvance = false
        face = FaceOffer.Yes
        val way = List(60) {
            compose.mainClock.advanceTimeByFrame()
            compose.waitForIdle()
            below() - before
        }
        val whole = way.last()
        assertTrue("it takes its place, $whole", whole >= 68f)
        assertTrue("and not at once: ${way.distinct()}", way.any { it > 1f && it < whole - 1f })
    }

    @Test
    fun whatIsThereWithThePageJustStandsThere() {
        me = me(completeness = 100, verified = true)
        face = FaceOffer.Yes
        // The parts rise into the page one after the other; how far they stand from each other is what counts.
        val room = { below() - top(R.string.verify_home_yes) }
        compose.mainClock.autoAdvance = false
        show()
        val first = room()
        compose.mainClock.advanceTimeBy(1_000)
        assertEquals("whole from the first frame", room(), first)
    }

    @Test
    fun whatFillsThePageComesFirst() {
        me = me(about = null)
        show()
        assertTrue(there(R.string.me_step_about))
        assertFalse(there(R.string.verify_title))
    }

    @Test
    fun aYesComesBeforeEverythingAndCannotBeSentAway() {
        me = me(about = null, verified = true)
        face = FaceOffer.Yes
        show()
        assertFalse(there(R.string.verify_home_later))
        assertFalse(there(R.string.me_step_about))
        press(R.string.verify_yes_title)
        assertEquals(listOf("face"), calls)
    }

    @Test
    fun theEmptyPlaceOfTheBadgeLeadsToItWhileThereIsOneToGet() {
        face = null
        show()
        press(R.string.verify_badge_get)
        assertEquals(listOf("face"), calls)
        me = me(verified = true)
        compose.waitForIdle()
        assertFalse("they wear it", there(R.string.verify_badge_get))
        me = me()
        on = false
        compose.waitForIdle()
        assertFalse("the face check is off", there(R.string.verify_badge_get))
    }

    private companion object {
        const val ME = "me00000000000"
    }
}
