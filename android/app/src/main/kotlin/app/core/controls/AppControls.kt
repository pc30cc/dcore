package app.core.controls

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

    /** Home under its greeting. A part that is on and has nothing to show is not drawn. */
    val HomeParts = OrderControl("home.parts", HomePart.entries, later = true)

    /** How long each movement of the face check is filmed, in seconds. */
    val FaceSeconds = NumberControl("verify.seconds", own = 4, range = 3..5)

    /** Whether Home offers the face check as the next step, and after how many days again once it was sent away. */
    val FaceHome = SwitchControl("verify.home", own = true)
    val FaceHomeDays = NumberControl("verify.home_days", own = 7, range = 1..60)

    val all: List<Control<*>> = listOf(TabsOrder, TabsFirst, HomeParts, FaceSeconds, FaceHome, FaceHomeDays)
}
