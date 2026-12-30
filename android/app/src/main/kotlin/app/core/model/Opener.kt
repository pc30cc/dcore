package app.core.model

import kotlinx.serialization.Serializable

// «سؤال شروع من»: one question a person puts in their profile, shown to
// whoever writes to them. `/v1/me/opener` and `/v1/profiles/:id/opener`, only
// while `config.opener.enabled`.

/** `config.opener`. */
@Serializable
data class OpenerConfig(
    val enabled: Boolean = false,
    /** The longest question, in characters (code points). */
    val maxLength: Int = MAX_LENGTH,
    /** Questions to start from, in the app's language; the panel's, so the app keeps none of its own. */
    val ideas: List<String> = emptyList(),
) {
    companion object {
        const val MAX_LENGTH = 120
    }
}

/** The person's own question. [TextState.Checking], and a state this build does not know: nobody else sees it yet. */
@Serializable
data class OwnOpener(
    val text: String,
    val status: TextState = TextState.Unknown,
    /** While rejected: why, a whole sentence in the person's language. */
    val rejectReason: String? = null,
)

/** `GET` and `PUT /v1/me/opener`: null when there is none. */
@Serializable
data class OwnOpenerAnswer(val opener: OwnOpener? = null)

/** Somebody else's question; only an approved one is ever sent. */
@Serializable
data class Opener(val text: String)

/** `GET /v1/profiles/:id/opener`: null when they have none. */
@Serializable
data class OpenerAnswer(val opener: Opener? = null)

/** `PUT /v1/me/opener`. */
@Serializable
data class OpenerRequest(val text: String)

internal object OpenerConfigSerializer : LenientOr<OpenerConfig>(OpenerConfig.serializer(), OpenerConfig())
