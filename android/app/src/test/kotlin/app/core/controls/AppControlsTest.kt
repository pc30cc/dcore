package app.core.controls

import app.core.model.ChoiceControl
import app.core.model.Control
import app.core.model.Controls
import app.core.model.LinksControl
import app.core.model.NumberControl
import app.core.model.OrderControl
import app.core.model.PictureControl
import app.core.model.SentencesControl
import app.core.model.SwitchControl
import app.core.model.WireEnum
import app.core.model.Config
import app.core.model.Wire
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** What the panel says about the app: each control read on its own, and the app's list equal to the server's. */
class AppControlsTest {

    private enum class Part(override val wire: String) : WireEnum { A("a"), B("b"), C("c"), D("d") }

    private fun said(vararg values: Pair<String, String>) = Controls(JsonObject(values.associate { (id, json) -> id to Wire.json.parseToJsonElement(json) }))

    @Test
    fun `the app follows every control the panel offers, and no other`() {
        val shared = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
            .map { File(it, "server/packages/shared/fixtures/app/controls.json") }.first { it.isFile }
        val wanted = Wire.json.parseToJsonElement(shared.readText()).jsonObject
        assertEquals(wanted.keys.toList(), AppControls.all.map { it.id })
        for (control in AppControls.all) assertEquals(control.id, wanted[control.id], described(control))
    }

    /** A control as the server's registry writes it down for the app. */
    private fun described(control: Control<*>): JsonObject = buildJsonObject {
        fun text(value: String) = JsonPrimitive(value)
        fun wires(parts: Iterable<Any?>) = JsonArray(parts.map { text((it as WireEnum).wire) })
        val kind = when (control) {
            is SwitchControl -> "switch"
            is NumberControl -> "number"
            is ChoiceControl<*> -> "choice"
            is OrderControl<*> -> "order"
            is PictureControl -> "picture"
            is SentencesControl -> "sentences"
            is LinksControl<*> -> "links"
        }
        put("kind", text(kind))
        put("takes", text(if (control.later) "later" else "now"))
        when (control) {
            is SwitchControl -> put("own", JsonPrimitive(control.own))
            is NumberControl -> {
                put("own", JsonPrimitive(control.own))
                put("min", JsonPrimitive(control.range.first))
                put("max", JsonPrimitive(control.range.last))
            }
            is ChoiceControl<*> -> {
                put("own", text((control.own as WireEnum).wire))
                put("options", wires(control.options))
            }
            is OrderControl<*> -> {
                put("parts", wires(control.parts))
                put("off", wires(control.parts.filter { it in control.off }))
                put("keep", wires(control.parts.filter { it in control.keep }))
            }
            is PictureControl -> put("ratio", JsonArray(control.ratio.toList().map(::JsonPrimitive)))
            is LinksControl<*> -> put("pages", wires(control.pages))
            is SentencesControl -> Unit
        }
    }

    @Test
    fun `a control nobody touched, or that does not read, is the app's own`() {
        val on = SwitchControl("s", own = true)
        val hours = NumberControl("n", own = 24, range = 6..72)
        val first = ChoiceControl("c", Part.A, Part.entries)
        assertEquals(listOf(true, 24, Part.A), listOf(Controls.Own[on], Controls.Own[hours], Controls.Own[first]))
        val good = said("s" to "false", "n" to "48", "c" to "\"b\"")
        assertEquals(listOf(false, 48, Part.B), listOf(good[on], good[hours], good[first]))
        for (bad in listOf("null", "\"false\"", "7.5", "{}", "[]", "\"z\"", "500")) {
            val controls = said("s" to bad, "n" to bad, "c" to bad)
            assertEquals(bad, listOf(true, 24, Part.A), listOf(controls[on], controls[hours], controls[first]))
        }
    }

