package app.core.screens

import android.graphics.Canvas
import android.view.WindowManager
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.brand.LocalMarket
import app.core.brand.Market
import app.core.feature.auth.DialCountry
import app.core.feature.auth.PhoneNumbers
import app.core.feature.hide.HideEntryRow
import app.core.feature.hide.HideForm
import app.core.feature.hide.HideOfferPage
import app.core.feature.hide.HidePause
import app.core.feature.hide.HideRefusal
import app.core.feature.hide.HideSteps
import app.core.feature.hide.HideWord
import app.core.feature.hide.HiddenList
import app.core.feature.hide.HiddenPerson
import app.core.feature.hide.HiddenScreen
import app.core.feature.onboarding.OnboardingStep
import app.core.feature.onboarding.OnboardingSteps
import app.core.feature.onboarding.SignUpGuest
import app.core.feature.onboarding.SignUpStage
import app.core.feature.onboarding.SignUpTheme
import app.core.model.HiddenContactsConfig
import app.core.model.Id
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowWindowManagerImpl
import java.time.Duration
import java.time.Instant
import java.time.LocalDate

/**
 * «پنهان از آشناها», for somebody to look at: the page empty and with people
 * on it, everything that can be wrong with a number, a day and a list, what
 * is asked before somebody comes off it, and the offer in sign-up between
 * its neighbours. In both looks, on a small phone and with large letters.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class HideTourTest : PictureTour() {

    @get:Rule(order = 2) val folder = TemporaryFolder()

    override var part = ""
    private var stage: SignUpStage? = null

    @After
    fun close() {
        stage?.model?.viewModelScope?.cancel()
    }

    // MARK: - What is shown

    private val now = Instant.parse("2026-12-30T15:14:00Z")
    private val today = LocalDate.of(2026, 12, 30)
    private val iran = PhoneNumbers.country("IR")!!
    private var list by mutableStateOf(HiddenList())
    private var form by mutableStateOf(HideForm(iran))
    private var limits by mutableStateOf(HiddenContactsConfig(enabled = true))

    private fun person(id: String, name: String?, tail: String?, days: Long) = HiddenPerson(id, id, now.minus(Duration.ofDays(days)), name, tail)

    private val few = listOf(
        person("4", "داداش", "67", 0),
        person("3", "خاله مهین", "12", 1),
        person("2", null, null, 4),
        person("1", "رئیس شرکت قبلی", "90", 40),
    )

    private val coming = HiddenPerson("new", null, now, "همسایه‌ی بالایی", "31")

    /** The page's buttons move the pictures' own state, no server is behind them. */
    private inner class Hand : HideSteps {
        override fun write() { form = form.copy(open = true) }
        override fun numberChanged(input: String) { form = form.copy(number = input) }
        override fun countryChanged(country: DialCountry) { form = form.copy(country = country) }
        override fun nameChanged(name: String) { form = form.copy(name = name) }
        override fun send() = Unit
        override fun closed() { form = HideForm(form.country) }
        override fun unhide(id: Id) = Unit
        override fun unhideAll() = Unit
        override fun call(id: Id, name: String?) = Unit
        override fun again(refused: HideWord.Refused) = told(refused)
        override fun told(word: HideWord) { list = list.copy(words = list.words - word) }
        override fun read() = Unit
    }

    private fun page(countries: List<String> = listOf("IR")) = show(emptyMap()) {
        CompositionLocalProvider(LocalMarket provides Market(countries)) {
            HiddenScreen(list, form, limits, Hand(), onContacts = {}, onBack = {}, now = now, today = today)
        }
    }

    private fun shot(name: String, change: () -> Unit = {}) {
        compose.runOnUiThread(change)
        settled()
        write(name)
    }

    /** What waits for the page before it moves (the curtain) has moved too. */
    private fun settled() {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(600)
        compose.waitForIdle()
    }

    private fun text(id: Int, vararg args: Any) = app.getString(id, *args)

    private fun refused(why: HideRefusal, name: String? = "داداش") = HideWord.Refused(1, why, name, "+989120000067")

    // MARK: - The page

    @Test @Config(qualifiers = "+fa") fun pageLight() = pages()
    @Test @Config(qualifiers = "+fa-night") fun pageDark() = pages()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp") fun pageSmallPhone() = pages()
    @Test @Config(qualifiers = "+fa-w360dp-h740dp", fontScale = 1.5f) fun pageLargeText() = pages("360dp-")
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun pageSmallPhoneLargeText() = pages()
    @Test @Config(qualifiers = "+en") fun pageEnglish() = pages("english-")
    @Test @Config(qualifiers = "+tr-w360dp-h740dp") fun pageTurkish() = pages("turkish-")

    private fun pages(kind: String = "") {
        part = "page-$kind"
        page()
        shot("waiting")
        shot("empty") { list = HiddenList(people = emptyList()) }
        shot("people") { list = HiddenList(people = few) }
        shot("coming") { list = HiddenList(people = few, coming = listOf(coming)) }
        shot("done") { list = HiddenList(people = listOf(coming.copy(id = "5", key = "5")) + few, words = listOf(HideWord.Done(1)), last = 1) }
        compose.mainClock.advanceTimeBy(20_000)
        compose.onNodeWithText(text(R.string.hide_know)).performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText(text(R.string.hide_know_number)).performScrollTo()
        shot("know")
    }

    // MARK: - When not everything goes well

    @Test @Config(qualifiers = "+fa") fun troubleLight() = troubles()
    @Test @Config(qualifiers = "+fa-night") fun troubleDark() = troubles()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun troubleSmallPhoneLargeText() = troubles()

    private fun troubles() {
        part = "trouble-"
        page()
        shot("offline-nothing-known") { list = HiddenList(unread = HideRefusal.Offline) }
        shot("offline") { list = HiddenList(people = few, unread = HideRefusal.Offline) }
        shot("unread") { list = HiddenList(people = few, unread = HideRefusal.Failed) }
        shot("few-left-today") { list = HiddenList(people = few, spent = 17, day = today) }
        shot("none-left-today") { list = HiddenList(people = few, pause = HidePause(Instant.parse("2026-12-31T00:00:00Z"), HideRefusal.Day)) }
        shot("asked-too-often") { list = HiddenList(people = few, pause = HidePause(now.plusSeconds(40), HideRefusal.Often)) }
        shot("few-left-in-all") {
            list = HiddenList(people = few)
            limits = limits.copy(max = 5)
        }
        shot("full") {
            list = HiddenList(people = few, words = listOf(refused(HideRefusal.Full)))
            limits = limits.copy(max = 4)
        }
        limits = HiddenContactsConfig(enabled = true)
        for (why in listOf(HideRefusal.Own, HideRefusal.Number, HideRefusal.Offline, HideRefusal.Failed, HideRefusal.Day, HideRefusal.Off)) {
            shot("refused-${why.name.lowercase()}") { list = HiddenList(people = few, words = listOf(refused(why))) }
        }
        shot("refused-unnamed") { list = HiddenList(people = few, words = listOf(refused(HideRefusal.Offline, null))) }
        shot("stayed") { list = HiddenList(people = few, words = listOf(HideWord.Stayed(2, HideRefusal.Offline, "3"))) }
        shot("off") { list = HiddenList(people = few, unread = HideRefusal.Off) }
    }

    // MARK: - A row

    @Test @Config(qualifiers = "+fa") fun rowLight() = row()
    @Test @Config(qualifiers = "+fa-night") fun rowDark() = row()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun rowSmallPhoneLargeText() = row()

    private fun row() {
        part = "row-"
        list = HiddenList(people = few)
        page()
        val name = few[1].name!!
        compose.onNodeWithText(name).performScrollTo()
        for ((way, share) in listOf("right" to 0.16f, "right-far" to 0.5f, "left-far" to -0.5f)) {
            compose.onNodeWithText(name).performTouchInput {
                down(center)
                repeat(10) { moveBy(Offset(share * 411f * density / 10f, 0f)) }
            }
            shot("swipe-$way")
            compose.onNodeWithText(name).performTouchInput { up() }
            compose.waitForIdle()
            if (way != "right") {
                shot("asked-$way")
                compose.onNodeWithText(text(R.string.hide_ask_no)).performClick()
                compose.waitForIdle()
            }
        }
        compose.onNodeWithContentDescription(text(R.string.action_more)).performClick()
        menu("menu-all")
        compose.onNodeWithText(text(R.string.hide_remove_all)).performClick()
        shot("ask-all")
        compose.onNodeWithText(text(R.string.hide_ask_all_no)).performClick()
        compose.waitForIdle()
        compose.onNodeWithText(name).performScrollTo().performClick()
        menu("menu")
        compose.onNodeWithText(text(R.string.hide_name_change)).performClick()
        shot("name")
    }

    /** A menu is no window of its own as a dialog is: it is drawn over the picture where it stands. */
    private fun menu(name: String) {
        compose.waitForIdle()
        val picture = screen()
        val popup = Shadow.extract<ShadowWindowManagerImpl>(compose.activity.windowManager).views.last()
        val at = popup.layoutParams as WindowManager.LayoutParams
        Canvas(picture).run {
            translate(at.x.toFloat(), at.y.toFloat())
            popup.draw(this)
        }
        save(name, picture)
    }

    // MARK: - The number

    @Test @Config(qualifiers = "+fa") fun numberLight() = number()
    @Test @Config(qualifiers = "+fa-night") fun numberDark() = number()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp") fun numberSmallPhone() = number()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun numberSmallPhoneLargeText() = number()

    private fun number() {
        part = "number-"
        list = HiddenList(people = few)
        page()
        numbers()
    }

    /** An app for several countries: the code stands before the number, with its flag. */
    @Test @Config(qualifiers = "+fa") fun numberSeveralCountries() {
        part = "number-several-"
        list = HiddenList(people = few)
        page(countries = emptyList())
        numbers()
    }

    private fun numbers() {
        shot("empty") { form = form.copy(open = true) }
        shot("begun") { form = form.copy(number = "0912345") }
        shot("home-phone") { form = form.copy(number = "02188000000") }
        shot("whole") { form = form.copy(number = "09123456767", name = "داداش") }
        shot("sent") { form = form.copy(sent = 1) }
        shot("own") { form = form.copy(sent = null, refusal = HideRefusal.Own) }
        shot("offline") { form = form.copy(refusal = HideRefusal.Offline) }
        shot("day") {
            form = form.copy(refusal = HideRefusal.Day)
            list = list.copy(pause = HidePause(Instant.parse("2026-12-31T00:00:00Z"), HideRefusal.Day))
        }
        shot("instead") {
            list = list.copy(pause = null)
            form = HideForm(iran, open = true, instead = true)
        }
    }

    // MARK: - Settings

    @Test @Config(qualifiers = "+fa") fun settingsLight() = settings()
    @Test @Config(qualifiers = "+fa-night") fun settingsDark() = settings()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun settingsSmallPhoneLargeText() = settings()

    /** The row beside the ones of the privacy sheet, which the app opens it from. */
    private fun settings() {
        part = "settings-"
        show(emptyMap()) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg).padding(Space.gutter)) {
                SettingsGroup {
                    SettingsRow(text(R.string.settings_snooze), icon = AppIcons.Clock, tint = AppTheme.template.tints.violet)
                    HideEntryRow(list) {}
                    SettingsRow(text(R.string.blocked_title), icon = AppIcons.Shield, tint = AppTheme.template.tints.rose, divider = true, onClick = {})
                }
            }
        }
        shot("nobody")
        shot("four") { list = HiddenList(people = few) }
        shot("failed") { list = HiddenList(people = few, words = listOf(refused(HideRefusal.Offline))) }
    }

    // MARK: - Sign-up

    @Test @Config(qualifiers = "+fa") fun offerLight() = offer()
    @Test @Config(qualifiers = "+fa-night") fun offerDark() = offer()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp") fun offerSmallPhone() = offer()
    @Test @Config(qualifiers = "+fa-w360dp-h740dp", fontScale = 1.5f) fun offerLargeText() = offer("360dp-")
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun offerSmallPhoneLargeText() = offer()
    @Test @Config(qualifiers = "+tr-w360dp-h740dp") fun offerTurkish() = offer("turkish-")

    /** The page where it will stand: between the last question and the first photo. */
    private fun offer(kind: String = "") {
        part = "offer-$kind"
        val at = SignUpStage(folder.newFolder()).also { stage = it }
        val guest = SignUpGuest("hide", OnboardingStep.Photos) { done -> HideOfferPage(list, form, Hand(), onContacts = {}, onDone = done, now = now, today = today) }
        var state by mutableStateOf(at.at(OnboardingStep.Intention, 5))
        list = HiddenList(people = emptyList())
        show(emptyMap()) {
            CompositionLocalProvider(LocalMarket provides Market(listOf("IR"))) {
                SignUpTheme { OnboardingSteps(state, at.model, listOf(guest), back = {}) }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodes(hasText(text(R.string.onboarding_continue))).fetchSemanticsNodes().isNotEmpty() }
        shot("before")
        shot("nobody") { state = at.at(guest.stop, 6) }
        compose.onNodeWithText(text(R.string.hide_offer_add)).performClick()
        shot("ways")
        compose.onNodeWithText(text(R.string.hide_write)).performClick()
        shot("write")
        shot("coming") {
            form = HideForm(iran)
            list = HiddenList(people = emptyList(), coming = listOf(coming))
        }
        shot("one") { list = HiddenList(people = few.take(1), words = listOf(HideWord.Done(1)), last = 1) }
        shot("four") { list = HiddenList(people = few, words = listOf(HideWord.There(2)), last = 2) }
        shot("day") { list = HiddenList(people = few, pause = HidePause(Instant.parse("2026-12-31T00:00:00Z"), HideRefusal.Day)) }
        shot("day-nobody") { list = list.copy(people = emptyList()) }
        shot("after") { state = at.at(OnboardingStep.Photos, 7) }
    }

    // MARK: - The curtain

    @Test @Config(qualifiers = "+fa") fun curtainLight() = curtain()
    @Test @Config(qualifiers = "+fa-night") fun curtainDark() = curtain()

    /** Open while nobody is on the list, drawn for the first who is, and again for everybody after them. */
    private fun curtain() {
        part = "curtain-"
        list = HiddenList(people = emptyList())
        compose.mainClock.autoAdvance = false
        page()
        frames("open", 600)
        compose.runOnUiThread { list = HiddenList(people = few.drop(1)) }
        frames("drawn", 100, 200, 350, 550, 1_000)
        compose.runOnUiThread { list = HiddenList(people = few) }
        frames("again", 160, 320, 520, 760, 1_300)
        compose.mainClock.autoAdvance = true
    }

    private fun frames(name: String, vararg at: Int) {
        var passed = 0
        for (ms in at) {
            compose.mainClock.advanceTimeBy((ms - passed).toLong())
            passed = ms
            write("$name-$ms")
        }
    }
}
