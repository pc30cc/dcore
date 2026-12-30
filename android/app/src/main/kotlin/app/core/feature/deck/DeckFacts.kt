package app.core.feature.deck

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.vector.ImageVector
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.card.LocalDistanceUnit
import app.core.feature.card.LocalOwnProfile
import app.core.feature.card.PhotoWords
import app.core.feature.card.ProfileSection
import app.core.feature.card.chipSections
import app.core.feature.card.heightFact
import app.core.feature.card.intentionLabel
import app.core.feature.card.sharedOptions
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.FieldDef
import app.core.model.Intention
import app.core.model.OwnProfile
import app.core.model.ProfileCard
import app.core.ui.icons.AppIcons

/**
 * What one photo of a card tells about the person, under their name: one
 * thing at a time and another on each photo, so that looking through the
 * photos is getting to know someone.
 */
@Immutable
sealed interface CardFact {
    /** A few short things in one row: what they look for, their height, what the two have in common. */
    data class Short(val chips: List<FactChip>) : CardFact

    /** The start of «درباره‌ی من». */
    data class About(val text: String) : CardFact

    /** One question and its answer, as a quote. */
    data class Answer(val question: String?, val text: String) : CardFact

    /** What they are into, under the catalogue's own [label]; the reader's own choices among them come first. */
    data class Interests(val label: String, val options: List<Interest>) : CardFact
}

/** One interest of [CardFact.Interests]; [shared] when the reader chose it too. */
@Immutable
data class Interest(val label: String, val shared: Boolean)

/** One short thing on a glass chip. In a row too narrow for all of them the highest [rank] goes first. */
@Immutable
data class FactChip(val icon: ImageVector, val text: String, val rank: Int, val tone: FactTone = FactTone.Plain)

/** What a chip's colour says: nothing, «هر دو» (violet), or a super like (gold). */
enum class FactTone { Plain, Shared, Gold }

/** What a card's facts are told with: the catalogue's words, and the reader's own answers for what the two have in common. */
@Immutable
data class FactSource(val catalog: Catalog = Catalog(), val own: OwnProfile? = null)

/** The [FactSource] of the reader who is signed in: their own profile is the copy on the phone, asked for with every new [card] on top until there is one. */
@Composable
internal fun rememberFactSource(catalog: Catalog, card: String? = null): FactSource {
    val load = LocalOwnProfile.current
    var own by remember(load) { mutableStateOf<OwnProfile?>(null) }
    LaunchedEffect(load, card) { if (own == null) own = load?.invoke() }
    return remember(catalog, own) { FactSource(catalog, own) }
}

/** The facts of [card], in the order its photos tell them. */
@Composable
internal fun rememberCardFacts(card: ProfileCard, source: FactSource, number: (Int) -> String): List<CardFact> {
    val catalog = source.catalog
    val shared = remember(card, source) { sharedChoice(card, source) }
    val height = heightOf(card, catalog)
    val chips = buildList {
        if (card.superliked) add(FactChip(AppIcons.Star, brandString(R.string.deck_superliked_you), rank = 0, tone = FactTone.Gold))
        intentionLabel(card.intention, catalog)?.let { add(FactChip(intentionIcon(card.intention), it, rank = 1)) }
        if (height != null) add(FactChip(AppIcons.Height, heightFact(height, LocalDistanceUnit.current, number), rank = 3))
        if (shared != null) add(FactChip(DeckIcons.Common, brandString(R.string.deck_fact_both, shared), rank = 2, tone = FactTone.Shared))
    }
    val order = rememberControl(AppControls.CardFacts)
    val most = rememberControl(AppControls.CardChips)
    return remember(card, source, chips, order, most) { cardFacts(card, source, chips, order, most) }
}

/**
 * The facts in the panel's [order] ([AppControls.CardFacts]): the short ones
 * ([chips], at most [most] of them), «درباره‌ی من», an answer, what they are
 * into; the rest of the answers come last. A card without one of them goes
 * on to the next, so no photo before the last fact is left without a word.
 *
 * A super like is said on the first photo whatever the order: the one who
 * sent it paid for being seen.
 */
