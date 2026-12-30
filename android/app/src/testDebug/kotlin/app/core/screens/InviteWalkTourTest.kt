package app.core.screens

import android.app.LocaleManager
import android.os.LocaleList
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextReplacement
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.LocalAppGraph
import app.core.R
import app.core.appGraph
import app.core.brand.AppBrand
import app.core.feature.referral.CARD_TAG
import app.core.feature.referral.CLAIM_TAG
import app.core.i18n.LocalAppName
import app.core.media.startPictureProvider
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.push.OpenTarget
import app.core.ui.nav.AppNavHost
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The invitation inside the whole app, to be looked at: the card on Home, the page it opens, a friend's code in Settings with what it answers, and both while the Super Admin closes invites. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-xhdpi")
class InviteWalkTourTest : PictureTour() {

    override val part = "walk-"

    @Test fun light() = walk()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-night-xhdpi", fontScale = 1.5f) fun smallDarkLargeText() = walk()

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    private fun walk() {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("fa")
        app.startPictureProvider()
        val graph = app.appGraph
        val sample = graph.api as SampleApi
        runBlocking { graph.referrals.clear() }
        graph.config.start()
        show(emptyMap()) {
            val config by graph.config.config.collectAsStateWithLifecycle()
            CompositionLocalProvider(LocalAppGraph provides graph, LocalAppName provides AppBrand.appName) {
                Surface(Modifier.fillMaxSize()) { config?.let { AppNavHost(it) } }
            }
        }
        fun invites(open: Boolean) = runBlocking {
            sample.setInvites(open)
            graph.config.refresh()
        }
        waitFor(R.string.tab_home)
        compose.runOnUiThread { graph.push.links.open(OpenTarget.Profile) }
        waitForTag(CARD_TAG)
        compose.onNodeWithTag(CARD_TAG).performScrollTo()
        write("home")
        compose.onNodeWithTag(CARD_TAG).performSemanticsAction(SemanticsActions.OnClick)
        waitFor(R.string.invite_share)
        write("page")
        invites(open = false)
        waitFor(R.string.invite_closed)
        write("page-closed")
        invites(open = true)
        waitFor(R.string.invite_share)
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        waitFor(R.string.settings_title)
        press(R.string.settings_title)
        waitFor(R.string.invite_code_label)
        compose.onNode(named(R.string.invite_code_label)).performScrollTo()
        write("settings")
        press(R.string.invite_code_label)
        waitForTag(CLAIM_TAG)
        write("sheet")
        answer("K7M2Q9TX", R.string.invite_code_self)
        write("sheet-own")
        answer("ABCDEFGH", R.string.invite_code_unknown)
        write("sheet-unknown")
        // Closed on the server, which this phone has not heard yet.
        runBlocking { sample.setInvites(false) }
        answer("H4WJ8NRB", R.string.invite_code_closed)
        write("sheet-closed")
        runBlocking { sample.setInvites(true) }
        answer("H4WJ8NRB", R.string.invite_claimed)
        write("sheet-saved")
    }

    private fun answer(code: String, @StringRes words: Int) {
        compose.onNodeWithTag(CLAIM_TAG).performTextReplacement(code)
        press(R.string.invite_code_apply)
        waitFor(words)
    }

    private fun named(@StringRes id: Int) = (hasText(app.getString(id)) or hasContentDescription(app.getString(id))) and hasClickAction()

    private fun press(@StringRes id: Int) {
        compose.onNode(named(id)).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
    }

    private fun waitFor(@StringRes id: Int) = compose.waitUntil(30_000) {
        compose.onAllNodes(hasText(app.getString(id)) or hasContentDescription(app.getString(id))).fetchSemanticsNodes().isNotEmpty()
    }

    private fun waitForTag(tag: String) = compose.waitUntil(30_000) { compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isNotEmpty() }
}
