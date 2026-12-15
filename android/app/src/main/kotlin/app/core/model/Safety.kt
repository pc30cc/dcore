@file:UseSerializers(InstantSerializer::class)

package app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import java.time.Instant

// Reports, blocks, moderation actions and appeals.

@Serializable
data class ReportRequest(
    val target: PublicUid,
    val context: ReportContext,
    val reason: ReportReason,
    val details: String? = null,
    val conversationId: Id? = null,
    /** At most 20: the messages the report is about. */
    val messageIds: List<Id>? = null,
    val photoId: Id? = null,
    val callId: Id? = null,
    /** Also block the person. */
    val block: Boolean = false,
)

/**
 * A report filed from [target]'s profile: on the profile ([ReportContext.Profile]),
 * or on one of its photos ([ReportContext.Photo]) when [photoId] is given.
 */
fun profileReport(target: PublicUid, reason: ReportReason, details: String?, block: Boolean, photoId: Id? = null): ReportRequest =
    ReportRequest(
        target = target,
        context = if (photoId != null) ReportContext.Photo else ReportContext.Profile,
        reason = reason,
        details = details,
        photoId = photoId,
        block = block,
    )

@Serializable
data class ReportReceipt(val reportId: Id)

/**
 * One report this account filed (`GET /v1/me/reports`): what it was about and
 * where it stands. It names nobody: the person reported is not in it.
 */
@Serializable
data class MyReport(
    val id: Id,
    val filedAt: Instant,
    val context: ReportContext,
    val reason: ReportReason,
    val state: ReportState,
    /** When the team decided; none while the report is open. */
    val decidedAt: Instant? = null,
)

/** `GET /v1/me/reports`: newest first. */
@Serializable
data class MyReports(val items: List<MyReport> = emptyList())

@Serializable
data class BlockRequest(val target: PublicUid)

@Serializable
data class BlockedUser(
    val user: PeerSummary,
    val blockedAt: Instant,
)

@Serializable
data class BlockList(val items: List<BlockedUser> = emptyList())

/**
 * `GET /v1/me/moderation`: [active] is what is in force now; [history] is
 * the rest, newest first (warnings, ended actions, and lifted ones, which
 * carry [ModerationAction.revokedAt]).
 */
@Serializable
data class ModerationHistory(
    val active: List<ModerationAction> = emptyList(),
    val history: List<ModerationAction> = emptyList(),
)

@Serializable
data class AppealRequest(
    /** The moderation action appealed against. */
    val actionId: Id,
    val body: String,
)

@Serializable
data class AppealBody(val appeal: Appeal)
