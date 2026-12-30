package app.core.screens

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.common.Clock
import app.core.feature.card.LocalOwnProfile
import app.core.feature.social.BUBBLE_TAG_PREFIX
import app.core.feature.social.LINE_REMOVED_TAG
import app.core.feature.social.LINE_TAG
import app.core.feature.social.LoadStatus
import app.core.feature.social.PLANS_MINE_TAG
import app.core.feature.social.PLAN_CANCEL_TAG
import app.core.feature.social.PLAN_NEW_TAG
import app.core.feature.social.PLAN_NEXT_TAG
import app.core.feature.social.PLAN_ROW_TAG
import app.core.feature.social.PLAN_TITLE_TAG
import app.core.feature.social.PeopleState
import app.core.feature.social.PlanField
import app.core.feature.social.PlanRefusal
import app.core.feature.social.PlanRequestsState
import app.core.feature.social.PlansUiState
import app.core.feature.social.ROW_TAG_PREFIX
import app.core.feature.social.SocialList
import app.core.feature.social.SocialModel
import app.core.feature.social.SocialNotice
import app.core.feature.social.SocialPlansModel
import app.core.feature.social.SocialScreen
import app.core.feature.social.SocialStart
import app.core.feature.social.SocialUiState
import app.core.feature.social.WAVE_TAG_PREFIX
import app.core.media.ImageLoading
import app.core.model.Catalog
import app.core.model.MyPlans
import app.core.model.PlanRequest
import app.core.model.PlanRequestStatus
import app.core.model.PlanStatus
import app.core.model.SocialCard
import app.core.model.SocialMap
import app.core.model.SocialMapTiles
import app.core.model.SocialPlan
import app.core.model.SocialProfile
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.net.SampleSocial
import app.core.ui.components.LocalTabBarSpace
import coil3.ImageLoader
import coil3.asImage
import coil3.decode.DataSource
import coil3.intercept.Interceptor
import coil3.request.SuccessResult
import kotlinx.coroutines.Dispatchers
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters
import java.util.TimeZone

