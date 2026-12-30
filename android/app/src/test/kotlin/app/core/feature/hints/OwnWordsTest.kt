package app.core.feature.hints

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** What the server refuses in the panel's words and in a person's own question never stands in a text of the app either: every string file of every build, in all languages. */
class OwnWordsTest {
    private val text = Regex("""<(?:string|item)\b[^>]*>(.*?)</(?:string|item)>""", RegexOption.DOT_MATCHES_ALL)

    @Test
    fun `no text of the app holds a refused word`() {
        val files = listOf("src/main/res", "src/bazaar/res", "src/play/res").map(::File).filter { it.isDirectory }
            .flatMap { root -> root.walkTopDown().filter { it.parentFile.name.startsWith("values") && it.extension == "xml" } }
        assertTrue("the string files are read", files.count { it.name == "strings_hints.xml" } == 3)
        val found = files.flatMap { file ->
            text.findAll(file.readText()).mapNotNull { said -> ServerFiles.refusedIn(said.groupValues[1])?.let { "${file.parentFile.name}/${file.name}: «${said.groupValues[1]}» ($it)" } }.toList()
        }
        assertEquals(emptyList<String>(), found)
    }

    @Test
    fun `the list is the server's own`() {
        assertTrue(ServerFiles.refused.size > 20)
        for ((term, _) in ServerFiles.refused) assertNotNull(term, ServerFiles.refusedIn("… $term …"))
    }
}