    @Test
    fun `an order shows its parts as the panel put them`() {
        val parts = OrderControl("o", Part.entries, off = setOf(Part.D), keep = setOf(Part.A))
        assertEquals(listOf(Part.A, Part.B, Part.C), Controls.Own[parts])
        assertEquals(listOf(Part.D, Part.C, Part.A), said("o" to """{"order":["d","c","b","a"],"off":["b"]}""")[parts])
        // A part that always stays is shown whatever is said.
        assertEquals(listOf(Part.B, Part.A), said("o" to """{"order":["b","a","c","d"],"off":["a","c","d"]}""")[parts])
        // A newer server's part is passed over; one an older server does not know comes in after the one it follows here, or stays out as the app leaves it out.
        assertEquals(listOf(Part.C, Part.A, Part.B), said("o" to """{"order":["c","of_tomorrow","a"],"off":[]}""")[parts])
        for (bad in listOf("[]", "7", """{"order":["a"]}""", """{"order":"a","off":[]}""")) assertEquals(bad, listOf(Part.A, Part.B, Part.C), said("o" to bad)[parts])
    }

    @Test
    fun `a place is never left empty`() {
        val parts = OrderControl("o", listOf(Part.A, Part.B))
        assertEquals(listOf(Part.A, Part.B), said("o" to """{"order":["a","b"],"off":["a","b"]}""")[parts])
    }

    @Test
    fun `a picture and sentences are the app's own until the panel says others`() {
        val picture = PictureControl("p", ratio = 3 to 4)
        val openers = SentencesControl("q")
        assertNull(Controls.Own[picture])
        assertEquals(emptyList<String>(), Controls.Own[openers])
        val controls = said("p" to "\"/v1/pictures/5b1f8f6f4a3c4d2e9b7a6c5d4e3f2a1b.webp\"", "q" to """["سلام"," ",7]""")
        assertEquals("/v1/pictures/5b1f8f6f4a3c4d2e9b7a6c5d4e3f2a1b.webp", controls[picture])
        assertEquals(listOf("سلام"), controls[openers])
        assertNull(said("p" to "\"https://example.com/x.webp\"")[picture])
    }

    @Test
    fun `the brand's pages are those the panel gives an address`() {
        val pages = LinksControl("l", Part.entries)
        assertEquals(emptyMap<Part, String>(), Controls.Own[pages])
        val read = said("l" to "{\"c\":\"https://t.me/app\",\"a\":\"https://ble.ir/app\",\"of_tomorrow\":\"https://app.example\",\"b\":\"http://app.example\",\"d\":7}")[pages]
        // In the app's own order; what is not an address over https, or not a page of this build, is left out.
        assertEquals(listOf(Part.A to "https://ble.ir/app", Part.C to "https://t.me/app"), read.toList())
        for (bad in listOf("[]", "7", "\"https://t.me/app\"")) assertEquals(bad, emptyMap<Part, String>(), said("l" to bad)[pages])
    }

    @Test
    fun `the configuration carries them, and anything else there says nothing`() {
        fun config(controls: String) = Wire.json.decodeFromString(Config.serializer(), """{"v":7,"controls":$controls}""")
        val read = config("""{"tabs.first":"chats","of.tomorrow":[1,2]}""")
        assertEquals("chats", read.controls[AppControls.TabsFirst].wire)
        for (nothing in listOf("null", "[]", "\"x\"", "{}")) {
            val other = config(nothing)
            assertEquals(nothing, 7L, other.v)
            assertEquals(nothing, Controls.Own, other.controls)
        }
        // Kept on the phone and read again, it says the same.
        val again = Wire.json.decodeFromString(Config.serializer(), Wire.json.encodeToString(Config.serializer(), read))
        assertEquals(read.controls, again.controls)
        assertNotEquals(Controls.Own, again.controls)
    }

    @Test
    fun `an answer is read once`() {
        var reads = 0
        val controls = Controls(JsonObject(mapOf("l" to JsonArray(emptyList()))))
        val counting = object {
            val control = OrderControl("l", listOf(Part.A))
            fun ask() = controls[control].also { reads += 1 }
        }
        assertSame(counting.ask(), counting.ask())
        assertTrue(reads == 2)
    }

    private operator fun JsonObject.get(key: String): JsonElement? = entries.firstOrNull { it.key == key }?.value
}
