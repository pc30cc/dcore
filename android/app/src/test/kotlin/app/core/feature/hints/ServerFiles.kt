package app.core.feature.hints

import app.core.i18n.AppLanguage
import app.core.model.Catalog
import app.core.model.FieldDef
import app.core.model.FieldOption
import app.core.model.PromptDef
import java.io.File

/**
 * The server's own lists as its sources write them: the catalogue every
 * installation starts with, and the words its texts are held to. Read from
 * the files, so that a list that changes there is the one tested here.
 */
internal object ServerFiles {
    private val shared: File = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
        .map { File(it, "server/packages/shared") }
        .firstOrNull { File(it, "src/starterCatalogue.ts").isFile }
        ?: error("the server's sources were not found above ${System.getProperty("user.dir")}")

    private fun source(path: String): String = File(shared, path).readText()

    /** A list of the starter catalogue: its key, its kind and its choices, each in fa, en and tr. */
    class StarterField(val key: String, val kind: String, val label: List<String>, val options: List<List<String>>, val sensitive: Boolean)

    class StarterPrompt(val kind: String, val texts: List<String>)

    val fields: List<StarterField> by lazy {
        val all = source("src/starterCatalogue.ts").substringAfter("STARTER_FIELDS").substringBefore("STARTER_PROMPTS")
        val starts = Regex("""key: (?:'([a-z_]+)'|(\w+)),\s*kind: '(\w+)',\s*labels: texts\($TEXT, $TEXT, $TEXT\)""").findAll(all).toList()
        starts.mapIndexed { i, start ->
            val body = all.substring(start.range.last, starts.getOrNull(i + 1)?.range?.first ?: all.length)
            StarterField(
                key = start.groupValues[1].ifEmpty { start.groupValues[2] },
                kind = start.groupValues[3],
                label = start.groupValues.subList(4, 7).map(::said),
                options = Regex("""\[$TEXT, $TEXT, $TEXT]""").findAll(body).map { row -> row.groupValues.drop(1).map(::said) }.toList(),
                sensitive = "sensitive: true" in body,
            )
        }
    }

    val prompts: List<StarterPrompt> by lazy {
        Regex("""kind: '(\w+)', texts: texts\($TEXT, $TEXT, $TEXT\)""").findAll(source("src/starterCatalogue.ts").substringAfter("STARTER_PROMPTS"))
            .map { StarterPrompt(it.groupValues[1], it.groupValues.drop(2).map(::said)) }.toList()
    }

    /** The starter catalogue as the app gets it in [language]: field n has the id n, its option m the id 100 n + m. */
    fun catalog(language: AppLanguage): Catalog {
        val at = COLUMNS.indexOf(language)
        return Catalog(
            fields = fields.mapIndexed { f, field ->
                FieldDef(
                    id = f + 1,
                    key = field.key,
                    label = field.label[at],
                    kind = field.kind,
                    options = field.options.mapIndexed { o, option -> FieldOption((f + 1) * 100 + o + 1, option[at]) },
                    sensitive = field.sensitive,
                )
            },
            prompts = prompts.mapIndexed { p, prompt -> PromptDef(p + 1, prompt.texts[at], prompt.kind) },
        )
    }

    /** What the app is not for, as the server refuses it: each term with whether it counts as a whole word only. */
    val refused: List<Pair<String, Boolean>> by lazy {
        val source = source("src/starterTerms.ts").substringAfter("STARTER_TERMS: readonly")
        Regex("""\.\.\.refused\(([^)]*)\)""").findAll(source).flatMap { call ->
            val parts = Regex(TEXT).findAll(call.groupValues[1]).map { said(it.groupValues[1]) }.toList()
            val word = "word" in parts
            parts.filter { it !in setOf("fa", "en", "tr", "word", "substring") }.map { it to word }
        }.toList()
    }

    /** [text] holds one of [refused], read as the server's own test reads the panel's words: half spaces as spaces, marks as nothing. */
    fun refusedIn(text: String): String? {
        val plain = plain(text)
        return refused.firstOrNull { (term, word) -> plain.contains(if (word) plain(term) else plain(term).trim()) }?.first
    }

    private fun plain(text: String): String =
        " " + java.text.Normalizer.normalize(text, java.text.Normalizer.Form.NFKC).lowercase().replace('\u200C', ' ').replace(Regex("[^\\p{L}\\p{N}]+"), " ").trim() + " "

    private fun said(literal: String): String =
        literal.replace(Regex("""\\u([0-9a-fA-F]{4})""")) { it.groupValues[1].toInt(16).toChar().toString() }.replace("\\'", "'")

    private val COLUMNS = listOf(AppLanguage.FA, AppLanguage.EN, AppLanguage.TR)
    private const val TEXT = """'((?:[^'\\]|\\.)*)'"""
}
