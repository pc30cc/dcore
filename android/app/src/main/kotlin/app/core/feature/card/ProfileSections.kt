package app.core.feature.card

import app.core.model.Catalog
import app.core.model.City
import app.core.model.FieldDef
import app.core.model.Intention
import app.core.model.OwnProfile
import app.core.model.Photo
import app.core.model.ProfileCard
import app.core.model.ProfileFieldValue
import app.core.model.ProfilePrompt

/** One part of a profile's page, after its first screen (the photos, the name and the line). */
sealed interface ProfileSection {
    val key: String

    /** The kind of part, for the list's reuse: parts of one kind are drawn by the same composables. */
    val contentType: String

    /** What they look for. */
    data class Goal(val intention: Intention) : ProfileSection {
        override val key: String get() = "goal"
        override val contentType: String get() = "goal"
    }

    data class About(val text: String) : ProfileSection {
        override val key: String get() = "about"
        override val contentType: String get() = "about"
    }

    /** The short things about them, one chip each: the catalogue's public fields, the job and the city. */
    data class Facts(val lines: List<FieldLine>, val job: String? = null, val city: City? = null, val traveling: Boolean = false) : ProfileSection {
        override val key: String get() = "facts"
        override val contentType: String get() = "facts"
    }

    /** A written answer (a tinted card) or a voice answer (the player). */
    data class PromptBlock(val prompt: ProfilePrompt, val question: String?) : ProfileSection {
        override val key: String get() = "prompt:${prompt.promptId}"
        override val contentType: String get() = if (voice) "voice" else "quote"
        val voice: Boolean get() = prompt.answer.isNullOrBlank() && prompt.audioUrl != null
    }

    /** One more photo, or two side by side; [count] is how many the person has in all. */
    data class Photos(val photos: List<PhotoAt>, val count: Int) : ProfileSection {
        override val key: String get() = "photo:${photos.first().photo.id}"
        override val contentType: String get() = if (photos.size > 1) "photos" else "photo"
    }

    /**
     * A multiple-choice field (interests, sports, languages…) as chips under its
     * label; the reader's own choices in the same field are marked shared where drawn.
     */
    data class Chips(val fieldId: Int, val label: String, val options: List<ChipOption>) : ProfileSection {
        override val key: String get() = "chips:$fieldId"
        override val contentType: String get() = "chips"
    }
}

/** A photo and where it stands among the person's photos (from 0). */
data class PhotoAt(val photo: Photo, val index: Int)

/** One chosen option of a [ProfileSection.Chips] field. */
data class ChipOption(val id: Int, val label: String)

/** A field as the page shows it: its label from the catalogue and the value in words. */
data class FieldLine(val fieldId: Int, val label: String, val value: String)

/**
 * A profile after its first screen, as one page that reads like meeting
 * someone: what they look for, «درباره‌ی من», the short facts, their voice,
 * then their written answers with a photo between each two and the photos
 * left after the last (the first photo is the first screen's), and what they
 * are into, one group of chips for each multiple-choice field in the
 * catalogue's order.
 *
 * A prompt with neither a text nor a voice answer, and a field the catalogue
 * no longer has, are left out. An answer to a question this copy of the
 * catalogue does not know is shown without its question line (the copy may
 * be older than the question; the server already leaves answers to questions
 * turned off off other people's cards).
 */
fun profileSections(
    card: ProfileCard,
    catalog: Catalog,
    number: (Int) -> String = Int::toString,
    separator: String = ", ",
    country: (String) -> String = { it },
): List<ProfileSection> {
    val chips = chipSections(card, catalog)
    val chipFields = chips.mapTo(HashSet()) { it.fieldId }
    val lines = fieldLines(card, catalog, number, separator, country).filter { it.fieldId !in chipFields }
    val facts = ProfileSection.Facts(lines, jobLine(card), card.city?.takeIf { it.name.isNotBlank() }, card.traveling)
    val questions = catalog.prompts.associate { it.id to it.text }
    val (voices, written) = card.prompts
        .filter { !it.answer.isNullOrBlank() || it.audioUrl != null }
        .map { ProfileSection.PromptBlock(it, questions[it.promptId]) }
        .partition { it.voice }
    return buildList {
        card.intention?.takeIf { it != Intention.Unknown }?.let { add(ProfileSection.Goal(it)) }
        card.about?.trim()?.takeIf { it.isNotEmpty() }?.let { add(ProfileSection.About(it)) }
        if (facts.lines.isNotEmpty() || facts.job != null || facts.city != null) add(facts)
        addAll(voices)
        addAll(answersAndPhotos(written, card.photos))
        addAll(chips)
    }
}

