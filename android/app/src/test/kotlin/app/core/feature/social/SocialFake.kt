package app.core.feature.social

import app.core.model.City
import app.core.model.Distance
import app.core.model.Id
import app.core.model.MyPlans
import app.core.model.NewPlanBody
import app.core.model.PlanRequest
import app.core.model.PlanRequestResult
import app.core.model.PlanRequests
import app.core.model.PlanStatus
import app.core.model.PublicUid
import app.core.model.SocialCard
import app.core.model.SocialConfig
import app.core.model.SocialMap
import app.core.model.SocialPeoplePage
import app.core.model.SocialPlan
import app.core.model.SocialPlansPage
import app.core.model.SocialProfile
import app.core.model.SocialProfileBody
import app.core.model.SocialPurpose
import app.core.model.SocialWaveChat
import app.core.model.SocialWaveResult
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.CompletableDeferred
import java.time.Duration
import java.time.Instant

/** The mode's routes as its screens ask them, answering as a server with a few people would, and what was asked of them. */
internal class FakeSocialApi(var profile: SocialProfile = SocialProfile(on = true, purposes = listOf(1))) : ServerApi by unsupportedApi() {
    val saved = mutableListOf<SocialProfileBody>()
    val waved = mutableListOf<PublicUid>()
    val hidden = mutableListOf<PublicUid>()

    /** Every read of a list or the map, in order. */
    val read = mutableListOf<String>()

    /** What the last list was narrowed to. */
    var narrowed: Int? = null
    var near = listOf(socialCard("a", "Sara"), socialCard("b", "Mina"))
    var wavers = listOf(socialCard("w", "Neda", wavedAtYou = true))
    var map = SocialMap()
    var saves: (SocialProfileBody) -> SocialProfile = { SocialProfile(it.on, it.purposes, it.line, it.onMap) }

    /** Answers the next wave when it is completed, instead of [waves] at once. */
    var waiting: CompletableDeferred<SocialWaveResult>? = null
    var waves: (PublicUid) -> SocialWaveResult = { id -> SocialWaveResult(if (wavers.any { it.id == id }) SocialWaveChat("77") else null) }
    var offers = emptyList<SocialPlan>()
    var asks: (Id) -> PlanRequestResult = { PlanRequestResult() }
    var mine = MyPlans()

    /** Who asked to come to a plan of [mine]. */
    var guests = emptyList<PlanRequest>()
    val calledOff = mutableListOf<Id>()
    val posted = mutableListOf<NewPlanBody>()

    /** The next post and the next save wait for these: the server is slow. */
    var posting: CompletableDeferred<Unit>? = null
    var saving: CompletableDeferred<Unit>? = null

    /** Why the plans' or the people's lists are refused. */
    var plansFail: Exception? = null
    var peopleFail: Exception? = null

    override suspend fun socialProfile(): SocialProfile = profile

    override suspend fun updateSocialProfile(body: SocialProfileBody): SocialProfile {
        saved += body
        saving?.await()
        return saves(body).also { profile = it }
    }

    override suspend fun socialPeople(cell: String?, purpose: Int?, cursor: String?, limit: Int): SocialPeoplePage {
        read += "people"
        peopleFail?.let { throw it }
        narrowed = purpose
        return SocialPeoplePage(near)
    }

    override suspend fun socialWaves(cursor: String?, limit: Int): SocialPeoplePage {
        read += "waves"
        return SocialPeoplePage(wavers)
    }

    override suspend fun socialMap(west: Double, south: Double, east: Double, north: Double): SocialMap {
        read += "map"
        return map
    }

    override suspend fun socialPlans(purpose: Int?, cursor: String?, limit: Int): SocialPlansPage {
        read += "plans"
        narrowed = purpose
        plansFail?.let { throw it }
        return SocialPlansPage(offers)
    }

    override suspend fun createPlan(body: NewPlanBody): SocialPlan {
        posted += body
        posting?.await()
        return socialPlan("10").copy(title = body.title, mine = true)
    }

    override suspend fun requestPlan(id: Id, message: String?): PlanRequestResult = asks(id)

    override suspend fun myPlans(): MyPlans {
        read += "mine"
        return mine
    }

    override suspend fun planRequests(id: Id): PlanRequests = PlanRequests(guests)

    override suspend fun cancelPlan(id: Id) {
        calledOff += id
    }

    override suspend fun wave(to: PublicUid): SocialWaveResult {
        waved += to
        return waiting?.await() ?: waves(to)
    }

    override suspend fun hideWave(from: PublicUid) {
        hidden += from
    }
}

internal fun socialCard(id: PublicUid, name: String, wavedAtYou: Boolean = false) =
    SocialCard(id = id, name = name, age = 30, city = City(1, "Tehran"), distance = Distance(4), purposes = listOf(1), wavedAtYou = wavedAtYou)

/** Tomorrow's hike, with three places left. */
internal fun socialPlan(id: Id) = SocialPlan(
    id = id,
    host = socialCard("h", "Sara"),
    purpose = 1,
    title = "Friday hike",
    startsAt = Instant.now().plus(Duration.ofDays(1)),
    city = City(1, "Tehran"),
    distance = Distance(4),
    capacity = 4,
    going = 1,
    status = PlanStatus.Open,
)

/** The mode as the panel opened it: four things to be up for, with plans. */
internal val openMode = SocialConfig(
    enabled = true,
    purposes = listOf(SocialPurpose(1, "Sport"), SocialPurpose(4, "Coffee"), SocialPurpose(3, "Walks"), SocialPurpose(9, "Board games")),
    plans = true,
)
