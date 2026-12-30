package app.core.net

import android.content.Context
import app.core.model.Controls
import app.core.model.ControlsSerializer
import app.core.model.Wire
import kotlinx.serialization.Serializable

/**
 * What the panel said on the day this build was made: the control centre's
 * values and, per language, the panel's own words for the app's texts. The
 * build writes it to the assets (`brand/arranged.json`; see
 * app/build.gradle.kts and tools/arrange.py), so that a phone that has never
 * heard from the server starts as everybody else's app looks, and not as it
 * was first written. The server's first answer takes its place.
 */
@Serializable
class Arranged(
    @Serializable(with = ControlsSerializer::class)
    val controls: Controls = Controls.Own,
    val strings: Map<String, Map<String, String>> = emptyMap(),
) {
    companion object {
        const val ASSET = "brand/arranged.json"

        /** Null where the build carries none, or one that cannot be read: the app is then as it is written. */
        fun read(context: Context): Arranged? = runCatching { context.assets.open(ASSET).bufferedReader().use { it.readText() } }.getOrNull()?.let(::parse)

        fun parse(text: String): Arranged? = runCatching { Wire.json.decodeFromString(serializer(), text) }.getOrNull()
    }
}
