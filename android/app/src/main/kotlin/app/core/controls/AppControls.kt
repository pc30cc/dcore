package app.core.controls

import app.core.feature.auth.welcome.IntroPage
import app.core.feature.card.MiddleChoice
import app.core.feature.card.NamePart
import app.core.feature.card.PhotoWords
import app.core.feature.home.HomePart
import app.core.feature.main.MainTab
import app.core.feature.paywall.Benefit
import app.core.feature.settings.BrandPage
import app.core.feature.social.SocialOpens
import app.core.model.ChoiceControl
import app.core.model.Control
import app.core.model.LinksControl
import app.core.model.NumberControl
import app.core.model.OrderControl
import app.core.model.SentencesControl
import app.core.model.SwitchControl
import app.core.ui.theme.Effects

/**
 * Every control this build follows, each read where its place is drawn
 * ([rememberControl]). The server's list is
 * `server/packages/shared/src/controls.ts`; `fixtures/app/controls.json`,
 * written from it, is what `AppControlsTest` holds the two to: a control the
 * panel offers and the app does not follow would be a switch that does
 * nothing.
 */
object AppControls {
    /** The bottom bar. The likes may leave it: Home's own tile leads to them. */
    val TabsOrder = OrderControl("tabs.order", MainTab.entries, keep = MainTab.entries.toSet() - MainTab.LIKES, later = true)

    /** The tab the app opens with; one that is not in the bar gives way to the bar's first. */
    val TabsFirst = ChoiceControl("tabs.first", MainTab.HOME, MainTab.entries - MainTab.SETTINGS, later = true)

    /** How much moves and shines; a phone whose own motion is off, or that is too weak for glass, stays that way. */
    val LookEffects = ChoiceControl("look.effects", Effects.Full, Effects.entries, later = true)

    /** The quiet question for a rating after something good; its row under Help stays. */
    val RatingAsk = SwitchControl("rating.ask", own = true)

    /** The brand's own pages elsewhere, at the foot of Settings. */
    val BrandLinks = LinksControl("brand.links", BrandPage.entries)

    /** What stands between the pass and the like; read through [app.core.feature.card.rememberMiddle], which leaves everyone what they paid for. */
    val DiscoverButtons = ChoiceControl("discover.buttons", MiddleChoice.Message, MiddleChoice.entries, later = true)
    val DiscoverBigMiddle = SwitchControl("discover.big_middle", own = true, later = true)

    /** The way back to the one just passed, in the header. */
    val DiscoverRewind = SwitchControl("discover.rewind", own = true)

    /** The boost in the header. */
    val DiscoverBoost = SwitchControl("discover.boost", own = true)

    /** The line under a name. */
    val CardLine = OrderControl("discover.card_line", NamePart.entries, later = true)

    /** What a card's photos tell, and how many short facts stand on one. */
    val CardFacts = OrderControl("discover.card_facts", PhotoWords.entries, later = true)
    val CardChips = NumberControl("discover.card_chips", own = 3, range = 1..3, later = true)

    /** After how many seconds the name and the buttons leave a video call's picture. */
    val CallVideoButtons = NumberControl("calls.video_buttons_seconds", 4, 3..15)

    /** The short answers of «با یه پیام جواب بده» on a ringing call; none: the app's own three. */
    val CallReplies = SentencesControl("calls.replies")

    /** First words offered where a first message is written, made from the two profiles (`feature/hints`). */
    val Hints = SwitchControl("chat.hints", own = true)

    /** How many of them at once. */
    val HintsCount = NumberControl("chat.hints_count", own = 3, range = 1..3)

    /** A match this old without a word is offered the two best of them once more, and then none. */
    val HintsAgainHours = NumberControl("chat.hints_again_hours", own = 24, range = 6..72)

    /** What is offered where two profiles give nothing to begin with. */
    val HintSentences = SentencesControl("chat.hint_sentences")

    /** What a plan's lines say, first to last; one the plan does not give is never written. */
    val PaidBenefits = OrderControl("paid.benefits", Benefit.entries, later = true)

    /** The pages a phone's first run opens with. */
    val WelcomePages = OrderControl("signup.welcome", IntroPage.entries, later = true)

    /** Whether the questions of sign-up can be passed over, and how many stand ready before one is taken. */
    val AnswersSkip = SwitchControl("signup.answers_skip", own = true)
    val AnswersReady = NumberControl("signup.answers_ready", own = 3, range = 1..5, later = true)

    /** Home under its greeting. A part that is on and has nothing to show is not drawn. */
    val HomeParts = OrderControl("home.parts", HomePart.entries, later = true)

    /** How long each movement of the face check is filmed, in seconds. */
    val FaceSeconds = NumberControl("verify.seconds", own = 4, range = 3..5)

    /** Whether Home offers the face check as the next step, and after how many days again once it was sent away. */
    val FaceHome = SwitchControl("verify.home", own = true)
    val FaceHomeDays = NumberControl("verify.home_days", own = 7, range = 1..60)

    /** What the second mode, «دوستی», opens with; without plans it is the people. */
    val SocialFirst = ChoiceControl("social.first", SocialOpens.Plans, SocialOpens.entries, later = true)

    /** The sentences that can go along with an invitation ticket; none: the app's own three. */
    val InviteWords = SentencesControl("invite.words")

    /** The quiet line that leads to the invitation where Discover has nobody left; never while invites are off. */
    val InviteDeckLine = SwitchControl("invite.deck_line", own = true)

    /** Whether sign-up offers to hide from people one knows, before the first photo. */
    val HideSignUp = SwitchControl("hide.signup", own = true)

    val all: List<Control<*>> = listOf(
        TabsOrder, TabsFirst, LookEffects, RatingAsk, BrandLinks,
        DiscoverButtons, DiscoverBigMiddle, DiscoverRewind, DiscoverBoost, CardLine, CardFacts, CardChips,
        CallVideoButtons, CallReplies,
        Hints, HintsCount, HintsAgainHours, HintSentences,
        PaidBenefits,
        WelcomePages, AnswersSkip, AnswersReady,
        HomeParts, FaceSeconds, FaceHome, FaceHomeDays,
        SocialFirst,
        InviteWords, InviteDeckLine,
        HideSignUp,
    )
}
