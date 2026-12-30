package app.core.i18n

import app.core.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The app's list of texts the panel never overrides is the server's
 * (`lockedTextKeys` in `server/packages/shared/src/texts.ts`, read from the
 * repository as the shared fixtures are), and every name or prefix in it
 * still names one of the app's strings.
 */
class LockedTextsTest {

    private val source: String = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
        .map { File(it, "server/packages/shared/src/texts.ts") }
        .firstOrNull { it.isFile }
        ?.readText()
        ?: error("server/packages/shared/src/texts.ts not found above ${System.getProperty("user.dir")}")

    /** The quoted strings of `<key>: [ ... ]` inside the `lockedTextKeys` object. */
    private fun serverList(key: String): List<String> {
        val block = source.substringAfter("export const lockedTextKeys = {").substringBefore("} as const")
        val list = Regex("""$key:\s*\[([^\]]*)]""").find(block)?.groupValues?.get(1) ?: error("no $key in lockedTextKeys")
        return Regex("""'([^']+)'""").findAll(list).map { it.groupValues[1] }.toList()
    }

    @Test
    fun theListIsTheServers() {
        assertEquals(serverList("prefixes").sorted(), LockedTexts.prefixes.sorted())
        assertEquals(serverList("names").sorted(), LockedTexts.names.sorted())
    }

    @Test
    fun everyLockedNameAndPrefixIsAString() {
        val names = (R.string::class.java.fields + R.plurals::class.java.fields).map { it.name }.toSet()
        for (name in LockedTexts.names) assertTrue("$name is no string of the app", name in names)
        for (prefix in LockedTexts.prefixes) assertTrue("no string starts with $prefix", names.any { it.startsWith(prefix) })
        // The consent and deletion texts are among them.
        assertTrue(LockedTexts.isLocked("auth_legal_notice_links"))
        assertTrue(LockedTexts.isLocked("settings_delete"))
        assertTrue(!LockedTexts.isLocked("deck_filters"))
        // A locked sentence with a number is locked in its words for one too.
        assertTrue(LockedTexts.isLocked("paywall_months"))
        assertTrue(LockedTexts.isLocked("paywall_months__one"))
        assertTrue(LockedTexts.isLocked("restore_days_left__one"))
        assertTrue(!LockedTexts.isLocked("packs_quantity_dm__one"))
    }

    /** The marketing consent's words: the Offers switch is locked, and its line (the offers channel's text) is never overridden either. */
    @Test
    fun theOffersSwitchAndItsLineAreNeverOverridden() {
        assertTrue(LockedTexts.isLocked("settings_notifications_offers"))
        assertTrue(!TextOverrides.overridable("settings_notifications_offers"))
        assertTrue(!TextOverrides.overridable("push_channel_offers_about"))
    }
}
