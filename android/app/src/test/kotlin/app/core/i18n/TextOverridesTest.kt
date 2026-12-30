package app.core.i18n

import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.brand.AppBrand
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Locale

/**
 * The panel's text overrides stand in for a resource only by its name, in
 * the language they were read in, with format specifiers the resource takes,
 * and never for a locked text or a notification channel's name; anything
 * else reads the resource. `{appName}` is filled in an override as in a
 * resource.
 */
@RunWith(AndroidJUnit4::class)
class TextOverridesTest {

    @get:Rule val compose = createComposeRule()

    private val base = ApplicationProvider.getApplicationContext<Context>()

    private fun resources(tag: String): Resources =
        base.createConfigurationContext(Configuration(base.resources.configuration).apply { setLocale(Locale.forLanguageTag(tag)) }).resources

    private val en = resources("en")
    private val fa = resources("fa")

    @Before @After fun reset() {
        TextOverrides.current = TextOverrides.Empty
    }

    @Test
    fun anOverrideStandsInByTheResourcesName() {
        val texts = TextOverrides("en", mapOf("deck_filters" to "Search filters", "onboarding_fields_clear" to "Erase %1\$s"))
        assertEquals("Search filters", texts.resolve(en, R.string.deck_filters, emptyArray()))
        assertEquals("Erase Height", texts.resolve(en, R.string.onboarding_fields_clear, arrayOf("Height")))
        // A resource the panel did not touch reads as the build has it.
        assertNull(texts.resolve(en, R.string.ui_loading, emptyArray()))
        assertEquals("Loading", en.brandString(R.string.ui_loading, overrides = texts))
        assertEquals("Search filters", en.brandString(R.string.deck_filters, overrides = texts))
    }

    @Test
    fun anOverrideInAnotherLanguageIsNeverShown() {
        val english = TextOverrides("en", mapOf("deck_filters" to "Search filters"))
        assertNull(english.resolve(fa, R.string.deck_filters, emptyArray()))
        assertEquals("فیلترها", fa.brandString(R.string.deck_filters, overrides = english))
        val persian = TextOverrides("fa", mapOf("deck_filters" to "جست‌وجو"))
        assertEquals("جست‌وجو", fa.brandString(R.string.deck_filters, overrides = persian))
        assertEquals("Filters", en.brandString(R.string.deck_filters, overrides = persian))
    }

    @Test
    fun specifiersTheResourceDoesNotTakeFallBackToTheResource() {
        val texts = TextOverrides(
            "en",
            mapOf(
                // Fewer arguments than the resource: fine.
                "ui_step_of" to "Step %1\$s",
                // An argument the resource does not have.
                "onboarding_fields_clear" to "Clear %1\$s and %2\$s",
                // The same position as another conversion.
                "ui_country_code" to "Code %1\$d",
                // A stray percent sign, and a specifier the app never formats.
                "deck_filters" to "100% filters",
                "ui_loading" to "Loading%n",
            ),
        )
        assertEquals("Step 2", texts.resolve(en, R.string.ui_step_of, arrayOf("2", "5")))
        assertNull(texts.resolve(en, R.string.onboarding_fields_clear, arrayOf("Height")))
        assertNull(texts.resolve(en, R.string.ui_country_code, arrayOf("+98")))
        assertNull(texts.resolve(en, R.string.deck_filters, emptyArray()))
        assertNull(texts.resolve(en, R.string.ui_loading, emptyArray()))
        assertEquals("Clear Height", en.brandString(R.string.onboarding_fields_clear, "Height", overrides = texts))
        assertEquals("Country code +98", en.brandString(R.string.ui_country_code, "+98", overrides = texts))
        // A literal percent is written %%, as in a resource.
        assertEquals("100% filters", TextOverrides("en", mapOf("deck_filters" to "100%% filters")).resolve(en, R.string.deck_filters, emptyArray()))
    }

