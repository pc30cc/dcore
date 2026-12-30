package app.core.feature.card

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.model.Controls
import app.core.model.Entitlements
import app.core.model.Quota
import app.core.model.Quotas
import app.core.model.Wallet
import app.core.ui.components.DeckAction
import app.core.ui.components.DeckMiddle
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** What stands between the pass and the like: the panel's word, and the message's button always with whoever paid for messages. */
@RunWith(AndroidJUnit4::class)
class CardControlsTest {

    @get:Rule val compose = createComposeRule()

    private var opened by mutableIntStateOf(0)
    private var said = Controls.Own
    private var who by mutableStateOf<Entitlements?>(null)
    private lateinit var middle: DeckMiddle
    private var offered = false

    /** The deck as [who] opens it while the panel says this. */
    private fun open(who: Entitlements?, vararg says: Pair<String, JsonElement>): List<DeckAction> {
        said = Controls(JsonObject(mapOf(*says)))
        this.who = who
        if (opened++ == 0) {
            compose.setContent {
                key(opened) {
                    CompositionLocalProvider(LocalControls provides ControlsHere(said)) {
                        middle = rememberMiddle(this.who)
                        offered = messagesOffered(this.who)
                    }
                }
            }
        }
        compose.waitForIdle()
        return middle.actions
    }

    private fun buttons(choice: String) = "discover.buttons" to JsonPrimitive(choice)

    private val free = Entitlements(quotas = Quotas(dm = Quota(limit = 3, used = 0)))
    private val bought = Entitlements(wallet = Wallet(dm = 4))
    private val paid = Entitlements(plan = "plus", quotas = Quotas(dm = Quota(limit = 10, used = 10)))
    private val endless = Entitlements(plan = "premium", quotas = Quotas(dm = Quota(limit = -1)))

    @Test
    fun theMessageStandsInTheMiddleAndIsTheLargestUntilThePanelSaysOtherwise() {
        assertEquals(listOf(DeckAction.Message), open(null))
        assertTrue(middle.larger && offered)
        open(null, "discover.big_middle" to JsonPrimitive(false))
        assertFalse(middle.larger)
        // A choice of a panel newer than the app is as if nothing was said.
        assertEquals(listOf(DeckAction.Message), open(null, buttons("pass_wave_like")))
    }

    @Test
    fun thePanelPutsTheSuperLikeThereOrBothOrNothing() {
        assertEquals(listOf(DeckAction.SuperLike), open(free, buttons("pass_super_like")))
        assertFalse("no button, nothing to sell", offered)
        assertEquals(listOf(DeckAction.Message, DeckAction.SuperLike), open(free, buttons("pass_message_super_like")))
        assertTrue(offered)
        assertEquals(emptyList<DeckAction>(), open(free, buttons("pass_like")))
        assertFalse(offered)
    }

    @Test
    fun whoeverPaidForMessagesKeepsTheirButton() {
        for (who in listOf(bought, paid, endless)) {
            assertEquals(listOf(DeckAction.Message, DeckAction.SuperLike), open(who, buttons("pass_super_like")))
            assertEquals(listOf(DeckAction.Message), open(who, buttons("pass_like")))
            assertTrue(offered)
            // Once, where it stands already.
            assertEquals(listOf(DeckAction.Message, DeckAction.SuperLike), open(who, buttons("pass_message_super_like")))
            assertEquals(listOf(DeckAction.Message), open(who, buttons("pass_message_like")))
        }
    }

    /** Bought while the deck is open: the button is there at once, not after the next visit. */
    @Test
    fun aPackBoughtNowBringsTheButtonBackNow() {
        assertEquals(emptyList<DeckAction>(), open(free, buttons("pass_like")))
        compose.runOnUiThread { who = bought }
        compose.waitForIdle()
        assertEquals(listOf(DeckAction.Message), middle.actions)
    }
}
