package app.core.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import java.util.concurrent.ConcurrentHashMap

/**
 * One thing about the app that the owner decides in the panel's control
 * centre: an order, a switch, a picture. The app has an answer of its [own],
 * and follows the panel's as soon as the configuration says another, without
 * a new version. The app's list is [app.core.controls.AppControls].
 *
 * [later]: a new value waits until its place is opened anew (the next start,
 * or back in the app after a while), so that nothing moves under a finger.
 */
sealed class Control<T>(val id: String, val own: T, val later: Boolean) {
    /** The value in [json], or null where it says nothing this build can do: the app keeps its [own]. */
    abstract fun read(json: JsonElement): T?
}

class SwitchControl(id: String, own: Boolean, later: Boolean = false) : Control<Boolean>(id, own, later) {
    override fun read(json: JsonElement): Boolean? = (json as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull
}

class NumberControl(id: String, own: Int, val range: IntRange, later: Boolean = false) : Control<Int>(id, own, later) {
    override fun read(json: JsonElement): Int? = (json as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull?.takeIf { it in range }
}

class ChoiceControl<T>(id: String, own: T, val options: List<T>, later: Boolean = false) : Control<T>(id, own, later) where T : WireEnum {
    override fun read(json: JsonElement): T? = text(json)?.let { said -> options.firstOrNull { it.wire == said } }
}

/**
 * The parts of a place that are shown, first to last. The server names every
 * part it knows and those left out; one this build does not have is passed
 * over, and one the server does not know yet comes in after the part it
 * follows in the app's own order. A part of [keep] is always shown, whatever
 * the server says.
 */
class OrderControl<T>(id: String, val parts: List<T>, val off: Set<T> = emptySet(), val keep: Set<T> = emptySet(), later: Boolean = false) :
    Control<List<T>>(id, parts - off, later) where T : WireEnum {

    override fun read(json: JsonElement): List<T>? {
        val said = json as? JsonObject ?: return null
        val order = partsOf(said["order"])?.toMutableList() ?: return null
        val left = partsOf(said["off"])?.toMutableSet() ?: return null
        parts.forEachIndexed { i, part ->
            if (part in order) return@forEachIndexed
            val before = parts.subList(0, i).lastOrNull { it in order }
            order.add(if (before == null) 0 else order.indexOf(before) + 1, part)
            if (part in off) left += part
        }
        return order.filter { it in keep || it !in left }.takeIf { it.isNotEmpty() }
    }

    private fun partsOf(json: JsonElement?): List<T>? =
        (json as? JsonArray)?.mapNotNull { one -> text(one)?.let { said -> parts.firstOrNull { it.wire == said } } }?.distinct()
}

/** A picture of the panel's library ([app.core.media.LibraryPicture]), by its path; null: the app's own. [ratio] is its shape here, width to height. */
class PictureControl(id: String, val ratio: Pair<Int, Int>, later: Boolean = false) : Control<String?>(id, null, later) {
    override fun read(json: JsonElement): String? = text(json)?.takeIf { it.startsWith("/v1/pictures/") }
}

/** Sentences of the owner's; none: the app's own. */
class SentencesControl(id: String, later: Boolean = false) : Control<List<String>>(id, emptyList(), later) {
    override fun read(json: JsonElement): List<String>? = (json as? JsonArray)?.mapNotNull(::text)?.filter { it.isNotBlank() }
}

/** The app's own pages elsewhere, each with its address; one the panel does not give is not here, one this build does not know is passed over. None: nothing is said of them. */
class LinksControl<T>(id: String, val pages: List<T>, later: Boolean = false) : Control<Map<T, String>>(id, emptyMap(), later) where T : WireEnum {
    override fun read(json: JsonElement): Map<T, String>? = (json as? JsonObject)?.let { said ->
        buildMap {
            for (page in pages) said[page.wire]?.let(::text)?.takeIf { it.startsWith("https://") }?.let { put(page, it) }
        }
    }
}

private fun text(json: JsonElement): String? = (json as? JsonPrimitive)?.takeIf { it.isString }?.content

/**
 * `config.controls`: what the panel says about every control. Each is read on
 * its own when it is asked for, so one that does not fit is the app's own and
 * never fails the configuration.
 */
class Controls(internal val said: JsonObject = JsonObject(emptyMap())) {
    private class Answer(val value: Any?)

    private val read = ConcurrentHashMap<String, Answer>()

    @Suppress("UNCHECKED_CAST") // An answer is only ever kept under the id of the control that read it.
    operator fun <T> get(control: Control<T>): T =
        read.getOrPut(control.id) { Answer(said[control.id]?.let(control::read) ?: control.own) }.value as T

    override fun equals(other: Any?): Boolean = other is Controls && other.said == said

    override fun hashCode(): Int = said.hashCode()

    override fun toString(): String = "Controls($said)"

    companion object {
        /** The app as it is built. */
        val Own = Controls()
    }
}

/** The object as it came; anything else says nothing. */
internal object ControlsSerializer : KSerializer<Controls> {
    private val whole = JsonObject.serializer()

    override val descriptor: SerialDescriptor = whole.descriptor

    override fun serialize(encoder: Encoder, value: Controls) = whole.serialize(encoder, value.said)

    override fun deserialize(decoder: Decoder): Controls {
        val json = decoder as? JsonDecoder ?: return Controls(whole.deserialize(decoder))
        return (json.decodeJsonElement() as? JsonObject)?.let(::Controls) ?: Controls.Own
    }
}
