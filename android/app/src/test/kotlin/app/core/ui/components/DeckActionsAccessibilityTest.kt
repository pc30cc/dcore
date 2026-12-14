package app.core.ui.components

import android.content.Context
import android.view.View
import android.view.accessibility.AccessibilityManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

/**
 * The deck's five buttons as an accessibility service gets them: each one
 * clickable Button that says its own word, with nothing under it. The like
 * and super like once came as a clickable node with no word, their word and
 * their role on two children (the glow under them made Compose split them).
 */
@RunWith(AndroidJUnit4::class)
class DeckActionsAccessibilityTest {

    @get:Rule val compose = createComposeRule()

    private val context = ApplicationProvider.getApplicationContext<Context>()
    private lateinit var view: View

    private fun show(template: String) {
        val manager = context.getSystemService(AccessibilityManager::class.java)
        shadowOf(manager).setEnabled(true)
        shadowOf(manager).setTouchExplorationEnabled(true)
        compose.setContent {
            view = LocalView.current
            AppTheme(template = Templates.of(template)) {
                DeckActions(onRewind = {}, onPass = {}, onSuperLike = {}, onLike = {}, onBoost = {})
            }
        }
        compose.waitForIdle()
    }

    private fun eachButtonIsOneLabelledButton(template: String) {
        show(template)
        // The view's own provider, as a service reads it (ViewCompat's wrapper builds no nodes).
        val provider = view.accessibilityNodeProvider
        assertNotNull("the compose view has a node provider", provider)
        for (id in listOf(R.string.ui_rewind, R.string.ui_pass, R.string.ui_super_like, R.string.ui_like, R.string.ui_boost)) {
            val label = context.getString(id)
            val node = compose.onNode(hasContentDescription(label) and hasClickAction(), useUnmergedTree = true).fetchSemanticsNode()
            val info = provider!!.createAccessibilityNodeInfo(node.id)
            assertNotNull(label, info)
            assertEquals("$template: what $label says", label, info!!.contentDescription?.toString())
            assertTrue("$template: $label is clickable", info.isClickable)
            assertEquals("$template: $label is a button", "android.widget.Button", info.className?.toString())
            assertEquals("$template: nothing under $label", 0, info.childCount)
        }
    }

    @Test
    fun onNeonEachDeckButtonIsOneLabelledButton() = eachButtonIsOneLabelledButton(Templates.NEON)

    @Test
    fun onWhiteEachDeckButtonIsOneLabelledButton() = eachButtonIsOneLabelledButton(Templates.WHITE)
}
