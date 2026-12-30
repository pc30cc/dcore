package app.core.feature.match

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.card.LocalOwnProfile
import app.core.feature.card.ORIGIN_KEY
import app.core.feature.card.chipSections
import app.core.feature.card.intentionLabel
import app.core.feature.card.isolate
import app.core.feature.card.sharedOptions
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.Intention
import app.core.model.OwnProfile
import app.core.model.ProfileCard

/** What two people have in common, the most telling first. */
internal sealed interface Shared {
    /** Both chose these on their profiles (one or two of them, in the catalogue's words). */
    data class Likes(val things: List<String>) : Shared

    /** Both are from there. */
    data class SameOrigin(val name: String) : Shared

    data class SameCity(val name: String) : Shared

    data class SameGoal(val goal: Intention) : Shared
}

/**
 * One true line about [their] and the reader («هر دوتون کوهنوردی رو دوست
 * دارین»), from the profile this phone keeps; null when they share nothing
 * worth saying, or where the reader's profile is not known.
 */
@Composable
fun sharedLine(their: ProfileCard): String? {
    val own = LocalOwnProfile.current ?: return null
    val mine by produceState<OwnProfile?>(null, their.id, own) { value = runCatchingUnlessCancelled { own() }.getOrNull() }
    val config by LocalAppGraph.current.config.config.collectAsStateWithLifecycle()
    val catalog = config?.catalog ?: return null
    return mine?.let { shared(it, their, catalog) }?.let { sharedText(it, catalog) }
}

/** The strongest thing [mine] and [their] have in common, or null. */
internal fun shared(mine: OwnProfile, their: ProfileCard, catalog: Catalog): Shared? {
    if (mine.id == their.id) return null
    val chosen = mine.fields.associate { it.fieldId to it.options.orEmpty().toSet() }
    val keys = catalog.fields.associate { it.id to it.key }
    val sections = chipSections(their, catalog)
    for (key in LIKED) {
        val section = sections.firstOrNull { keys[it.fieldId] == key } ?: continue
        val both = sharedOptions(section, chosen)
        val things = section.options.filter { it.id in both }.map { it.label }
        if (things.isNotEmpty()) return Shared.Likes(things.take(MAX_THINGS))
    }
    val origin = catalog.fields.firstOrNull { it.key == ORIGIN_KEY && !it.isPrivate }?.id
    val from = their.fields.firstOrNull { it.fieldId == origin && it.placeCode != null }
    if (from != null && mine.fields.any { it.fieldId == origin && it.placeCode == from.placeCode }) return Shared.SameOrigin(from.place.orEmpty())
    val city = their.city?.takeIf { it.id == mine.city?.id && it.name.isNotBlank() && !their.traveling && !mine.traveling }
    if (city != null) return Shared.SameCity(city.name)
    return their.intention?.takeIf { it == mine.intention && it in GOALS }?.let(Shared::SameGoal)
}

@Composable
private fun sharedText(shared: Shared, catalog: Catalog): String? = when (shared) {
    is Shared.Likes -> when (shared.things.size) {
        1 -> brandString(R.string.match_shared_like, isolate(shared.things[0]))
        else -> brandString(R.string.match_shared_like_two, isolate(shared.things[0]), isolate(shared.things[1]))
    }
    is Shared.SameOrigin -> brandString(R.string.match_shared_origin, isolate(shared.name))
    is Shared.SameCity -> brandString(R.string.match_shared_city, isolate(shared.name))
    is Shared.SameGoal -> intentionLabel(shared.goal, catalog)?.let { brandString(R.string.match_shared_goal, isolate(it)) }
}

/**
 * The catalogue's fields whose answers are things a person likes, the
 * warmest first. Its other lists say something else («هیچ‌کدوم», «ندارم», a
 * language everybody here speaks) and would read wrong in the sentence.
 */
private val LIKED = listOf("interests", "food")

/** A goal worth sharing: "not sure yet" is not one. */
private val GOALS = setOf(Intention.Serious, Intention.Marriage, Intention.Friendship)
private const val MAX_THINGS = 2
