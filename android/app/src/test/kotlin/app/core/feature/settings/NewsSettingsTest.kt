package app.core.feature.settings

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import androidx.annotation.StringRes
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.model.NewsMode
import app.core.model.NotificationPrefs
import app.core.push.GoogleReach
import app.core.push.PushChannels
import app.core.push.news.NewsState
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * What the Notifications sheet says of the phone it is on: in one line, first,
 * whether its news comes and how; «Always tell me» where it can be chosen,
 * which says what it means before it is on and is off at once; the step that
 * is left after it; and the guide of a phone that closes apps by itself.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class NewsSettingsTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()
    private var way by mutableStateOf(NewsWay())
    private var blocked by mutableStateOf(false)
    private var prefs by mutableStateOf(NotificationPrefs())

    private fun sheet(first: NewsWay = NewsWay()) {
        way = first
        compose.setContent {
            AppTheme(template = Templates.White) {
                NotificationsSheet(
                    prefs,
                    loaded = true,
                    onDismiss = { calls += "gone" },
                    onOffers = {},
                    blocked = blocked,
                    onAllow = { calls += "phone" },
                    way = way,
                    actions = NewsActions(
                        onAlways = { calls += "always:$it" },
                        onFinish = { calls += "finish" },
                        onGuide = { calls += "guide" },
                    ),
                ) {}
            }
        }
        compose.waitForIdle()
    }

    private fun alone(how: NewsHow = NewsHow.Every(15), services: Boolean = false) = NewsAlone(services, how)

    private val always get() = compose.onNode(isToggleable() and hasText("Always tell me"))

    /** Why nothing comes by itself, as this build says it: Cafe Bazaar's names nobody. */
    private fun said(@StringRes title: Int) = hasText(ApplicationProvider.getApplicationContext<Context>().getString(title))

    @Test
    fun whereGooglesPushesComeNothingElseIsSaid() {
        for (mode in NewsMode.entries) assertNull(newsAlone(GoogleReach.Reaches, NewsState(enabled = true, mode = mode)))
    }

    @Test
    fun withoutGoogleItIsSaidHowTheNewsComes() {
        fun how(state: NewsState) = newsAlone(GoogleReach.NoServices, state)!!.how
        assertEquals(NewsHow.Every(15), how(NewsState(enabled = true, mode = NewsMode.Checks, alwaysOffered = true)))
        assertEquals(NewsHow.Every(60), how(NewsState(enabled = true, mode = NewsMode.Checks, everyMinutes = 60)))
        assertEquals(NewsHow.AtOnce, how(NewsState(enabled = true, mode = NewsMode.Live, always = true, alwaysOffered = true)))
        // Chosen, and closed by the panel since.
        assertEquals(NewsHow.ForNow, how(NewsState(enabled = true, mode = NewsMode.Checks, always = true)))
        assertEquals(NewsHow.OnlyOpen, how(NewsState(mode = NewsMode.None)))
    }

    @Test
    fun servicesThatBringNothingAreNotCalledMissing() {
        assertEquals(false, newsAlone(GoogleReach.NoServices, NewsState())!!.services)
        assertEquals(true, newsAlone(GoogleReach.NoToken, NewsState())!!.services)
    }

    @Test
    fun aPhoneWhereAllIsWellSaysOnlyThat() {
        sheet()
        compose.onNodeWithText("Notifications are on").assertExists()
        compose.onAllNodes(isToggleable()).assertCountEquals(6)
        for (title in listOf(R.string.news_no_google, R.string.news_google_silent)) compose.onAllNodes(said(title)).assertCountEquals(0)
        compose.onAllNodes(hasText("Do notifications come late?")).assertCountEquals(0)
    }

    @Test
    fun withoutGoogleThePaceIsSaid() {
        sheet(NewsWay(alone = alone()))
        compose.onNode(said(R.string.news_no_google) and hasText("We check every 15 minutes.")).assertExists()
        compose.onAllNodes(hasText("Notifications are on")).assertCountEquals(0)
        for ((minutes, line) in listOf(60 to "We check every hour.", 120 to "We check every 2 hours.", 90 to "We check every 90 minutes.")) {
            way = NewsWay(alone = alone(NewsHow.Every(minutes)))
            compose.waitForIdle()
            compose.onNodeWithText(line).assertExists()
        }
        way = NewsWay(alone = alone(NewsHow.AtOnce, services = true))
        compose.waitForIdle()
        compose.onNode(said(R.string.news_google_silent) and hasText("We still tell you right away.")).assertExists()
    }

    @Test
    @Config(qualifiers = "+fa")
    fun inPersian() {
        sheet(NewsWay(alone = alone(), always = false, maker = R.string.phone_guide_xiaomi))
        compose.onNode(said(R.string.news_no_google) and hasText("هر ۱۵ دقیقه نگاه می‌کنیم.")).assertExists()
        compose.onNode(isToggleable() and hasText("همیشه خبرم کن") and hasText("یه اعلان کوچیک همیشه می‌مونه", substring = true)).assertIsOff()
        compose.onNode(hasText("یه تنظیم کوچیک توی گوشی‌های شیائومی درستش می‌کنه.")).performScrollTo().assertExists()
        way = NewsWay(alone = alone(NewsHow.Every(120)))
        compose.waitForIdle()
        compose.onNodeWithText("هر ۲ ساعت نگاه می‌کنیم.").assertExists()
    }

    @Test
    fun theRemedyStandsRightUnderWhatItIsFor() {
        sheet(NewsWay(alone = alone(), always = false))
        val note = compose.onNode(said(R.string.news_no_google)).getBoundsInRoot()
        val matches = compose.onNode(isToggleable() and hasText("New matches")).getBoundsInRoot()
        val row = always.getBoundsInRoot()
        assertTrue("$note $row $matches", row.top >= note.bottom && row.bottom <= matches.top)
        // Where Google's pushes come it is one more choice, after the others.
        way = NewsWay(always = false)
        compose.waitForIdle()
        always.performScrollTo()
        assertTrue(always.getBoundsInRoot().top >= compose.onNode(isToggleable() and hasText("Show names and messages")).getBoundsInRoot().bottom)
    }

    @Test
    fun turnedOnItLeadsToWhatItMeansAndTurnedOffItIsOffAtOnce() {
        sheet(NewsWay(alone = alone(), always = false))
        always.performClick()
        compose.waitForIdle()
        // The sheet goes first; what it means has a sheet of its own.
        assertEquals(listOf("always:true", "gone"), calls)
        calls.clear()
        way = NewsWay(alone = alone(NewsHow.AtOnce), always = true)
        compose.waitForIdle()
        always.assertIsOn()
        always.performClick()
        compose.waitForIdle()
        assertEquals(listOf("always:false"), calls)
    }

    @Test
    fun theStepThatIsLeftStaysUnderTheSwitchUntilItIsDone() {
        val left = hasText("One step left") and hasClickAction()
        sheet(NewsWay(alone = alone(NewsHow.AtOnce), always = true, unfinished = true))
        compose.onNode(left).performClick()
        compose.waitForIdle()
        assertEquals(listOf("finish", "gone"), calls)
        way = way.copy(unfinished = false)
        compose.waitForIdle()
        compose.onAllNodes(left).assertCountEquals(0)
    }

    @Test
    fun whileThePhoneKeepsNotificationsAwayOnlyThatIsSaid() {
        blocked = true
        sheet(NewsWay(alone = alone(NewsHow.OnlyOpen), always = false, maker = R.string.phone_guide_huawei))
        compose.onNode(hasText("Notifications are off on your phone") and hasClickAction()).performClick()
        assertEquals(listOf("phone"), calls)
        compose.onAllNodes(said(R.string.news_no_google)).assertCountEquals(0)
        compose.onAllNodes(hasText("Always tell me")).assertCountEquals(0)
        compose.onAllNodes(hasText("Do notifications come late?")).assertCountEquals(0)
    }

    @Test
    fun aKindThatIsOffOnThePhoneIsNotCalledOn() {
        sheet(NewsWay(off = setOf(PushChannels.MESSAGES, PushChannels.CALLS_ONGOING)))
        val note = hasText("Some notifications are off on your phone") and hasClickAction()
        compose.onNode(note).performClick()
        assertEquals(listOf("phone"), calls)
        compose.onAllNodes(hasText("Notifications are on")).assertCountEquals(0)
        compose.onAllNodes(hasText("Off on your phone")).assertCountEquals(1)
        compose.onNode(isToggleable() and hasText("Messages") and hasText("Off on your phone")).assertIsOn()
        // Nobody misses what they turned off themselves.
        prefs = NotificationPrefs(messages = false)
        compose.waitForIdle()
        compose.onAllNodes(note).assertCountEquals(0)
        compose.onAllNodes(hasText("Off on your phone")).assertCountEquals(0)
        compose.onNodeWithText("Notifications are on").assertExists()
    }

    @Test
    fun withoutGoogleBothAreSaid() {
        sheet(NewsWay(off = setOf(PushChannels.CALLS), alone = alone(), always = false))
        compose.onNodeWithText("Some notifications are off on your phone").assertExists()
        compose.onNodeWithText("We check every 15 minutes.").assertExists()
        always.assertExists()
    }

    @Test
    fun whoTurnedEverythingOffIsNotToldItIsOn() {
        prefs = NotificationPrefs(matches = false, likes = false, messages = false, calls = false)
        sheet()
        compose.onAllNodes(hasText("Notifications are on")).assertCountEquals(0)
        prefs = prefs.copy(calls = true)
        compose.waitForIdle()
        compose.onNodeWithText("Notifications are on").assertExists()
    }

    @Test
    fun whichKindsAreOffIsReadFromThePhone() {
        val phone = ApplicationProvider.getApplicationContext<Context>().getSystemService(NotificationManager::class.java)
        phone.deleteNotificationChannel(PushChannels.LIKES)
        phone.createNotificationChannel(NotificationChannel(PushChannels.LIKES, "Likes", NotificationManager.IMPORTANCE_NONE))
        var off: Set<String>? = null
        compose.setContent { off = channelsOff() }
        compose.waitForIdle()
        assertEquals(setOf(PushChannels.LIKES), off)
    }

    @Test
    fun aPhoneThatClosesAppsHasTheWayToItsGuideLast() {
        sheet(NewsWay(always = true, maker = R.string.phone_guide_samsung))
        val guide = compose.onNode(hasText("Do notifications come late?") and hasText("A small setting on Samsung phones fixes it.") and hasClickAction())
        guide.performScrollTo()
        assertTrue(guide.getBoundsInRoot().top >= always.getBoundsInRoot().bottom)
        guide.performClick()
        compose.waitForIdle()
        assertEquals(listOf("guide", "gone"), calls)
    }

    @Test
    fun whatChangesUnderTheFingerIsSaidAloud() {
        sheet(NewsWay(alone = alone(), always = false))
        compose.onNode(hasText("We check every 15 minutes.") and SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)).assertExists()
    }

    @Test
    fun whatItCostsIsSaidBeforeItIsOn() {
        compose.setContent { AppTheme(template = Templates.White) { AlwaysSheet(onAgree = { calls += "on" }, onDismiss = { calls += "not now" }) } }
        for (fact in listOf("A small, silent notification always stays", "Nobody sees you “online” because of it", "It uses a little more battery")) compose.onNodeWithText(fact).assertExists()
        compose.onNode(hasText("Turn on") and hasClickAction()).performClick()
        compose.waitForIdle()
        assertEquals(listOf("on"), calls)
    }

    @Test
    fun closedByItsCornerItStaysOff() {
        compose.setContent { AppTheme(template = Templates.White) { AlwaysSheet(onAgree = { calls += "on" }, onDismiss = { calls += "not now" }) } }
        compose.onNode(hasContentDescription("Close") and hasClickAction()).performClick()
        compose.waitForIdle()
        assertEquals(listOf("not now"), calls)
    }

    @Test
    fun theGuideCountsItsStepsAndStaysWhileThePhonesPageIsOpen() {
        compose.setContent {
            AppTheme(template = Templates.White) { PhoneGuideSheet(PhoneMaker.Xiaomi, R.string.phone_guide_xiaomi, onOpen = { calls += "open" }, onDismiss = { calls += "gone" }) }
        }
        compose.onNodeWithText("Xiaomi phones sometimes close apps", substring = true).assertExists()
        for ((number, words) in listOf("1" to "Autostart", "2" to "No restrictions", "3" to "lock")) {
            compose.onNode(hasText(number) and hasText(words, substring = true)).assertExists()
        }
        // The words are the phone's own already.
        compose.onAllNodes(hasText("Autostart")).assertCountEquals(0)
        compose.onNode(hasText("Open phone settings") and hasClickAction()).performClick()
        compose.waitForIdle()
        assertEquals(listOf("open"), calls)
    }

    @Test
    @Config(qualifiers = "+fa")
    fun aPhoneThatSpeaksEnglishIsFollowedToo() {
        compose.setContent { AppTheme(template = Templates.White) { PhoneGuideSheet(PhoneMaker.Xiaomi, R.string.phone_guide_xiaomi, onOpen = {}, onDismiss = {}) } }
        compose.onNode(hasText("۱") and hasText("«شروع خودکار»", substring = true) and hasText("Autostart")).assertExists()
        compose.onNode(hasText("۲") and hasText("«بدون محدودیت»", substring = true) and hasText("Battery saver › No restrictions")).assertExists()
    }
}