    /** A sentence with a number is one text for every number where the language words them alike. */
    @Test
    fun aSentenceWithANumberIsOneTextForEveryNumber() {
        val persian = TextOverrides("fa", mapOf("paywall_likes" to "%1\$s نفر دوستت دارن"))
        assertEquals("۱ نفر دوستت دارن", persian.resolvePlural(fa, R.plurals.paywall_likes, 1, arrayOf("۱")))
        assertEquals("۱۲ نفر دوستت دارن", persian.resolvePlural(fa, R.plurals.paywall_likes, 12, arrayOf("۱۲")))
        assertEquals("۱۲ نفر دوستت دارن", fa.brandPlural(R.plurals.paywall_likes, 12, "۱۲", overrides = persian))
        // One the panel did not touch, and one in another language, read as the build has them.
        assertNull(persian.resolvePlural(fa, R.plurals.packs_balance, 3, arrayOf("۳")))
        assertEquals("۳ تا داری", fa.brandPlural(R.plurals.packs_balance, 3, "۳", overrides = persian))
        assertEquals("12 people like you", en.brandPlural(R.plurals.paywall_likes, 12, "12", overrides = persian))
    }

    /** Where the language words one another way, those words are a text of their own; until they are written, the build's stay. */
    @Test
    fun theWordsForOneAreATextOfTheirOwnWhereTheLanguageHasThem() {
        val both = TextOverrides("en", mapOf("paywall_likes" to "%1\$s fans", "paywall_likes__one" to "%1\$s fan"))
        assertEquals("1 fan", both.resolvePlural(en, R.plurals.paywall_likes, 1, arrayOf("1")))
        assertEquals("2 fans", both.resolvePlural(en, R.plurals.paywall_likes, 2, arrayOf("2")))
        val many = TextOverrides("en", mapOf("paywall_likes" to "%1\$s fans"))
        assertNull(many.resolvePlural(en, R.plurals.paywall_likes, 1, arrayOf("1")))
        assertEquals("1 person likes you", en.brandPlural(R.plurals.paywall_likes, 1, "1", overrides = many))
        assertEquals("2 fans", en.brandPlural(R.plurals.paywall_likes, 2, "2", overrides = many))
        // Persian has one such sentence.
        val seen = TextOverrides("fa", mapOf("likes_views_strip" to "%1\$s نفر سر زدن"))
        assertEquals("۳ نفر سر زدن", fa.brandPlural(R.plurals.likes_views_strip, 3, "۳", overrides = seen))
        assertEquals("۱ نفر پروفایلت رو دیده", fa.brandPlural(R.plurals.likes_views_strip, 1, "۱", overrides = seen))
        // Words for one that Persian never reads stand in for nothing.
        assertNull(TextOverrides("fa", mapOf("paywall_likes__one" to "%1\$s نفر")).resolvePlural(fa, R.plurals.paywall_likes, 1, arrayOf("۱")))
    }

    /** A pack that no longer says how many it holds is not shown; nor is a sentence about what is paid for, or the way back from a deletion. */
    @Test
    fun aSentenceThatLostItsNumberReadsAsTheBuildHasIt() {
        val texts = TextOverrides(
            "fa",
            mapOf("packs_quantity_dm" to "کلی پیام", "packs_quantity_boost" to "%1\$d بوست", "paywall_months" to "%1\$s ساله", "restore_days_left" to "%1\$s روز وقت داری"),
        )
        assertEquals("۳۰ پیام", fa.brandPlural(R.plurals.packs_quantity_dm, 30, "۳۰", overrides = texts))
        assertEquals("۵ بوست", fa.brandPlural(R.plurals.packs_quantity_boost, 5, "۵", overrides = texts))
        assertEquals("۳ ماهه", fa.brandPlural(R.plurals.paywall_months, 3, "۳", overrides = texts))
        assertEquals("۳ روز مونده", fa.brandPlural(R.plurals.restore_days_left, 3, "۳", overrides = texts))
        // One with a number as a number (`%d`) is written in the language's own digits.
        val code = TextOverrides("fa", mapOf("auth_code_wrong_left" to "اشتباه بود؛ %d بار دیگه می‌تونی."))
        assertEquals("اشتباه بود؛ ۲ بار دیگه می‌تونی.", fa.brandPlural(R.plurals.auth_code_wrong_left, 2, 2, overrides = code))
    }

    @Test
    fun lockedTextsAndChannelNamesAreNeverOverridden() {
        val texts = TextOverrides(
            "en",
            mapOf("settings_delete" to "Leave", "privacy_notice_title" to "Hi", "push_channel_messages" to "Chats", "deck_filters" to "Search filters"),
        )
        assertNull(texts.text("settings_delete"))
        assertNull(texts.text("privacy_notice_title"))
        assertNull(texts.text("push_channel_messages"))
        assertEquals("Delete account", en.brandString(R.string.settings_delete, overrides = texts))
        assertEquals("Messages", en.brandString(R.string.push_channel_messages, overrides = texts))
        assertEquals("Search filters", texts.text("deck_filters"))
        assertFalse(TextOverrides.overridable("delete_confirm_title"))
        assertTrue(TextOverrides.overridable("deck_filters"))
    }

