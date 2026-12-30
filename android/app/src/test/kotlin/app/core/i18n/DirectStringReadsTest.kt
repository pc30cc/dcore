package app.core.i18n

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Every string the app shows goes through the override-aware helpers
 * (`brandString`, `Context.brandString`, `Resources.brandString`, and
 * `brandPlural` for a sentence with a number), so a text the panel changes
 * reaches every screen. A direct `stringResource(...)`,
 * `getString(R.string...)`, `pluralStringResource(...)` or
 * `getQuantityString(...)` would show the resource and silently ignore the
 * override. The few direct reads that must stay are listed here by file and
 * resource.
 */
class DirectStringReadsTest {

    private val appDir: File = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
        .map { if (File(it, "src/main/kotlin").isDirectory) it else File(it, "app") }
        .firstOrNull { File(it, "src/main/kotlin").isDirectory }
        ?: error("the app module's sources were not found above ${System.getProperty("user.dir")}")

    /** Where the helpers themselves read the resources. */
    private val helpers = setOf("app/core/i18n/BrandText.kt", "app/core/i18n/TextOverrides.kt")

    /** Direct reads that stay, by file and resource: a locked template whose specifiers become links, and font names that are not translatable. */
    private val allowed = setOf(
        "app/core/feature/auth/AuthScreen.kt" to "auth_legal_notice_links",
        "app/core/feature/settings/SettingsSheets.kt" to "brand_font_fa_name",
        "app/core/feature/settings/SettingsSheets.kt" to "brand_font_latin_name",
    )

    private val direct = Regex("""\bstringResource\(|\bgetString\(\s*R\.string\.(\w+)|\bpluralStringResource\(|\bgetQuantity(?:String|Text)\(""")
    private val resource = Regex("""R\.(?:string|plurals)\.(\w+)""")

    @Test
    fun noScreenReadsAStringAroundTheOverrides() {
        val found = mutableListOf<String>()
        var scanned = 0
        for (set in listOf("main", "bazaar", "play")) {
            val root = File(appDir, "src/$set/kotlin")
            if (!root.isDirectory) continue
            root.walkTopDown().filter { it.isFile && it.extension == "kt" }.forEach { file ->
                scanned += 1
                val path = file.relativeTo(root).invariantSeparatorsPath
                if (path in helpers) return@forEach
                file.readLines().forEachIndexed { index, line ->
                    val hit = direct.find(line) ?: return@forEachIndexed
                    val name = hit.groupValues[1].ifEmpty { resource.find(line, hit.range.first)?.groupValues?.get(1).orEmpty() }
                    if ((path to name) !in allowed) found += "src/$set/kotlin/$path:${index + 1}: ${line.trim()}"
                }
            }
        }
        assertTrue("no Kotlin sources scanned under $appDir", scanned > 100)
        assertEquals("read through brandString instead:\n" + found.joinToString("\n"), emptyList<String>(), found)
    }
}