/**
 * Every state of the second mode, «دوستی», to be looked at: its door and its
 * settings, the plans with every kind of ticket, the sheets over them, a new
 * plan step by step, the people, who waved, a meeting, and the map.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class SocialTourTest : PictureTour() {
    override val part = "s"

    private val zone = ZoneId.of("Asia/Tehran")
    private val phoneZone: TimeZone = TimeZone.getDefault()

    @Before
    fun inTehran() = TimeZone.setDefault(TimeZone.getTimeZone(zone))

    @After
    fun whereItWas() = TimeZone.setDefault(phoneZone)

    private val members = SampleData.boardPeople.mapIndexed { i, person -> SampleSocial.card(person, i, "fa", wavedAtYou = false) }
    private val mine = SocialProfile(on = true, purposes = listOf(1, 4), line = "صبح‌های جمعه کوه، بعدش املت.")
    private val people = PeopleState(cards = members.take(8), status = LoadStatus.Ready)
    private val waves = PeopleState(SocialList.Waves, members.drop(8).take(3).map { it.copy(wavedAtYou = true) }, LoadStatus.Ready)
    private val home = SocialUiState(profile = mine, people = people, waves = waves)
    private val tiles = SocialMapTiles("https://tiles.example.com/{z}/{x}/{y}.png", "© OpenStreetMap", 17)

    private var state by mutableStateOf(home)
    private var plans by mutableStateOf(PlansUiState())
    private var map by mutableStateOf<SocialMapTiles?>(null)
    private var start by mutableStateOf(SocialStart.Home)

    /** Another one is the page opened anew: nothing of the one before is left open or scrolled. */
    private var page by mutableIntStateOf(0)

    // MARK: - The plans of the pictures

    private val today: LocalDate = LocalDate.now(zone)

    private fun at(date: LocalDate, hour: Int, minute: Int = 0): Instant = date.atTime(hour, minute).atZone(zone).toInstant()

    private fun plan(id: String, host: Int, purpose: Int, title: String, at: Instant, seats: Int, going: Int = 0, status: PlanStatus = PlanStatus.Open, asked: PlanRequestStatus? = null, note: String? = null) =
        SocialPlan(id, members[host], purpose, title, note, at, members[host].city, members[host].distance, seats, going, status, myRequest = asked)

    private val hike = plan("1", 0, 1, "جمعه کوه دربند", at(today.with(TemporalAdjusters.next(DayOfWeek.FRIDAY)), 7), 4, 1, note = "مسیر آسون، حدود سه ساعت. کفش خوب و آب بیارید.")
    private val coffee = plan("2", 1, 5, "قهوه و تمرین انگلیسی", at(today.plusDays(1), 17, 30), 2, 2, PlanStatus.Full)
    private val walk = plan("3", 2, 3, "پیاده‌روی عصر توی پارک لاله", at(today.plusDays(3), 18), 5, 2, asked = PlanRequestStatus.Pending, note = "آروم قدم می‌زنیم و آخرش یه چای.")
    private val breakfast = plan("4", 4, 4, "صبحونه‌ی آخر هفته", at(today.plusDays(4), 10), 3, 1, asked = PlanRequestStatus.Accepted)
    private val games = plan("5", 5, 6, "شب بازی رومیزی با تازه‌واردهای شهر", at(today.plusDays(6), 20), 8)
    private val tonight = plan("6", 6, 4, "یه چای سر راه", at(today, 23, 30), 1)
    private val offers = listOf(coffee, hike, walk, breakfast, games)

    private val own = SocialCard("me", "آرش", 29, true, city = SampleData.ownProfile().city)
    private val hosting = SocialPlan("9", own, 1, "دوچرخه‌سواری توی چیتگر", "با سرعت آروم. دوچرخه همون‌جا کرایه می‌دن.", at(today.plusDays(2), 9), own.city, capacity = 4, going = 1, status = PlanStatus.Open, mine = true, pending = 2)
    private val listed = PlansUiState(plans = offers, status = LoadStatus.Ready, mine = MyPlans(hosting = listOf(hosting), joined = listOf(walk, breakfast)), mineStatus = LoadStatus.Ready)

    private fun ask(who: Int, message: String?, status: PlanRequestStatus = PlanRequestStatus.Pending) = PlanRequest(members[who], message, status, Instant.now())

    // MARK: - The page

    private fun open() {
        compose.mainClock.autoAdvance = false
        val api = SampleApi(clock = Clock.System)
        val catalog = SampleData.config("bazaar", "fa", 1).catalog
        show(PHOTOS) {
            // A page of its own: no tab bar lies under it.
            CompositionLocalProvider(LocalOwnProfile provides { SampleData.ownProfile().copy(name = "آرش", age = 29) }, LocalTabBarSpace provides null) { Page(api, catalog) }
        }
        if (TourPhotos.enabled) drawTheCity()
    }

    @Composable
    private fun Page(api: SampleApi, catalog: Catalog) = key(page) {
        SocialScreen(
            state = state,
            social = SampleSocial.config("fa").copy(map = map),
            catalog = catalog,
            model = remember { SocialModel(api) },
            onBack = {},
            onReport = { _, _ -> },
            onBlock = {},
            plans = plans,
            plansModel = remember { SocialPlansModel(api, Clock.System) },
            start = start,
        )
    }

    /** The page as somebody finds it who has just come to it. */
    private fun fresh(name: String?, state: SocialUiState = home, plans: PlansUiState = listed, start: SocialStart = SocialStart.Home, map: SocialMapTiles? = null, after: Long = 1_200) {
        this.state = state
        this.plans = plans
        this.start = start
        this.map = map
        page++
        look(name, after)
    }

    private fun look(name: String?, after: Long = 900) {
        compose.waitForIdle()
        // In small steps: a sheet has to be laid out before it knows how far to come up.
        repeat(STEPS) {
            compose.mainClock.advanceTimeBy(after / STEPS)
            compose.waitForIdle()
        }
        if (name != null) write(name)
    }

    private fun words(id: Int) = app.getString(id)

    private fun press(node: SemanticsNodeInteraction) {
        node.performSemanticsAction(SemanticsActions.OnClick)
        look(null, 100)
    }

    /** Brings [this] into view: a movement, which needs a clock that goes on by itself. */
    private fun SemanticsNodeInteraction.shown(): SemanticsNodeInteraction {
        compose.mainClock.autoAdvance = true
        performScrollTo()
        compose.mainClock.autoAdvance = false
        return this
    }

    private fun press(tag: String) = press(compose.onNodeWithTag(tag))

    private fun field(tag: String) = compose.onNode(hasSetTextAction() and (hasTestTag(tag) or hasAnyAncestor(hasTestTag(tag))))

    private fun pressText(text: Int, sheet: Boolean = false) = press(compose.onNode((hasText(words(text)) and hasClickAction()).let { if (sheet) it and hasAnyAncestor(isDialog()) else it }))

    private fun pressSaid(text: Int) = press(compose.onNode(hasContentDescription(words(text)) and hasClickAction()))

    // MARK: - The door

    private fun door() {
        open()
        fresh("door", SocialUiState(profile = SocialProfile()), map = tiles)
        listOf("ورزش", "قهوه", "تازه‌وارد شهر").forEach { press(compose.onNode(hasText(it) and hasClickAction()).shown()) }
        look("door-chosen", 700)
        field(LINE_TAG).shown().performTextInput("صبح‌ها می‌دوم؛ کی میاد؟")
        look(null, 300)
        compose.onNode(hasText(words(R.string.social_on_map))).shown()
        look("door-line")
        state = state.copy(notice = SocialNotice.LineContact)
        look("door-refused")
        state = state.copy(notice = SocialNotice.Offline, saving = false)
        look("door-offline", 400)

        fresh("settings-from", start = SocialStart.People)
        pressSaid(R.string.social_edit)
        look("settings")
        press(compose.onNode(hasText("گشت شهری") and hasClickAction()).shown())
        look("settings-changed")
        // To its very end: what stands last comes out over the button.
        compose.onNode(hasScrollAction() and hasAnyDescendant(hasText(words(R.string.social_turn_off_hint)))).performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 9_000f) }
        look("settings-end")

        val removed = home.copy(profile = mine.copy(line = null, lineRejectReason = "به نظر میاد شماره‌ی تلفن توش بود."))
        fresh("removed", removed)
        press(LINE_REMOVED_TAG)
        look(null)
        compose.onNodeWithTag(LINE_TAG).shown()
        look("removed-line")
    }

    // MARK: - The plans

    private fun plans() {
        open()
        fresh("plans-wait", plans = PlansUiState(status = LoadStatus.Loading), after = 600)
        fresh("plans")
        compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeUp(startY = bottom * 0.8f, endY = bottom * 0.45f, durationMillis = 300) }
        look("plans-scrolled")
        compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeUp(startY = bottom * 0.85f, endY = bottom * 0.1f, durationMillis = 200) }
        look("plans-end", 1_600)
        fresh(
            "plans-over",
            plans = PlansUiState(
                plans = listOf(
                    tonight,
                    hike.copy(id = "a", status = PlanStatus.Cancelled, myRequest = PlanRequestStatus.Accepted),
                    walk.copy(id = "b", myRequest = PlanRequestStatus.Declined),
                    games.copy(id = "c", status = PlanStatus.Ended),
                ),
                status = LoadStatus.Ready,
                nextCursor = "n",
                moreFailed = true,
            ),
        )
        fresh("plans-empty", plans = PlansUiState(status = LoadStatus.Ready))
        fresh("plans-empty-purpose", home.copy(purpose = 3), PlansUiState(status = LoadStatus.Ready, purpose = 3))
        fresh("plans-offline", plans = PlansUiState(status = LoadStatus.Offline))
        fresh("plans-failed", plans = PlansUiState(status = LoadStatus.Failed))
        plans = plans.copy(notice = SocialNotice.PlanPosted, status = LoadStatus.Ready, plans = offers)
        look("plans-posted", 500)
    }

    private fun planSheets() {
        open()
        fun sheet(name: String?, plan: SocialPlan, refused: PlanRefusal? = null) {
            fresh(null, plans = listed.copy(plans = listOf(plan), mine = MyPlans(), refused = refused), after = 500)
            press(PLAN_ROW_TAG + plan.id)
            look(name)
        }
        sheet("plan", hike)
        sheet("plan-refused", hike, PlanRefusal(PlanField.Message, hike.id))
        sheet(null, hike)
        plans = plans.copy(notice = SocialNotice.Offline)
        look("plan-offline", 500)
        sheet("plan-asked", walk)
        sheet("plan-going", breakfast)
        sheet("plan-declined", walk.copy(myRequest = PlanRequestStatus.Declined))
        sheet("plan-full", coffee)
        sheet("plan-cancelled", breakfast.copy(status = PlanStatus.Cancelled))

        fresh(null, after = 500)
        press(PLANS_MINE_TAG)
        look("mine")
        fresh("mine-wait", plans = PlansUiState(plans = offers, status = LoadStatus.Ready), start = SocialStart.MyPlans)
        fresh("mine-empty", plans = listed.copy(mine = MyPlans()), start = SocialStart.MyPlans)

        val asks = listOf(ask(3, "منم میام، اگه جا باشه."), ask(7, null), ask(8, "دوچرخه‌ی خودم رو میارم.", PlanRequestStatus.Accepted), ask(9, "سلام!", PlanRequestStatus.Declined))
        fresh("host", plans = listed.copy(requests = PlanRequestsState(hosting.id, asks, LoadStatus.Ready)))
        compose.onNodeWithTag(PLAN_CANCEL_TAG).shown()
        look("host-end")
        press(PLAN_CANCEL_TAG)
        look("host-cancel")
        fresh("host-empty", plans = listed.copy(mine = MyPlans(listOf(hosting.copy(going = 0, pending = 0))), requests = PlanRequestsState(hosting.id, emptyList(), LoadStatus.Ready)))
        fresh("host-wait", plans = listed.copy(requests = PlanRequestsState(hosting.id)))
        fresh("host-cancelled", plans = listed.copy(mine = MyPlans(listOf(hosting.copy(status = PlanStatus.Cancelled))), requests = PlanRequestsState(hosting.id, asks, LoadStatus.Ready)))
    }

    private fun newPlan() {
        open()
        fresh(null, after = 500)
        press(PLAN_NEW_TAG)
        look("new")
        press(compose.onNode(hasText("ورزش") and hasClickAction() and hasAnyAncestor(isDialog())))
        field(PLAN_TITLE_TAG).shown().performTextInput("دویدن صبحگاهی دور دریاچه")
        look("new-written")
        press(PLAN_NEXT_TAG)
        look("new-when")
        repeat(3) { pressSaid(R.string.social_plan_more) }
        look("new-when-six")
        press(PLAN_NEXT_TAG)
        look("new-look")
        plans = plans.copy(posting = true)
        look("new-posting", 300)
        plans = plans.copy(posting = false, refused = PlanRefusal(PlanField.Title))
        look("new-refused")
    }

    // MARK: - The people

    private fun people() {
        open()
        fresh("people-wait", home.copy(people = PeopleState(status = LoadStatus.Loading)), start = SocialStart.People, after = 600)
        fresh("people", start = SocialStart.People)
        press(WAVE_TAG_PREFIX + members[0].id)
        state = home.copy(waving = setOf(members[0].id))
        look("people-waves", 120)
        state = home.copy(waved = setOf(members[0].id), notice = SocialNotice.Waved)
        look("people-waved", 700)
        state = home.copy(waved = setOf(members[0].id))
        compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeUp(startY = bottom * 0.8f, endY = bottom * 0.4f, durationMillis = 300) }
        look("people-scrolled")
        fresh(null, start = SocialStart.People, after = 500)
        press(ROW_TAG_PREFIX + members[1].id)
        look("person")
        pressSaid(R.string.profile_view_more)
        look("person-more")
        pressText(R.string.profile_block, sheet = true)
        look("person-block")
        fresh("people-empty", home.copy(people = PeopleState(status = LoadStatus.Ready)), start = SocialStart.People)
        fresh("people-empty-purpose", home.copy(purpose = 2, people = PeopleState(status = LoadStatus.Ready)), start = SocialStart.People)
        fresh("people-offline", home.copy(people = PeopleState(status = LoadStatus.Offline)), start = SocialStart.People)
        fresh("waves", start = SocialStart.Waves)
        state = home.copy(met = waves.cards[0])
        look("met-comes", 350)
        look("met", 900)
        fresh("waves-empty", home.copy(waves = PeopleState(SocialList.Waves, status = LoadStatus.Ready)), start = SocialStart.Waves)
        fresh("closed", home.copy(closed = true))
        fresh("reading", SocialUiState(), after = 900)
        fresh("unread", SocialUiState(profileFailed = true, profileOffline = true))
    }

    // MARK: - The map

    private fun map() {
        open()
        val counts = listOf(3, 12, 1, 148, 7, 26, 2, 5)
        val seen = SocialMap(res = 7, cells = SampleSocial.cells.mapIndexed { i, cell -> cell.copy(count = counts[i]) }, me = SampleSocial.me)
        fun toMap() = pressText(R.string.social_view_map)
        fresh(null, home.copy(mapStatus = LoadStatus.Loading), map = tiles, after = 300)
        toMap()
        look("map-wait")
        fresh(null, home.copy(map = seen, mapStatus = LoadStatus.Ready), map = tiles, after = 300)
        toMap()
        look("map")
        pressSaid(R.string.social_map_zoom_in)
        look("map-near")
        state = state.copy(cellPeople = PeopleState(SocialList.Cell(seen.cells[1]), members.take(4), LoadStatus.Ready))
        look("map-people")
        state = state.copy(cellPeople = PeopleState(SocialList.Cell(seen.cells[1]), status = LoadStatus.Ready))
        look("map-nobody")
        fresh(null, home.copy(map = seen.copy(cells = emptyList()), mapStatus = LoadStatus.Ready), map = tiles, after = 300)
        toMap()
        look("map-empty")
        fresh(null, home.copy(mapStatus = LoadStatus.Offline), map = tiles, after = 300)
        toMap()
        look("map-offline")
        compose.onNodeWithTag(BUBBLE_TAG_PREFIX + seen.cells[0].id).assertDoesNotExist()
    }

    /** The map's tiles as a plain town of streets, a park and a river, the same wherever two tiles meet. */
    private fun drawTheCity() {
        val field = ImageLoading::class.java.getDeclaredField("loader").apply { isAccessible = true }
        val photos = field.get(ImageLoading) as ImageLoader
        val city = Interceptor { chain ->
            val url = chain.request.data.toString()
            if (TILE_HOST in url) SuccessResult(TOWN.asImage(), chain.request, DataSource.MEMORY) else photos.execute(chain.request)
        }
        field.set(ImageLoading, ImageLoader.Builder(app).components { add(city) }.coroutineContext(Dispatchers.Unconfined).build())
    }

    @Test @Config(qualifiers = "+fa") fun doorLight() = door()
    @Test @Config(qualifiers = "+fa-night") fun doorDark() = door()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun doorSmall() = door()
    @Test @Config(qualifiers = "+fa-night", fontScale = 1.5f) fun doorLarge() = door()

    @Test @Config(qualifiers = "+fa") fun plansLight() = plans()
    @Test @Config(qualifiers = "+fa-night") fun plansDark() = plans()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun plansSmall() = plans()
    @Test @Config(qualifiers = "+fa-night", fontScale = 1.5f) fun plansLarge() = plans()

    @Test @Config(qualifiers = "+fa") fun planSheetsLight() = planSheets()
    @Test @Config(qualifiers = "+fa-night") fun planSheetsDark() = planSheets()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun planSheetsSmall() = planSheets()
    @Test @Config(qualifiers = "+fa-night", fontScale = 1.5f) fun planSheetsLarge() = planSheets()

    @Test @Config(qualifiers = "+fa") fun newPlanLight() = newPlan()
    @Test @Config(qualifiers = "+fa-night") fun newPlanDark() = newPlan()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun newPlanSmall() = newPlan()
    @Test @Config(qualifiers = "+fa-night", fontScale = 1.5f) fun newPlanLarge() = newPlan()

    @Test @Config(qualifiers = "+fa") fun peopleLight() = people()
    @Test @Config(qualifiers = "+fa-night") fun peopleDark() = people()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun peopleSmall() = people()
    @Test @Config(qualifiers = "+fa-night", fontScale = 1.5f) fun peopleLarge() = people()

    @Test @Config(qualifiers = "+fa") fun mapLight() = map()
    @Test @Config(qualifiers = "+fa-night") fun mapDark() = map()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun mapSmall() = map()
    @Test @Config(qualifiers = "+fa-night", fontScale = 1.5f) fun mapLarge() = map()

    private companion object {
        const val TILE_HOST = "tiles.example.com"

        /** How many times the page is laid out while time goes by ([look]). */
        const val STEPS = 5

        val PHOTOS = listOf("yasaman", "reyhaneh", "parya", "negar", "sara", "elnaz", "hasti", "kiana", "mahsa", "nazanin", "shida", "tarane")
            .mapIndexed { i, name -> (9201 + i).toString() to "people/p-$name.jpg" }.toMap() + ("8001" to "people/p-arash.jpg")

        val TOWN: Bitmap by lazy {
            Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888).apply {
                val canvas = Canvas(this)
                val paint = Paint(Paint.ANTI_ALIAS_FLAG)
                fun fill(color: Long, left: Float, top: Float, right: Float, bottom: Float) = canvas.drawRect(left, top, right, bottom, paint.apply { this.color = color.toInt() })
                fill(0xFFF2EFE9, 0f, 0f, 256f, 256f)
                fill(0xFFE2DDD4, 22f, 20f, 92f, 78f)
                fill(0xFFE2DDD4, 112f, 104f, 190f, 160f)
                fill(0xFFCDEBC0, 150f, 24f, 236f, 84f)
                fill(0xFFAAD3DF, 0f, 206f, 256f, 220f)
                for (at in listOf(12f, 102f, 200f)) fill(0xFFFFFFFF, at, 0f, at + 7f, 256f)
                for (at in listOf(8f, 92f, 172f)) fill(0xFFFFFFFF, 0f, at, 256f, at + 7f)
                fill(0xFFFBE3A8, 128f, 0f, 140f, 256f)
                fill(0xFFFBE3A8, 0f, 236f, 256f, 248f)
            }
        }
    }
}
