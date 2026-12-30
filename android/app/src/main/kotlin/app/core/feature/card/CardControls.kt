package app.core.feature.card

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.i18n.brandString
import app.core.model.Entitlements
import app.core.model.PlanKey
import app.core.model.WireEnum
import app.core.ui.components.DeckAction
import app.core.ui.components.DeckMiddle

/** What stands between the pass and the like, on the card and on the opened profile, from left to right ([AppControls.DiscoverButtons]). */
enum class MiddleChoice(override val wire: String, internal val actions: List<DeckAction>) : WireEnum {
    Message("pass_message_like", listOf(DeckAction.Message)),
    SuperLike("pass_super_like", listOf(DeckAction.SuperLike)),

    /** The super like stands beside the like: a finger that slips there means nearly the same. */
    Both("pass_message_super_like", listOf(DeckAction.Message, DeckAction.SuperLike)),
    None("pass_like", emptyList()),
}

/** What the line under a name says ([AppControls.CardLine]). */
enum class NamePart(override val wire: String) : WireEnum {
    Online("online"),
    Job("job"),
    Place("place"),
}

/** What the photos of a card tell about the person, one thing on each ([AppControls.CardFacts]). */
enum class PhotoWords(override val wire: String) : WireEnum {
    /** What they look for, their height, what the two have in common. */
    Facts("facts"),
    About("about"),
    Answers("answers"),
    Interests("interests"),
}

/** What stands between the pass and the like for this account. */
@Composable
fun rememberMiddle(entitlements: Entitlements?): DeckMiddle = rememberMiddle(ownsMessages = entitlements?.ownsMessages() == true)

/**
 * What stands between the pass and the like. Whoever has first messages of
 * their own ([ownsMessages]) keeps their button whatever the panel says: they
 * have paid for it.
 */
@Composable
fun rememberMiddle(ownsMessages: Boolean): DeckMiddle {
    val chosen = rememberControl(AppControls.DiscoverButtons)
    val larger = rememberControl(AppControls.DiscoverBigMiddle)
    return remember(chosen, larger, ownsMessages) {
        val actions = chosen.actions
        DeckMiddle(if (ownsMessages && DeckAction.Message !in actions) listOf(DeckAction.Message) + actions else actions, larger)
    }
}

/** Whether this account has the message's button; where it has not, the app offers it none to buy. */
@Composable
fun messagesOffered(entitlements: Entitlements?): Boolean = DeckAction.Message in rememberMiddle(entitlements).actions

/** First messages this account paid for: in its wallet, or with its plan. The few a free account gets each day are not its own to miss. */
internal fun Entitlements.ownsMessages(): Boolean =
    wallet.dm > 0 || (PlanKey.isPaid(plan) && quotas.dm?.let { it.unlimited || it.limit > 0 } == true)

/** The super like with how many are [left], where they are counted («سوپرلایک. ۳ تا سوپرلایک داری»). */
@Composable
internal fun superlikeSpoken(left: Int?, number: (Int) -> String): String {
    val name = brandString(R.string.deck_action_superlike)
    return if (left == null) name else "$name. ${brandString(R.string.deck_superlikes_left, number(left))}"
}
