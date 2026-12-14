package app.core.feature.card

import app.core.model.Catalog
import app.core.model.FieldDef
import app.core.model.Intention
import app.core.model.Photo
import app.core.model.ProfileCard
import app.core.model.ProfilePrompt

/** One block of the full profile page, after its first screen (the photos, the name and the line). */
sealed interface ProfileSection {
    val key: String

    /** The kind of block, for the list's reuse: blocks of one kind are drawn by the same composables. */
    val contentType: String

    data class PhotoBlock(val photo: Photo, val index: Int, val count: Int) : ProfileSection {
        override val key: String get() = "photo:${photo.id}"
        override val contentType: String get() = "photo"
    }

    data class About(val text: String) : ProfileSection {
        override val key: String get() = "about"
        override val contentType: String get() = "about"
    }

    /** A text answer (a pull quote) or a voice answer (the voice card). */
    data class PromptBlock(val prompt: ProfilePrompt, val question: String?) : ProfileSection {
        override val key: String get() = "prompt:${prompt.promptId}"
        override val contentType: String get() = if (voice) "voice" else "quote"
        val voice: Boolean get() = prompt.answer.isNullOrBlank() && prompt.audioUrl != null
    }

    /**
     * A multiple-choice field (interests, sports, languages…) as chips under its
     * label; the reader's own choices in the same field are marked shared where drawn.
     */
    data class Chips(val fieldId: Int, val label: String, val options: List<ChipOption>) : ProfileSection {
        override val key: String get() = "chips:$fieldId"
        override val contentType: String get() = "chips"
    }

    /** The fact grid: the catalogue's public fields and what they look for. */
    data class Fields(val lines: List<FieldLine>, val intention: Intention?) : ProfileSection {
        override val key: String get() = "fields"
        override val contentType: String get() = "facts"
    }
}

/** One chosen option of a [ProfileSection.Chips] field. */
data class ChipOption(val id: Int, val label: String)

/** A field as the page shows it: its label from the catalogue and the value in words. */
data class FieldLine(val fieldId: Int, val label: String, val value: String)

/**
 * The full profile after its first screen, as one continuous page: about,
 * the voice answers, the fact grid, each multiple-choice field as chips (in
 * the catalogue's order), then each text answer followed by one
 * more photo (photo 2 after the first answer, and so on), then whatever
 * photos are left. The first photo is the first screen's. A prompt with
 * neither a text nor a voice answer, and a field the catalogue no longer
 * has, are left out. An answer to a question this copy of the catalogue does
 * not know is shown without its question line (the copy may be older than
 * the question; the server already leaves answers to questions turned off
 * off other people's cards).
 */
fun profileSections(
    card: ProfileCard,
    catalog: Catalog,
    number: (Int) -> String = Int::toString,
    separator: String = ", ",
    country: (String) -> String = { it },
): List<ProfileSection> {
    val photos = card.photos
    val prompts = card.prompts.filter { !it.answer.isNullOrBlank() || it.audioUrl != null }
    val chips = chipSections(card, catalog)
    val chipFields = chips.mapTo(HashSet()) { it.fieldId }
    val fields = fieldLines(card, catalog, number, separator, country).filter { it.fieldId !in chipFields }
    val questions = catalog.prompts.associate { it.id to it.text }
    val intention = card.intention?.takeIf { it != Intention.Unknown }

    val out = ArrayList<ProfileSection>()
    card.about?.trim()?.takeIf { it.isNotEmpty() }?.let { out += ProfileSection.About(it) }
    val blocks = prompts.map { ProfileSection.PromptBlock(it, questions[it.promptId]) }
    out += blocks.filter { it.voice }
    if (fields.isNotEmpty() || intention != null) out += ProfileSection.Fields(fields, intention)
    out += chips
    var photoIndex = 1
    for (block in blocks.filterNot { it.voice }) {
        out += block
        photos.getOrNull(photoIndex)?.let { out += ProfileSection.PhotoBlock(it, photoIndex, photos.size) }
        photoIndex++
    }
    while (photoIndex < photos.size) {
        out += ProfileSection.PhotoBlock(photos[photoIndex], photoIndex, photos.size)
        photoIndex++
    }
    return out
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
            val text = fieldValue(def, value.option, value.options, value.number, value.text, number, separator, country) ?: return@mapNotNull null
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

private fun fieldValue(
    def: FieldDef,
    option: Int?,
    options: List<Int>?,
    number: Int?,
    text: String?,
    format: (Int) -> String,
    separator: String,
    country: (String) -> String,
): String? {
    fun label(id: Int) = def.options.firstOrNull { it.id == id }?.label
    return when (def.kind) {
        "single" -> option?.let(::label)
        "multi" -> options?.mapNotNull(::label)?.takeIf { it.isNotEmpty() }?.joinToString(separator)
        "number" -> number?.let { n -> if (def.unit.isNullOrBlank()) format(n) else "${format(n)} ${def.unit}" }
        "text" -> text?.trim()?.takeIf { it.isNotEmpty() }
        "country" -> text?.trim()?.takeIf { it.isNotEmpty() }?.let(country)
        else -> option?.let(::label) ?: number?.let(format) ?: text?.trim()?.takeIf { it.isNotEmpty() }
    }
}