internal fun cardFacts(card: ProfileCard, source: FactSource, chips: List<FactChip>, order: List<PhotoWords> = AppControls.CardFacts.own, most: Int = AppControls.CardChips.own): List<CardFact> = buildList {
    val gold = if (order.firstOrNull() == PhotoWords.Facts) emptyList() else chips.filter { it.tone == FactTone.Gold }
    if (gold.isNotEmpty()) add(CardFact.Short(gold))
    val questions = source.catalog.prompts.associate { it.id to it.text }
    val answers = card.prompts.mapNotNull { prompt -> oneLine(prompt.answer)?.let { CardFact.Answer(questions[prompt.promptId], it) } }
    for (words in order) {
        when (words) {
            PhotoWords.Facts -> (chips - gold.toSet()).best(most).takeIf { it.isNotEmpty() }?.let { add(CardFact.Short(it)) }
            PhotoWords.About -> oneLine(card.about)?.let { add(CardFact.About(it)) }
            PhotoWords.Answers -> answers.firstOrNull()?.let(::add)
            PhotoWords.Interests -> interests(card, source)?.let(::add)
        }
    }
    if (PhotoWords.Answers in order) addAll(answers.drop(1))
}

/** The [most] of these that say most, in the order they stand. */
private fun List<FactChip>.best(most: Int): List<FactChip> {
    val kept = sortedBy { it.rank }.take(most).toSet()
    return filter { it in kept }
}

/** The fact in words, for TalkBack. */
internal fun CardFact.spoken(separator: String): String = when (this) {
    is CardFact.Short -> chips.joinToString(separator) { it.text }
    is CardFact.About -> text
    is CardFact.Answer -> listOfNotNull(question, text).joinToString(separator)
    is CardFact.Interests -> "$label: " + options.joinToString(separator) { it.label }
}

/**
 * One thing both chose in the same multiple-choice field, or null: from what
 * people talk about first ([TALKED_ABOUT]). Languages never count: almost
 * everyone here shares one. Of several, the card's own id picks which, so
 * a row of cards does not say the same thing.
 */
internal fun sharedChoice(card: ProfileCard, source: FactSource): String? {
    val mine = ownChoices(card, source) ?: return null
    for ((_, section) in talkedAbout(card, source.catalog)) {
        val both = sharedOptions(section, mine)
        val shared = section.options.filter { it.id in both }
        if (shared.isNotEmpty()) return shared[Math.floorMod(card.id.hashCode(), shared.size)].label
    }
    return null
}

private fun interests(card: ProfileCard, source: FactSource): CardFact.Interests? {
    val section = talkedAbout(card, source.catalog).firstOrNull()?.second ?: return null
    val both = ownChoices(card, source)?.let { sharedOptions(section, it) }.orEmpty()
    return CardFact.Interests(section.label, section.options.map { Interest(it.label, it.id in both) }.sortedByDescending { it.shared })
}

/** The card's multiple-choice answers, best to talk about first. */
private fun talkedAbout(card: ProfileCard, catalog: Catalog): List<Pair<FieldDef, ProfileSection.Chips>> {
    val fields = catalog.fields.associateBy { it.id }
    return chipSections(card, catalog)
        .mapNotNull { section -> fields[section.fieldId]?.let { it to section } }
        .filter { (field, _) -> field.key != LANGUAGES }
        .sortedBy { (field, _) -> TALKED_ABOUT.indexOf(field.key).let { if (it < 0) TALKED_ABOUT.size else it } }
}

/** The reader's own multiple-choice answers by field; null when they are not known, or the card is their own. */
private fun ownChoices(card: ProfileCard, source: FactSource): Map<Int, Set<Int>>? =
    source.own?.takeIf { it.id != card.id }?.fields?.mapNotNull { field -> field.options?.let { field.fieldId to it.toSet() } }?.toMap()

/** The card's height in centimetres, when it has one. */
private fun heightOf(card: ProfileCard, catalog: Catalog): Int? {
    val field = catalog.fields.firstOrNull { it.key == HEIGHT && it.kind == "number" && !it.isPrivate } ?: return null
    return card.fields.firstOrNull { it.fieldId == field.id }?.number
}

private fun intentionIcon(intention: Intention?): ImageVector = when (intention) {
    Intention.Marriage -> AppIcons.Rings
    Intention.Friendship -> AppIcons.Wave
    Intention.Serious -> DeckIcons.Endless
    Intention.NotSure, Intention.Unknown, null -> AppIcons.Compass
}

/** Someone's own words as one paragraph; null when there are none. */
private fun oneLine(text: String?): String? = text?.replace(BREAKS, " ")?.trim()?.takeIf { it.isNotEmpty() }

private val BREAKS = Regex("\\s*(?:\\R\\s*)+")
private const val HEIGHT = "height"
private const val LANGUAGES = "languages"
private val TALKED_ABOUT = listOf("interests", "sports", "food", "pets")
