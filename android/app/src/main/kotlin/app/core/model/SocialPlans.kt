@file:UseSerializers(InstantSerializer::class)

package app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import java.time.Instant

// Social plans: someone in social mode offers a time and a purpose (a hike on
// Friday, coffee to practise a language) and others ask to join. A plan names
// a city and a rounded distance, never a place: the host and those accepted
// agree on the place in their chat.

@Serializable(with = PlanStatus.Serializer::class)
enum class PlanStatus(override val wire: String) : WireEnum {
    Open("open"), Full("full"), Cancelled("cancelled"), Ended("ended"), Unknown("");

    internal object Serializer : WireEnumSerializer<PlanStatus>("PlanStatus", PlanStatus.entries.toTypedArray(), PlanStatus.Unknown)
}

@Serializable(with = PlanRequestStatus.Serializer::class)
enum class PlanRequestStatus(override val wire: String) : WireEnum {
    Pending("pending"), Accepted("accepted"), Declined("declined"), Withdrawn("withdrawn"), Unknown("");

    internal object Serializer : WireEnumSerializer<PlanRequestStatus>(
        "PlanRequestStatus", PlanRequestStatus.entries.toTypedArray(), PlanRequestStatus.Unknown,
    )
}

/**
 * A plan as the viewer sees it: [mine] when they host it (then [pending], the
 * requests waiting for an answer), [myRequest] when they asked to join.
 * [going] counts those accepted, the host not included.
 */
@Serializable
data class SocialPlan(
    val id: Id,
    val host: SocialCard,
    val purpose: Int,
    val title: String,
    val note: String? = null,
    val startsAt: Instant,
    val city: City? = null,
    val distance: Distance? = null,
    val capacity: Int,
    val going: Int = 0,
    val status: PlanStatus = PlanStatus.Unknown,
    val mine: Boolean = false,
    val myRequest: PlanRequestStatus? = null,
    val pending: Int? = null,
) {
    val seatsLeft: Int get() = (capacity - going).coerceAtLeast(0)

    /** Someone else's open plan the viewer has not asked to join (or withdrew from). */
    val canAsk: Boolean
        get() = !mine && status == PlanStatus.Open &&
            (myRequest == null || myRequest == PlanRequestStatus.Withdrawn)

    val canWithdraw: Boolean
        get() = !mine && myRequest == PlanRequestStatus.Pending
}

/** `GET /v1/social/plans`: soonest first; [building] while the server prepares the list. */
@Serializable
data class SocialPlansPage(
    val plans: List<SocialPlan> = emptyList(),
    val nextCursor: String? = null,
    val building: Boolean = false,
)

/** `GET /v1/social/plans/mine`. */
@Serializable
data class MyPlans(
    val hosting: List<SocialPlan> = emptyList(),
    val joined: List<SocialPlan> = emptyList(),
)

/** The body of `POST /v1/social/plans`. */
@Serializable
data class NewPlanBody(
    val purpose: Int,
    val title: String,
    val note: String? = null,
    val startsAt: Instant,
    val capacity: Int,
)

@Serializable
data class PlanAnswer(val plan: SocialPlan)

@Serializable
data class PlanRequestBody(val message: String? = null)

@Serializable
data class PlanRequestResult(val status: PlanRequestStatus = PlanRequestStatus.Pending)

/** One ask to join, as its plan's host sees it. */
@Serializable
data class PlanRequest(
    val user: SocialCard,
    val message: String? = null,
    val status: PlanRequestStatus = PlanRequestStatus.Unknown,
    val createdAt: Instant,
)

@Serializable
data class PlanRequests(val requests: List<PlanRequest> = emptyList())

@Serializable
data class PlanDecisionBody(val decision: String) {
    companion object {
        fun of(accept: Boolean) = PlanDecisionBody(if (accept) "accept" else "decline")
    }
}

object PlanLimits {
    const val TITLE_MAX = 60
    const val NOTE_MAX = 300
    const val MESSAGE_MAX = 200
    const val CAPACITY_MAX = 10
    const val DAYS_AHEAD = 14
    const val LEAD_MINUTES = 30L
}
