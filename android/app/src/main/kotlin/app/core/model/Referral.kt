@file:UseSerializers(InstantSerializer::class)

package app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import java.time.Instant

/**
 * `GET /v1/me/referral`: the account's invite link and how it went. The code
 * is made on the server the first time this is read; [claimUntil] is set
 * while this account may still enter someone else's code and has not.
 */
@Serializable
data class ReferralInfo(
    val enabled: Boolean = false,
    val code: String = "",
    val link: String = "",
    /** People who joined with this account's code. */
    val invited: Int = 0,
    /** Of those, the ones whose reward was given. */
    val rewarded: Int = 0,
    val rewards: ReferralRewards = ReferralRewards(),
    val claimUntil: Instant? = null,
)

/** What each side gets once the invited person qualifies. */
@Serializable
data class ReferralRewards(
    val inviter: ReferralReward? = null,
    val invitee: ReferralReward? = null,
)

@Serializable
data class ReferralReward(
    val item: WalletItem = WalletItem.Unknown,
    val quantity: Int = 0,
)

/** `POST /v1/me/referral/claim`: the code of the person who invited this account. */
@Serializable
data class ReferralClaimBody(val code: String)

object ReferralCodes {
    /** As the server makes them: 8 of Crockford's base32 without the letters that read as others. */
    private val CODE = Regex("^[2-9A-HJKMNP-TV-Z]{8}$")

    /** [text] as a code (spaces and dashes dropped, upper case), or null when it cannot be one. */
    fun normalize(text: String): String? =
        text.filterNot { it == ' ' || it == '-' }.uppercase(java.util.Locale.ROOT).takeIf { CODE.matches(it) }

    /** The code in an invite link's path (`/i/<code>`), or null. */
    fun fromLinkPath(path: String?): String? {
        val parts = path.orEmpty().trim('/').split('/')
        return if (parts.size == 2 && parts[0] == "i") normalize(parts[1]) else null
    }

    /** The code in a Play install referrer (`ref_<code>`, possibly among other parameters), or null. */
    fun fromInstallReferrer(referrer: String?): String? =
        referrer.orEmpty().split('&').firstNotNullOfOrNull { part ->
            val value = if (part.startsWith("referrer=")) part.removePrefix("referrer=") else part
            value.takeIf { it.startsWith("ref_") }?.removePrefix("ref_")?.let(::normalize)
        }
}