    @Test
    fun theAppNameIsFilledInAnOverrideFromTheActiveBrand() {
        val texts = TextOverrides("en", mapOf("deck_filters" to "Filters of {appName}"), appName = "Hamdam")
        assertEquals("Filters of Hamdam", en.brandString(R.string.deck_filters, overrides = texts))
        // Outside composition the overrides on screen, and their brand's name, are the default.
        TextOverrides.current = texts
        assertEquals("Hamdam", runtimeAppName())
        assertEquals("Filters of Hamdam", en.brandString(R.string.deck_filters))
        assertEquals("Hamdam app", brandText("{appName} app"))
        // A configuration without a name: the build's.
        TextOverrides.current = TextOverrides("en", emptyMap())
        assertEquals(AppBrand.appName, runtimeAppName())
    }

    @Test
    fun withNoOverridesEveryLookupIsTheResource() {
        val none = TextOverrides("en", emptyMap())
        assertTrue(none.isEmpty)
        assertTrue(TextOverrides.Empty.isEmpty)
        assertNull(none.resolve(en, R.string.deck_filters, emptyArray()))
        // Only blank or unusable entries: as good as none.
        assertTrue(TextOverrides("en", mapOf("deck_filters" to "", "settings_delete" to "x")).isEmpty)
        assertEquals("Filters", base.brandString(R.string.deck_filters))
    }

    @Test
    fun theScreensReadTheOverridesTheyAreGiven() {
        val texts = TextOverrides("en", mapOf("deck_filters" to "Search filters", "ui_loading" to "Just a moment, {appName}", "packs_balance" to "%1\$s left in {appName}"))
        compose.setContent {
            CompositionLocalProvider(LocalTextOverrides provides texts, LocalAppName provides "Hamdam") {
                androidx.compose.foundation.layout.Column {
                    Text(brandPlural(R.plurals.packs_balance, 4, "4"))
                    Text(brandPlural(R.plurals.paywall_likes, 4, "4"))
                    Text(brandString(R.string.deck_filters))
                    Text(brandString(R.string.ui_loading))
                    Text(brandString(R.string.ui_back))
                }
            }
        }
        compose.onNodeWithText("Search filters").assertExists()
        compose.onNodeWithText("Just a moment, Hamdam").assertExists()
        compose.onNodeWithText("4 left in Hamdam").assertExists()
        compose.onNodeWithText("4 people like you").assertExists()
        compose.onNodeWithText("Back").assertExists()
    }

    @Test
    fun specifiersReadAsTheServerReadsThem() {
        val s = { i: Int -> FormatSpecs.Spec(i, 's') }
        val d = { i: Int -> FormatSpecs.Spec(i, 'd') }
        assertEquals(listOf(s(1), d(2)), FormatSpecs.of("%1\$s has %2\$d"))
        assertEquals(listOf(s(1), d(2)), FormatSpecs.of("%s has %d"))
        assertEquals(emptyList<FormatSpecs.Spec>(), FormatSpecs.of("100%% sure"))
        assertEquals(listOf(s(12)), FormatSpecs.of("%12\$s"))
        assertNull("positional and ordinary mixed", FormatSpecs.of("%1\$s and %s"))
        assertNull("a stray percent", FormatSpecs.of("50% off"))
        assertNull("a trailing percent", FormatSpecs.of("all %"))
        assertNull("a conversion the app never formats", FormatSpecs.of("%x"))
        assertTrue(FormatSpecs.fit(listOf(s(2)), listOf(s(1), s(2))))
        assertTrue(FormatSpecs.fit(emptyList(), listOf(s(1))))
        assertFalse(FormatSpecs.fit(listOf(d(1)), listOf(s(1))))
        assertFalse(FormatSpecs.fit(listOf(s(3)), listOf(s(1), s(2))))
        assertTrue(FormatSpecs.keeps(listOf(s(2), s(1)), listOf(s(1), s(2))))
        assertFalse(FormatSpecs.keeps(listOf(s(2)), listOf(s(1), s(2))))
        assertTrue(FormatSpecs.keeps(emptyList(), emptyList()))
    }
}
