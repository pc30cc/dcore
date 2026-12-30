package app.core.feature.social

import app.core.model.ProblemCodes
import app.core.net.ApiError
import java.time.Instant

/** What an answer said of the mode as a whole, whatever was asked: this account switched it off elsewhere, or the panel closed it. */
enum class ModeEnd { Off, Closed }

internal fun Throwable.problemCode(): String? = (this as? ApiError.Http)?.problem?.code

/** [ModeEnd] where the server refused because the mode itself is not there; null for every other failure. */
internal fun Throwable.modeEnd(): ModeEnd? = when {
    this !is ApiError.Http || status != 409 -> null
    problem.code == ProblemCodes.SOCIAL_OFF -> ModeEnd.Off
    problem.code == ProblemCodes.SOCIAL_DISABLED -> ModeEnd.Closed
    else -> null
}

/** How a list that could not be read says so: offline when there was no connection, else failed. */
internal fun Throwable.failedStatus(): LoadStatus = if (this is ApiError.Network) LoadStatus.Offline else LoadStatus.Failed

/** What is said of a failure nothing more is known about. */
internal fun Throwable?.plainNotice(): SocialNotice = if (this is ApiError.Network) SocialNotice.Offline else SocialNotice.Failed

/** A text refused because a phone number, an address or a link is in it. */
internal fun Throwable.refusesContact(): Boolean =
    (this as? ApiError.Http)?.problem?.let { it.code == ProblemCodes.LINE_REJECTED && it.refusesContact } == true

/** The refused field's name: `/note` gives `note`. */
internal fun Throwable.refusedField(): String? =
    (this as? ApiError.Http)?.problem?.refusedPointer?.trim('/')?.substringAfterLast('/')?.takeIf { it.isNotEmpty() }

/** A limit is used up. */
internal fun Throwable.isTooMany(): Boolean = this is ApiError.Http && status == 429

/** When a used-up limit comes back, where the server said. */
internal fun Throwable.comesBack(): Instant? = (this as? ApiError.Http)?.problem?.resetsAt
