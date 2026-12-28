package app.core.template

import app.core.model.UiConfig
import app.core.ui.theme.Templates

/**
 * Which template is drawn, from the person's stored choice and the admin's
 * `config.ui`:
 * 1. [SYSTEM]: the phone's dark mode picks [DARK] or [LIGHT], while this
 *    build ships both and `ui` offers both;
 * 2. the choice, when it is a template this build ships and `ui` offers it;
 * 3. otherwise `ui`'s default, when this build ships it;
 * 4. otherwise `neon`.
 *
 * A choice stays stored when it stops being offered (rule 2 skips it until
 * it is offered again), and a person on [DEFAULT] follows every later
 * change of the default without an update. Without a `ui` (nothing received
 * yet, or a server older than templates) the app's own default applies
 * ([UiConfig.Default], the white one).
 */
object TemplateRule {
    /** The stored choice that means "the admin's default". */
    const val DEFAULT: String = "default"

    /** The stored choice that follows the phone's dark mode. */
    const val SYSTEM: String = "system"

    /** The templates [SYSTEM] draws in the phone's dark and light modes. */
    const val DARK: String = Templates.NEON
    const val LIGHT: String = Templates.WHITE

    /** What [effective] falls back to when nothing else applies. */
    const val FALLBACK: String = Templates.NEON

    /** A template id as the server sends it (ids this build does not ship included). */
    private val ID = Regex("^[a-z][a-z0-9_]{0,31}$")

    fun effective(choice: String, ui: UiConfig?, shipped: List<String> = Templates.ids, night: Boolean = false): String {
        val config = ui ?: UiConfig.Default
        if (choice == SYSTEM && followsPhone(config.templates, shipped)) return if (night) DARK else LIGHT
        if (choice != DEFAULT && choice in shipped && choice in config.templates) return choice
        if (config.defaultTemplate in shipped) return config.defaultTemplate
        return FALLBACK
    }

    /** Whether [SYSTEM] can follow the phone: both of its templates shipped and [offered]. */
    fun followsPhone(offered: List<String>, shipped: List<String> = Templates.ids): Boolean =
        DARK in shipped && LIGHT in shipped && DARK in offered && LIGHT in offered

    /** Whether [choice] may be picked on this phone and sent: [DEFAULT], [SYSTEM] or a template this build ships. */
    fun isChoice(choice: String, shipped: List<String> = Templates.ids): Boolean = choice == DEFAULT || choice == SYSTEM || choice in shipped

    /** Whether [choice] is a well-formed stored choice: [DEFAULT], [SYSTEM] or any template id (one a newer build ships included). */
    fun isWireChoice(choice: String): Boolean = choice == DEFAULT || ID.matches(choice)
}