/** The written answers with one photo between each two, and the photos left after the last one. */
private fun answersAndPhotos(answers: List<ProfileSection.PromptBlock>, photos: List<Photo>): List<ProfileSection> {
    val left = ArrayDeque(photos.mapIndexed { index, photo -> PhotoAt(photo, index) }.drop(1))
    fun row(size: Int) = ProfileSection.Photos(List(size) { left.removeFirst() }, photos.size)
    return buildList {
        answers.forEachIndexed { index, answer ->
            add(answer)
            if (index < answers.lastIndex && left.isNotEmpty()) add(row(1))
        }
        // An odd one comes first, on its own; the others two by two.
        if (left.size % 2 == 1) add(row(1))
        while (left.isNotEmpty()) add(row(2))
    }
}

/**
 * The card's answered fields in the catalogue's order, as label and value; [number] writes numbers in the
 * reader's digits, [country] names a country field's code in the reader's language.
 */
fun fieldLines(
    card: ProfileCard,
    catalog: Catalog,
    number: (Int) -> String = Int::toString,
    separator: String = ", ",
    country: (String) -> String = { it },
): List<FieldLine> {
    val defs = catalog.fields.associateBy { it.id }
    val order = catalog.fields.withIndex().associate { it.value.id to it.index }
    return card.fields
        .mapNotNull { value ->
            val def = defs[value.fieldId] ?: return@mapNotNull null
            if (def.isPrivate) return@mapNotNull null
            val text = fieldValue(def, value, number, separator, country) ?: return@mapNotNull null
            FieldLine(def.id, def.label, text)
        }
        .sortedBy { order[it.fieldId] ?: Int.MAX_VALUE }
}

/** The card's answered public multiple-choice fields, in the catalogue's order, each with its chosen options in the field's order. */
fun chipSections(card: ProfileCard, catalog: Catalog): List<ProfileSection.Chips> {
    val values = card.fields.associateBy { it.fieldId }
    return catalog.fields.mapNotNull { def ->
        if (def.kind != "multi" || def.isPrivate) return@mapNotNull null
        val chosen = values[def.id]?.options?.toSet()?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        val options = def.options.filter { it.id in chosen }.map { ChipOption(it.id, it.label) }
        options.takeIf { it.isNotEmpty() }?.let { ProfileSection.Chips(def.id, def.label, it) }
    }
}

/**
 * The options [ownFields] (the reader's own answers) share with [section]: what
 * both chose in the same field. Empty for the reader's own profile.
 */
fun sharedOptions(section: ProfileSection.Chips, ownFields: Map<Int, Set<Int>>): Set<Int> =
    ownFields[section.fieldId]?.let { mine -> section.options.mapNotNullTo(HashSet()) { o -> o.id.takeIf { it in mine } } }.orEmpty()

/** The reader's own answers, as far as two people can have them in common; [places] by their codes. */
data class OwnAnswers(val options: Map<Int, Set<Int>> = emptyMap(), val intention: Intention? = null, val places: Map<Int, String> = emptyMap())

/** What [own], the reader's profile, may share with [card]; nothing when it is their own card, or not known. */
fun ownAnswers(own: OwnProfile?, card: ProfileCard): OwnAnswers {
    if (own == null || own.id == card.id) return OwnAnswers()
    return OwnAnswers(
        own.fields.associate { field -> field.fieldId to (field.options.orEmpty() + listOfNotNull(field.option)).toSet() },
        own.intention,
        own.fields.mapNotNull { field -> field.placeCode?.let { field.fieldId to it } }.toMap(),
    )
}

/** The fields of one choice, or of a place, where [card] and the reader ([own]) chose the same. */
fun sharedFacts(card: ProfileCard, own: OwnAnswers): Set<Int> =
    card.fields.mapNotNullTo(HashSet()) { field ->
        field.fieldId.takeIf { (field.option != null && field.option in own.options[it].orEmpty()) || (field.placeCode != null && field.placeCode == own.places[it]) }
    }

private fun fieldValue(def: FieldDef, value: ProfileFieldValue, format: (Int) -> String, separator: String, country: (String) -> String): String? {
    fun label(id: Int) = def.options.firstOrNull { it.id == id }?.label
    val text = value.text?.trim()?.takeIf { it.isNotEmpty() }
    return when (def.kind) {
        "single" -> value.option?.let(::label)
        "multi" -> value.options?.mapNotNull(::label)?.takeIf { it.isNotEmpty() }?.joinToString(separator)
        "number" -> value.number?.let { n -> if (def.unit.isNullOrBlank()) format(n) else "${format(n)} ${def.unit}" }
        "text" -> text
        "country" -> text?.let(country)
        // Its name, never its code.
        "place" -> value.place?.takeIf { it.isNotBlank() }
        else -> value.option?.let(::label) ?: value.number?.let(format) ?: text
    }
}
