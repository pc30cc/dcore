package app.core.controls

import app.core.feature.auth.welcome.IntroPage
import app.core.feature.home.HomePart
import app.core.feature.main.MainTab
import app.core.model.ChoiceControl
import app.core.model.Control
import app.core.model.NumberControl
import app.core.model.OrderControl
import app.core.model.SwitchControl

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

    /** The pages a phone's first run opens with. */
    val WelcomePages = OrderControl("signup.welcome", IntroPage.entries, later = true)

    /** Whether the questions of sign-up can be passed over, and how many stand ready before one is taken. */
    val AnswersSkip = SwitchControl("signup.answers_skip", own = true)
    val AnswersReady = NumberControl("signup.answers_ready", own = 3, range = 1..5, later = true)

    /** Home under its greeting. A part that is on and has nothing to show is not drawn. */
    val HomeParts = OrderControl("home.parts", HomePart.entries, later = true)

    val all: List<Control<*>> = listOf(
        TabsOrder, TabsFirst,
        WelcomePages, AnswersSkip, AnswersReady,
        HomeParts,
    )
}
