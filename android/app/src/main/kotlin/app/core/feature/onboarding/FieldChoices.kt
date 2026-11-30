package app.core.feature.onboarding

import app.core.model.FieldDef
import app.core.model.FieldEdit

/*
 * What sign-up and the profile editor share about a catalogue field's
 * answer. The configuration lists only the options on offer: an answer
 * stored before the panel turned an option off keeps it on the server (and
 * its card skips it), so the app never sends that option back (the server
 * takes offered options only) and counts only offered ones against the
 * field's limit.
 */

/** The ids of the options on offer. */
fun FieldDef.offeredOptions(): Set<Int> = options.mapTo(HashSet()) { it.id }

/** How many of [chosen] are options on offer. */
fun FieldDef.offeredCount(chosen: Set<Int>): Int {
    val offered = offeredOptions()
    return chosen.count { it in offered }
}

/** A multiple choice already holds as many offered options as [FieldDef.maxChoices] allows: the others cannot be added. */
fun FieldDef.atChoiceLimit(chosen: Set<Int>): Boolean {
    val max = maxChoices ?: return false
    return kind == "multi" && offeredCount(chosen) >= max
}

/** [answer] keeps to the field's limit (a lower limit set after it was given asks for fewer). */
fun FieldDef.withinLimit(answer: FieldAnswer): Boolean {
    val max = maxChoices ?: return true
    return kind != "multi" || offeredCount(answer.options) <= max
}

/**
 * The edit that saves [answer] for this field (all its values empty clears
 * it), or null when there is nothing the server would take and nothing to
 * clear: a choice that holds only options no longer on offer, which then
 * stays as it is.
 */
fun FieldDef.editFor(answer: FieldAnswer): FieldEdit? = when (kind) {
    "single" -> when (val option = answer.option) {
        null -> FieldEdit(id)
        in offeredOptions() -> FieldEdit(id, option = option)
        else -> null
    }
    "multi" -> {
        val offered = answer.options.filter { it in offeredOptions() }.sorted()
        when {
            answer.options.isEmpty() -> FieldEdit(id)
            offered.isEmpty() -> null
            else -> FieldEdit(id, options = offered)
        }
    }
    "number" -> FieldEdit(id, number = answer.number)
    else -> FieldEdit(id, text = answer.text.trim().takeIf { it.isNotEmpty() })
}
