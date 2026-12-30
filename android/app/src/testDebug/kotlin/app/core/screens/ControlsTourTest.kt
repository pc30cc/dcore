package app.core.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.feature.card.DetailsSource
import app.core.feature.card.LikeTarget
import app.core.feature.card.LocalOwnProfile
import app.core.feature.card.ProfileDetailsDialog
import app.core.feature.card.rememberMiddle
import app.core.feature.deck.DeckActions
import app.core.feature.deck.DeckScreen
import app.core.feature.deck.DeckUiState
import app.core.feature.main.MainTab
import app.core.model.Controls
import app.core.model.Entitlements
import app.core.model.Features
import app.core.model.Id
import app.core.model.PreferencesPatch
import app.core.model.ProfileCard
import app.core.model.Quota
import app.core.model.Quotas
import app.core.model.SwipeAction
import app.core.model.Wallet
import app.core.sync.DeckState
import app.core.sync.DeckStatus
import app.core.ui.components.AppTabBar
import app.core.ui.components.TabItem
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.theme.AppTheme
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The card and the opened profile as the panel can have them: every choice of
 * what stands between the pass and the like, the header with and without the
 * way back and the boost, and other orders of the line and of the words on
 * the photos.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class ControlsTourTest : PictureTour() {

    private var said by mutableStateOf(Controls.Own)
    private var who by mutableStateOf(free)
    private var opened by mutableStateOf(false)
    private var place = ""

    override val part get() = place

    @Test @Config(qualifiers = "+fa") fun discoverPersianLight() = discover()
    @Test @Config(qualifiers = "+fa-night") fun discoverPersianDark() = discover()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp-night") fun discoverPersianSmallPhone() = discover()
    @Test @Config(qualifiers = "+fa", fontScale = 1.5f) fun discoverPersianLargeText() = discover()

    private fun discover() {
        start()
        place = "card"
        say("own")
        for (choice in CHOICES) say(choice, """"discover.buttons":"$choice"""")
        say("same-size", """"discover.big_middle":false""")
        say("same-size-both", """"discover.big_middle":false,"discover.buttons":"pass_message_super_like"""")
        say("no-header", """"discover.rewind":false,"discover.boost":false""")
        // Whoever bought them keeps them, whatever the panel hides from the rest.
        who = payer
        say("payer", """"discover.rewind":false,"discover.boost":false,"discover.buttons":"pass_super_like"""")
        who = free
        say("other-order", """"discover.card_line":{"order":["place","online","job"],"off":["job"]},"discover.card_facts":{"order":["about","answers","facts","interests"],"off":["interests"]}""")
        nextPhoto("other-order-2")
        nextPhoto("other-order-3")
        say("one-fact", """"discover.card_chips":1,"discover.card_facts":{"order":["facts","about","answers","interests"],"off":[]}""")
        place = "page"
        opened = true
        say("own")
        for (choice in CHOICES) say(choice, """"discover.buttons":"$choice"""")
    }

    /** The panel says [controls] (the inside of a JSON object), and the screen is looked at. */
    private fun say(name: String, controls: String = "") {
        said = Controls(Json.parseToJsonElement("{$controls}").jsonObject)
        compose.waitForIdle()
        // Glass over a photo is drawn a frame after it.
        screen()
        write(name)
    }

    private fun nextPhoto(name: String) {
        val next = app.getString(R.string.deck_action_next_photo)
        val card = SemanticsMatcher("the card") { node -> node.config.getOrNull(SemanticsActions.CustomActions).orEmpty().any { it.label == next } }
        val action = compose.onNode(card).fetchSemanticsNode().config[SemanticsActions.CustomActions].first { it.label == next }
        compose.runOnUiThread { action.action() }
        compose.waitForIdle()
        screen()
        write(name)
    }

    private fun start() = show(ProfilePageTourTest.faces) {
        val glass = rememberGlassBackdrop()
        CompositionLocalProvider(LocalControls provides ControlsHere(said, said), LocalOwnProfile provides { ProfilePageTourTest.reader }) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) {
                // Opened anew with every word of the panel, as after some time away.
                key(said) {
                    DeckScreen(
                        DeckUiState(deck = DeckState(cards = listOf(ProfilePageTourTest.someone), status = DeckStatus.Ready, rewindable = "rrewind5kq2a"), entitlements = who),
                        ProfilePageTourTest.catalog,
                        300,
                        Nothing,
                        backdrop = glass,
                    )
                }
                AppTabBar(
                    MainTab.entries.map { TabItem(app.getString(it.label), it.icon, it.selectedIcon) },
                    MainTab.DISCOVER.ordinal,
                    {},
                    Modifier.align(Alignment.BottomCenter),
                    overPhoto = true,
                    backdrop = glass,
                )
                if (opened) {
                    key(said) {
                        ProfileDetailsDialog(
                            card = ProfilePageTourTest.someone,
                            catalog = ProfilePageTourTest.catalog,
                            source = DetailsSource.Deck,
                            onDismiss = {},
                            onPass = {},
                            onLike = {},
                            onSuperlike = {},
                            onLikeItem = {},
                            onMessage = {},
                            superlikesLeft = 1,
                            middle = rememberMiddle(who),
                        )
                    }
                }
            }
        }
    }

    private object Nothing : DeckActions {
        override fun swiped(card: ProfileCard, action: SwipeAction) = Unit
        override fun returnShown(id: String) = Unit
        override fun openDetails(card: ProfileCard) = Unit
        override fun closeDetails() = Unit
        override fun fromDetails(action: SwipeAction) = Unit
        override fun openItemLike(target: LikeTarget) = Unit
        override fun sendItemLike(target: LikeTarget, comment: String) = Unit
        override fun rewind() = Unit
        override fun openFilters() = Unit
        override fun applyFilters(patch: PreferencesPatch) = Unit
        override fun widenDistance() = Unit
        override fun widenAge() = Unit
        override fun boost() = Unit
        override fun wakeUp() = Unit
        override fun retry() = Unit
        override fun dismissSheet() = Unit
        override fun dismissMatch() = Unit
        override fun messageShown(id: Long) = Unit
        override fun openChat(conversationId: Id?) = Unit
        override fun openProfile() = Unit
    }

    private companion object {
        val CHOICES = listOf("pass_super_like", "pass_message_super_like", "pass_like")
        val free = Entitlements(quotas = Quotas(superlikes = Quota(limit = 1, used = 0), dm = Quota(limit = 3, used = 0)))
        val payer = Entitlements(plan = "plus", features = Features(rewind = true), wallet = Wallet(superlike = 5, dm = 30, boost = 2))
    }
}
