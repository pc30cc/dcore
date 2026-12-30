package app.core.feature.home

import app.core.model.WireEnum

/** What Home has under its greeting, in its own order; the panel may order them another way and leave some out ([app.core.controls.AppControls.HomeParts]). */
enum class HomePart(override val wire: String) : WireEnum {
    /** The festival or the quiet day it is. */
    Season("season"),

    /** The account's own photo, with its name and the way to the editor. */
    Poster("poster"),

    /** The one thing the profile still lacks. */
    NextStep("next_step"),

    /** Who likes and who viewed the account. */
    Interests("interests"),

    /** The day's ghazal. */
    Poem("poem"),

    /** People to meet. */
    Shelf("shelf"),

    /** What a plan or a pack brings. */
    Store("store"),
    Invite("invite"),
}
