package app.core.screens

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.feature.card.DetailsSource
import app.core.feature.card.LocalOwnProfile
import app.core.feature.card.ProfileDetailsDialog
import app.core.i18n.AppLanguage
import app.core.i18n.Numerals
import app.core.media.PhotoImage
import app.core.model.Catalog
import app.core.model.City
import app.core.model.Distance
import app.core.model.FieldDef
import app.core.model.FieldOption
import app.core.model.Gender
import app.core.model.Intention
import app.core.model.OwnProfile
import app.core.model.Photo
import app.core.model.ProfileCard
import app.core.model.ProfileFieldValue
import app.core.model.ProfileLinks
import app.core.model.ProfilePrompt
import app.core.model.PromptDef
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.photoOrigin
import app.core.ui.components.rememberPhotoOrigin
import app.core.ui.theme.AppTheme
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.Locale

/**
 * Someone's page on its own, in Persian, with everything a page can have:
 * read down to its end at every size of phone and type, and its way in and
 * out frame by frame, from a tile, over the deck's card and from nowhere.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class ProfilePageTourTest : PictureTour() {

    private var open by mutableStateOf(false)
    private var source by mutableStateOf(DetailsSource.Deck)
    private var shown by mutableStateOf(someone)

    /** What it opens from: a tile of this width at this height of the screen; the whole window is the deck's card; null is nowhere. */
    private var tile by mutableStateOf<Dp?>(null)

    override val part get() = if (source == DetailsSource.Match) "chat" else if (tile == FULL) "deck" else if (tile != null) "tile" else ""

    @Test @Config(qualifiers = "+fa") fun pagePersianLight() = page()
    @Test @Config(qualifiers = "+fa-night") fun pagePersianDark() = page()
    @Test @Config(qualifiers = "+fa", fontScale = 1.5f) fun pagePersianLargeText() = page()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp-night") fun pagePersianSmallPhone() = page()

    /** On the day of their birthday, from the likes and from a conversation: there they show where else to find them. */
    @Test @Config(qualifiers = "+fa") fun onTheirBirthdayLight() = birthday()
    @Test @Config(qualifiers = "+fa-night") fun onTheirBirthdayDark() = birthday()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun onTheirBirthdayLargeText() = birthday()

    private fun birthday() {
        start()
        shown = someone.copy(birthday = true)
        open(DetailsSource.Likes, from = null)
        compose.onNode(hasScrollAction() and hasAnyAncestor(isDialog())).performTouchInput { swipeUp(startY = height * 0.80f, endY = height * 0.18f, durationMillis = 900) }
        compose.waitForIdle()
        write("birthday")
        compose.runOnUiThread { open = false }
        compose.waitForIdle()
        shown = someone.copy(birthday = true, links = ProfileLinks(instagram = "nazanin.draws", spotify = "playlist:37i9dQZF1DX4WYpdgoIcn6"))
        open(DetailsSource.Match, from = null)
        write("page")
        compose.onNode(hasScrollAction() and hasAnyAncestor(isDialog())).performScrollToNode(hasText(app.getString(R.string.profile_block)))
        compose.waitForIdle()
        write("links")
    }

    private fun page() {
        start()
        open(DetailsSource.Deck, from = null)
        write("page")
        val page = compose.onNode(hasScrollAction() and hasAnyAncestor(isDialog()))
        var last: Bitmap? = null
        // On to the end, a little less than a screen at a time: until a swipe changes nothing.
        for (stop in 1..MOST_STOPS) {
            page.performTouchInput { swipeUp(startY = height * 0.80f, endY = height * 0.18f, durationMillis = 900) }
            compose.waitForIdle()
            val now = screen()
            if (last?.sameAs(now) == true) break
            assertTrue("the page ends", stop < MOST_STOPS)
            save("page-$stop", now)
            last = now
        }
        page.performScrollToNode(hasText(app.getString(R.string.profile_block)))
    }

    @Test @Config(qualifiers = "+fa") fun theWayOutOfATileAndBackLight() = wayInAndOut(from = 110.dp)
    @Test @Config(qualifiers = "+fa-night") fun theWayOutOfATileAndBackDark() = wayInAndOut(from = 110.dp)
    @Test @Config(qualifiers = "+fa") fun theWayInFromNowhereLight() = wayInAndOut(from = null)

    private fun wayInAndOut(from: Dp?) {
        start()
        tile = from
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        open(if (from == null) DetailsSource.Match else DetailsSource.Likes, from)
        strip("in")
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        compose.onNode(hasContentDescription(app.getString(R.string.profile_view_close)) and hasAnyAncestor(isDialog())).performClick()
        strip("out")
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        assertTrue("closed", !open)
    }

    /** What goes with a finger: the photos half turned, one of them looked at closer with two, and the page drawn down off the screen it came from. */
    @Test @Config(qualifiers = "+fa") fun underAFingerLight() = underAFinger()
    @Test @Config(qualifiers = "+fa-night") fun underAFingerDark() = underAFinger()

    private fun underAFinger() {
        start()
        tile = 110.dp
        compose.waitForIdle()
        open(DetailsSource.Likes, 110.dp)
        val page = compose.onNode(hasScrollAction() and hasAnyAncestor(isDialog()))
        page.performTouchInput {
            down(Offset(width * 0.25f, height * 0.5f))
            repeat(10) { moveBy(Offset(width * 0.045f, 0f), delayMillis = 16) }
        }
        compose.waitForIdle()
        write("turning")
        page.performTouchInput { up() }
        compose.waitForIdle()
        val second = hasContentDescription(app.getString(R.string.profile_view_photo, Numerals.format(2, AppLanguage.FA), Numerals.format(6, AppLanguage.FA)))
        page.performScrollToNode(second)
        compose.onNode(second).performTouchInput {
            down(0, center - Offset(60f, 0f))
            down(1, center + Offset(60f, 0f))
            repeat(10) {
                updatePointerBy(0, Offset(-6f, 0f))
                updatePointerBy(1, Offset(6f, 0f))
                move(delayMillis = 16)
            }
        }
        compose.waitForIdle()
        write("closer")
        compose.onNode(second).performTouchInput {
            up(0)
            up(1)
        }
        compose.waitForIdle()
        page.performScrollToIndex(0)
        compose.waitForIdle()
        page.performTouchInput {
            down(Offset(width * 0.5f, height * 0.4f))
            repeat(20) { moveBy(Offset(0f, 8.dp.toPx()), delayMillis = 16) }
        }
        compose.waitForIdle()
        write("pulled")
        page.performTouchInput { up() }
        compose.waitForIdle()
        assertTrue("closed", !open)
    }

    /** Over the deck's own card the photo is there already: from the first frame to the last not one pixel of it moves. */
    @Test @Config(qualifiers = "+fa") fun overTheDecksCardThePhotoStandsStillLight() = overTheCard()
    @Test @Config(qualifiers = "+fa-night") fun overTheDecksCardThePhotoStandsStillDark() = overTheCard()

    private fun overTheCard() {
        start()
        tile = FULL
        compose.waitForIdle()
        val before = middle(screen())
        compose.mainClock.autoAdvance = false
        open(DetailsSource.Deck, FULL)
        val frames = strip("over")
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        frames.forEachIndexed { i, frame -> assertSame("frame $i", before, middle(frame)) }
        assertSame("landed", before, middle(screen()))
    }

    /** The same picture, but for what blending two of the same rounds off. */
    private fun assertSame(what: String, before: List<Int>, now: List<Int>) {
        fun parts(pixel: Int) = listOf(pixel shr 16 and 0xFF, pixel shr 8 and 0xFF, pixel and 0xFF)
        val furthest = before.zip(now).maxOf { (a, b) -> parts(a).zip(parts(b)).maxOf { (x, y) -> kotlin.math.abs(x - y) } }
        assertTrue("$what: $furthest", furthest <= 2)
    }

    /** The photo's own middle, clear of the words, the bars and the shades. */
    private fun middle(frame: Bitmap): List<Int> {
        val left = frame.width / 4
        val top = frame.height * 3 / 10
        return List(PROBES) { i -> frame.getPixel(left + (i % 10) * frame.width / 20, top + i / 10 * frame.height / 100) }
    }

    /** The first half second or so of what has just begun, every other frame. */
    private fun strip(name: String): List<Bitmap> = List(FRAMES) { i ->
        compose.mainClock.advanceTimeBy(if (i == 0) 16L else 48L)
        screen().also { save("$name-${"%02d".format(Locale.ROOT, i)}", it) }
    }

    private fun open(source: DetailsSource, from: Dp?) {
        this.source = source
        if (from == null) compose.runOnUiThread { open = true } else compose.onNodeWithTag(TILE).performClick()
        if (compose.mainClock.autoAdvance) compose.waitForIdle() else compose.mainClock.advanceTimeByFrame()
    }

    private fun start() = show(faces) {
        CompositionLocalProvider(LocalOwnProfile provides { reader }) { Host() }
    }

    @Composable
    private fun Host() {
        val origins = LocalPhotoOrigins.current
        Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) {
            tile?.let { width ->
                val origin = rememberPhotoOrigin()
                val full = width == FULL
                val shape = if (full) 0.dp else 18.dp
                PhotoImage(
                    someone.photos.first(),
                    contentDescription = null,
                    alignment = Alignment.TopCenter,
                    modifier = (if (full) Modifier.fillMaxSize() else Modifier.offset(30.dp, 420.dp).size(width, width * 4 / 3))
                        .testTag(TILE)
                        .photoOrigin(origin, shape)
                        .clip(RoundedCornerShape(shape))
                        // No ripple: it would darken the photo that has to stay as it is.
                        .clickable(interactionSource = null, indication = null) {
                            origins.leaveFrom(origin)
                            open = true
                        },
                )
            }
        }
        if (open) {
            ProfileDetailsDialog(
                card = shown,
                catalog = catalog,
                source = source,
                onDismiss = { open = false },
                onPass = { open = false },
                onLike = { open = false },
                onSuperlike = if (source == DetailsSource.Deck) ({ open = false }) else null,
                onLikeItem = {},
                onMessage = if (source == DetailsSource.Deck) ({ }) else null,
                onReport = {},
                onBlock = {},
            )
        }
    }

    internal companion object {
        private const val TILE = "tile"
        private const val FRAMES = 14
        private const val PROBES = 100
        private const val MOST_STOPS = 14
        private val FULL = 411.dp

        /** The six photos of [someone], for [show]. */
        val faces = (1..6).associate { "910$it" to "people/page-$it.jpg" }

        val catalog = Catalog(
            fields = listOf(
                FieldDef(1, "height", "قد", "number", min = 120, max = 230, unit = "cm"),
                FieldDef(2, "education", "تحصیلات", "single", options = listOf(FieldOption(21, "کارشناسی"), FieldOption(22, "کارشناسی ارشد"))),
                FieldDef(3, "smoking", "سیگار", "single", options = listOf(FieldOption(31, "نمی‌کشم"), FieldOption(32, "گاهی"))),
                FieldDef(4, "kids", "بچه", "single", options = listOf(FieldOption(41, "بچه ندارم"), FieldOption(42, "بچه دارم"))),
                FieldDef(5, "personality", "شخصیت", "single", options = listOf(FieldOption(51, "درون‌گرا"), FieldOption(52, "برون‌گرا"))),
                FieldDef(6, "birth_month", "ماه تولد", "single", options = listOf(FieldOption(61, "مهر"), FieldOption(62, "دی"))),
                FieldDef(7, "languages", "زبان‌ها", "multi", options = listOf(FieldOption(71, "فارسی"), FieldOption(72, "ترکی"), FieldOption(73, "انگلیسی"))),
                FieldDef(
                    8, "interests", "علاقه‌ها", "multi",
                    options = listOf("کتاب", "کوه‌نوردی", "عکاسی", "سینما", "آشپزی", "موسیقی سنتی", "سفر").mapIndexed { i, label -> FieldOption(81 + i, label) },
                ),
            ),
            prompts = listOf(
                PromptDef(1, "بهترین سفری که رفتم…"),
                PromptDef(2, "یه روز عالی یعنی…"),
                PromptDef(3, "با صدای خودم…", category = "voice"),
                PromptDef(4, "محاله باهام موافق باشی که…"),
            ),
        )

        /** Someone who filled in everything. */
        val someone = ProfileCard(
            id = "ssomeone5kq2a",
            v = 1,
            name = "نازنین",
            age = 27,
            gender = Gender.Woman,
            verified = true,
            intention = Intention.Serious,
            job = "معمار",
            about = "روزها خونه می‌کشم و شب‌ها کتاب می‌خونم. آخر هفته‌ها اگه تو کوه نباشم، دنبال یه کافه‌ی دنجم که چایش خوب باشه.",
            city = City(112931, "تهران", "IR"),
            distance = Distance(4),
            activeRecently = true,
            photos = (1..6).map { Photo("910$it", 1080, if (it % 2 == 0) 1130 else 1404, "LEHV6nWB2yk8pyo0adR*.7kCMdnj", "https://media.example.com/p/910$it/1/1080.webp") },
            prompts = listOf(
                ProfilePrompt(3, null, audioMs = 23_000, audioUrl = "https://media.example.com/a/9101/1.m4a"),
                ProfilePrompt(1, "یه هفته بی‌برنامه تو جاده‌ی چالوس"),
                ProfilePrompt(2, "کتاب‌فروشی‌های انقلاب، یه چای داغ و پیاده‌روی تا میدون فردوسی وقتی تازه بارون اومده"),
                ProfilePrompt(4, "قرمه‌سبزی روز دوم از روز اول خوشمزه‌تره"),
            ),
            fields = listOf(
                ProfileFieldValue(1, number = 168),
                ProfileFieldValue(2, option = 22),
                ProfileFieldValue(3, option = 31),
                ProfileFieldValue(4, option = 41),
                ProfileFieldValue(5, option = 51),
                ProfileFieldValue(6, option = 61),
                ProfileFieldValue(7, options = listOf(71, 73)),
                ProfileFieldValue(8, options = listOf(81, 82, 83, 85, 87)),
            ),
        )

        /** The one who reads the page, with some of it in common. */
        val reader = OwnProfile(
            id = "rreader2kq7xm",
            name = "آرش",
            intention = Intention.Serious,
            fields = listOf(ProfileFieldValue(3, option = 31), ProfileFieldValue(7, options = listOf(71, 73)), ProfileFieldValue(8, options = listOf(82, 87))),
        )
    }
}
