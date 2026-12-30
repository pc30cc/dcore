package app.core.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder

/**
 * One of `config.seasons`: a festival or a quiet day of the Persian year,
 * with its coming [days] already counted, so a phone without internet starts
 * and ends it by itself (`ui/season/Seasons`). What the panel left out is
 * null; words this build does not know read as nothing special.
 */
@Serializable
data class SeasonConfig(
    val id: String,
    /** `bright`, or `calm` for a day of mourning. */
    val mood: String = "bright",
    /** What drifts over its ground (`ui/season/SeasonMotif`). */
    val motif: String = "none",
    val days: List<SeasonDays> = emptyList(),
    /** Two `#rrggbb`: the lights of the festive ground. */
    val lights: List<String> = emptyList(),
    val name: String = "",
    val greeting: String? = null,
    val line: String? = null,
    /** What the day's ghazal is called while the season lasts. */
    val poem: String? = null,
    /** Opening questions to suggest before the usual ones. */
    val questions: List<String> = emptyList(),
    val picture: String? = null,
)

/** ISO dates in Tehran, both included. */
@Serializable
data class SeasonDays(val from: String, val until: String)

/** The list leniently: a season that does not read (a newer server's shape) is left out and never fails the configuration. */
internal object SeasonListSerializer : KSerializer<List<SeasonConfig>> {
    private val strict = ListSerializer(SeasonConfig.serializer())

    override val descriptor: SerialDescriptor = strict.descriptor

    override fun serialize(encoder: Encoder, value: List<SeasonConfig>) = strict.serialize(encoder, value)

    override fun deserialize(decoder: Decoder): List<SeasonConfig> {
        val json = decoder as? JsonDecoder ?: return strict.deserialize(decoder)
        val array = json.decodeJsonElement() as? JsonArray ?: return emptyList()
        return array.mapNotNull { runCatching { json.json.decodeFromJsonElement(SeasonConfig.serializer(), it) }.getOrNull() }
    }
}
