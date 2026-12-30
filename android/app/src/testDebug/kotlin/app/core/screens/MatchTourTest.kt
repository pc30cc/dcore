package app.core.screens

import android.app.ActivityManager
import android.app.LocaleManager
import android.graphics.Bitmap
import android.os.LocaleList
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.BuildConfig
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.brand.AppBrand
import app.core.feature.match.LocalMatchMessages
import app.core.feature.match.MatchMessages
import app.core.feature.match.MatchMoment
import app.core.feature.match.MatchPhoto
import app.core.feature.match.matchOpeners
import app.core.feature.requests.LetterFacts
import app.core.feature.requests.MessageLetter
import app.core.feature.requests.letterOpeners
import app.core.i18n.LocalAppName
import app.core.media.LocalRemoteImages
import app.core.media.PhotoImage
import app.core.model.Catalog
import app.core.model.PeerSummary
import app.core.model.Photo
import app.core.model.ProfileCard
import app.core.model.SentRequest
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.sync.RequestSendResult
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.PhotoScrimBottom
import app.core.ui.components.glassSource
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.theme.AppTheme
import app.core.ui.theme.BarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Templates
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Instant
import java.util.Locale

/**
 * The match and the message over a photo in the states the app's own tour
 * does not stop at: the cards on their way, the keyboard up, less motion, a
 * long name, no photo of one's own; the letter with text, over a white
 * photo, while it folds and flies, landed, refused, and without messages
 * left; both on a phone that may not blur. Each on a page of its own, on
 * small phones and with large text too.
 *
 * With `SCREENS_DIR` set the screens are written there as PNGs
 * (`<store>-<language>-<theme>-<size>-<name>.png`); without it the test only
 * walks through them. `GALLERY_PHOTOS`, `SCREENS_TEMPLATE` and
 * `SCREENS_FONT_SCALE` as in [ScreenTourTest].
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-xhdpi")
class MatchTourTest {

    @get:Rule(order = 0) val fontScale = TourFontScale()
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val language: String get() = app.resources.configuration.locales[0].language
    private val outDir: File? = System.getenv("SCREENS_DIR")?.takeIf { it.isNotBlank() }?.let(::File)
    private var view: View? = null
    private var shot = 0

    // Each with the blurhash of the picture the tour shows for it, where there is one.
    private val her: ProfileCard get() = SampleData.people.first { it.photos.firstOrNull()?.id == HERS }.let { card -> card.copy(photos = card.photos.map(::hashed)) }
    private val mine: MatchPhoto get() = MatchPhoto.Remote(hashed(SampleData.people.first().photos.first().copy(id = MINE, url = "https://media.example.com/p/$MINE/1/640.webp")))

    private fun hashed(photo: Photo): Photo = TourPhotos.blurhashFor(photo.id)?.let { photo.copy(blurhash = it) } ?: photo

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
        TourPhotos.photoAliases = emptyMap()
    }

    // MARK: - The match

    @Test fun matchLight() = matchStates()
    @Test @Config(qualifiers = "+night") fun matchDark() = matchStates()
    @Test @Config(qualifiers = "fa-w360dp-h640dp-xhdpi") fun matchSmallPhone() = matchStates()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun matchSmallestPhoneLargeText() = matchStates()
    @Test @Config(fontScale = 1.5f) fun matchLargeText() = matchStates()
    @Test @Config(qualifiers = "en-w411dp-h891dp-xhdpi") fun matchEnglish() = matchStates()
    @Test @Config(qualifiers = "fa-w891dp-h411dp-land-xhdpi") fun matchOnItsSide() = matchStates()
    @Test @Config(qualifiers = "fa-w800dp-h1280dp-mdpi") fun matchOnATablet() = matchStates()

    private fun matchStates() {
        match()
        shoot("match")
        keyboard(if (app.resources.configuration.screenHeightDp < 500) 190 else 300)
        shoot("match-keyboard")
        compose.onNode(hasSetTextAction()).performTextInput(typed())
        shoot("match-keyboard-typed")
        keyboard(0)
        shoot("match-typed")
    }

    /** The two cards on their way, the heart's landing and the burst, frame by frame. */
    @Test fun matchFrames() {
        compose.mainClock.autoAdvance = false
        match(settle = false)
        var at = 0L
        for (stop in listOf(120L, 240L, 340L, 440L, 560L, 760L, 1_000L, 1_500L)) {
            compose.mainClock.advanceTimeBy(stop - at)
            at = stop
            shoot("match-at-%04d".format(Locale.ROOT, stop), settle = false)
        }
    }

    @Test fun matchLessMotion() {
        match(reduced = true)
        shoot("match-less-motion")
    }

    @Test fun matchLongNameNoPhoto() {
        match(name = "سیده فاطمه‌زهرا نازنین", alone = true)
        shoot("match-long-name")
    }

    @Test @Config(qualifiers = "fa-w360dp-h640dp-xhdpi", fontScale = 1.3f) fun matchLongNameSmallPhone() {
        match(name = "سیده فاطمه‌زهرا نازنین", alone = true)
        shoot("match-long-name")
    }

    /** White photos under the white words ([BRIGHT], where the folder has one). */
    @Test fun matchOverBrightPhotos() {
        match(aliases = mapOf(MINE to BRIGHT, HERS to BRIGHT))
        shoot("match-bright")
    }

    /** A phone that may not blur: the photos' own soft colours are the light. */
    @Test fun matchWithoutBlur() {
        match(blur = false)
        shoot("match-no-blur")
    }

    private fun match(name: String? = null, alone: Boolean = false, reduced: Boolean = false, settle: Boolean = true, aliases: Map<String, String> = people, blur: Boolean = true) {
        TourPhotos.photoAliases = aliases
        val card = her.let { if (name != null) it.copy(name = name) else it }
        val photo = if (alone) null else mine
        start(aliases, reduced, blur) { catalog ->
            CompositionLocalProvider(LocalMatchMessages provides MatchMessages { _, _ -> }) {
                MatchMoment(
                    card, photo, onSendMessage = {}, onDismiss = {}, conversationId = "777", openers = matchOpeners(card, catalog),
                    shared = app.resources.getString(R.string.match_shared_city, card.city?.name.orEmpty()),
                )
            }
        }
        if (settle) bars()
    }

    // MARK: - The message over a photo

    @Test fun letterLight() = letterStates()
    @Test @Config(qualifiers = "+night") fun letterDark() = letterStates()
    @Test @Config(qualifiers = "fa-w360dp-h640dp-xhdpi") fun letterSmallPhone() = letterStates()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun letterSmallestPhoneLargeText() = letterStates()
    @Test @Config(fontScale = 1.5f) fun letterLargeText() = letterStates()
    @Test @Config(qualifiers = "en-w411dp-h891dp-xhdpi") fun letterEnglish() = letterStates()
    @Test @Config(qualifiers = "fa-w800dp-h1280dp-mdpi") fun letterOnATablet() = letterStates()

    private fun letterStates() {
        letter()
        shoot("letter")
        keyboard(300)
        shoot("letter-keyboard")
        compose.onNode(hasSetTextAction()).performTextInput(typed())
        shoot("letter-keyboard-typed")
        compose.onNode(hasSetTextAction()).performTextInput((1..12).joinToString("") { " ${typed()}" })
        shoot("letter-keyboard-long")
    }

    /** White words on the glass over a white photo: what the contrast is measured on. */
    @Test fun letterOverABrightPhoto() {
        letter(aliases = mapOf(HERS to BRIGHT))
        shoot("letter-bright")
    }

    /** A phone that may not blur: the sheet is dark instead of glass, everything else is the same. */
    @Test fun letterWithoutBlur() {
        letter(blur = false)
        shoot("letter-no-blur")
    }

    /** The sheet's way in, then the paper, the envelope, the flight and the landing, frame by frame. */
    @Test fun letterFrames() {
        compose.mainClock.autoAdvance = false
        letter(settle = false)
        frames("letter-in", listOf(48L, 112L, 192L, 400L))
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        bars()
        compose.onNode(hasSetTextAction()).performTextInput(typed())
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        compose.onNodeWithContentDescription(str(R.string.request_send)).performClick()
        frames("letter-out", listOf(100L, 200L, 330L, 460L, 580L, 700L, 820L, 940L, 1_060L, 1_180L, 1_300L, 1_420L, 1_560L, 2_000L))
        compose.mainClock.autoAdvance = true
    }

    @Test fun letterWithoutMessagesLeft() {
        letter(LetterFacts(fact = null, left = 0, resetsAt = Instant.parse("2026-01-01T20:30:00Z")))
        shoot("letter-none")
    }

    /** Used up while writing: the text stays, more can be bought. */
    @Test @Config(qualifiers = "+night") fun letterRefused() = answered(RequestSendResult.OutOfQuota(Instant.parse("2026-01-01T20:30:00Z"), canBuy = true), "letter-quota")
    @Test fun letterOffline() = answered(RequestSendResult.Failed(offline = true), "letter-offline")
    @Test fun letterAlreadySent() = answered(RequestSendResult.AlreadySent, "letter-already")

    /** Over the full profile, where the photo may have scrolled away: she is in the sheet too. */
    @Test fun letterOverTheProfile() {
        letter(onDeck = false)
        shoot("letter-profile")
    }

    private fun answered(answer: RequestSendResult, name: String) {
        letter(answer = answer)
        compose.onNode(hasSetTextAction()).performTextInput(typed())
        compose.onNodeWithContentDescription(str(R.string.request_send)).performClick()
        shoot(name)
    }

    private fun frames(name: String, stops: List<Long>) {
        var at = 0L
        for (stop in stops) {
            compose.mainClock.advanceTimeBy(stop - at)
            at = stop
            shoot("$name-%04d".format(Locale.ROOT, stop), settle = false)
        }
    }

    private fun letter(
        facts: LetterFacts? = null,
        aliases: Map<String, String> = people,
        answer: RequestSendResult = RequestSendResult.Sent(SentRequest("1", PeerSummary(id = "a", name = "a"), "a", at = Instant.EPOCH)),
        onDeck: Boolean = true,
        settle: Boolean = true,
        blur: Boolean = true,
    ) {
        TourPhotos.photoAliases = aliases
        val card = her
        start(aliases, blur = blur) { catalog ->
            val page = rememberGlassBackdrop()
            Page(card, page)
            MessageLetter(
                card, page,
                onClosed = {},
                maxLength = 500,
                bars = if (onDeck) BarIcons(lightStatus = true, lightNavigation = true, ownNavigationGround = true) else null,
                facts = facts ?: LetterFacts(letterOpeners(card, catalog), app.resources.getString(R.string.match_shared_city, card.city?.name.orEmpty()), left = 3),
                send = { _, _ -> answer },
            )
        }
        if (settle) bars()
    }

    /** A page as the deck's: the photo to its edges, the name over its foot, the actions under it. */
    @Composable
    private fun Page(card: ProfileCard, page: GlassBackdrop) {
        val t = AppTheme.template
        Box(Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize().glassSource(page)) {
                PhotoImage(card.photos.first(), null, Modifier.fillMaxSize(), alignment = Alignment.TopCenter)
                PhotoScrimBottom(Modifier.align(Alignment.BottomCenter).fillMaxWidth().fillMaxHeight(0.56f))
                Column(Modifier.align(Alignment.BottomStart).padding(start = 20.dp, bottom = NAVIGATION.dp + 190.dp)) {
                    Text("${card.name}، ۲۷", style = t.type.display, color = Color.White)
                    Text(card.city?.name.orEmpty(), style = t.type.body, color = Color.White)
                }
            }
            Row(Modifier.align(Alignment.BottomCenter).padding(bottom = NAVIGATION.dp + 90.dp), horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                repeat(3) { Box(Modifier.size(64.dp).background(Color.White.copy(alpha = 0.7f), CircleShape)) }
            }
        }
    }

    // MARK: - Helpers

    private val people = mapOf(MINE to "people/p-arash.jpg", HERS to "people/p-mahsa.jpg")

    private fun str(id: Int): String = app.resources.getString(id)
    private fun typed(): String = if (language == "fa") "سلام! عکس کوهت عالیه، کجا بود؟" else "Hi! Your mountain photo is great, where was it?"

    private fun start(aliases: Map<String, String>, reduced: Boolean = false, blur: Boolean = true, content: @Composable (Catalog) -> Unit) {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        // The theme blurs glass only on a phone with memory for it, and Robolectric reports none.
        shadowOf(app.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { totalMem = if (blur) 8L shl 30 else 2L shl 30 })
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags(language)
        val graph = app.graph
        check(graph.api is SampleApi) { "the tour runs on the sample backend" }
        TourPhotos.photoAliases = aliases
        TourPhotos.install(app)
        val catalog = SampleData.config(BuildConfig.STORE, language, version = 1).catalog
        val template = TourPhotos.template ?: Templates.of(if (dark) Templates.NEON else Templates.WHITE)
        compose.runOnUiThread { WindowCompat.setDecorFitsSystemWindows(compose.activity.window, false) }
        compose.setContent {
            view = LocalView.current
            AppTheme(template = template) {
                val less = if (reduced) true else LocalReducedMotion.current
                CompositionLocalProvider(
                    LocalAppGraph provides graph,
                    LocalAppName provides AppBrand.appName,
                    LocalRemoteImages provides TourPhotos.enabled,
                    LocalReducedMotion provides less,
                ) { content(catalog) }
            }
        }
    }

    private val dark: Boolean get() = app.resources.configuration.isNightModeActive

    private fun bars() = keyboard(0)

    /** The bars of a phone with a navigation pill, and a keyboard [height] dp tall (0: down). */
    private fun keyboard(height: Int) {
        val density = compose.density.density
        compose.runOnUiThread {
            val insets = WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, (STATUS * density).toInt(), 0, 0))
                .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, (NAVIGATION * density).toInt()))
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, (height * density).toInt()))
                .setVisible(WindowInsetsCompat.Type.ime(), height > 0)
                .build()
            ViewCompat.dispatchApplyWindowInsets(view!!, insets)
        }
        compose.waitForIdle()
    }

    private fun shoot(name: String, settle: Boolean = true) {
        if (settle) compose.waitForIdle()
        val dir = outDir ?: return
        dir.mkdirs()
        val configuration = app.resources.configuration
        val look = (TourPhotos.template?.id ?: if (dark) "dark" else "light") +
            "-${configuration.screenWidthDp}x${configuration.screenHeightDp}" +
            (if (configuration.fontScale > 1f) String.format(Locale.ROOT, "-text%.1f", configuration.fontScale) else "")
        val file = File(dir, String.format(Locale.ROOT, "%s-%s-%s-%02d-%s.png", BuildConfig.STORE, language, look, ++shot, name))
        val bitmap = compose.onAllNodes(isRoot())[0].captureToImage().asAndroidBitmap()
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private companion object {
        const val MINE = "8001"
        const val HERS = "9111"
        const val BRIGHT = "people/p-bright.jpg"
        const val STATUS = 32
        const val NAVIGATION = 24
    }
}
