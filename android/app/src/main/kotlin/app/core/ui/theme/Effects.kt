package app.core.ui.theme

import app.core.model.WireEnum

/** How much of the app moves and shines ([app.core.controls.AppControls.LookEffects]). */
enum class Effects(override val wire: String) : WireEnum {
    /** All of it, as far as the phone can. */
    Full("full"),

    /** As on a weak phone: plain glass, and nothing that drifts by itself. */
    Light("light"),

    /** The same, and every longer motion cut to a short fade, as where the phone's own animations are off. */
    Still("still"),
}
