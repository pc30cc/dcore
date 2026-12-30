@file:UseSerializers(InstantSerializer::class)

package app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import java.time.Instant
import java.util.Locale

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
    /** Of those, the ones who have yet to qualify ([qualify]); null from a server that does not count them. */
    val waiting: Int? = null,
    val qualify: ReferralQualify = ReferralQualify.Approved,
    val rewards: ReferralRewards = ReferralRewards(),
    /** How much of the inviter's own part the last 30 days had; null from a server that does not say. */
    val month: ReferralMonth? = null,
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

/** At most [limit] rewards in any 30 days: how many the last 30 had and, once that is all of them, when there is room for the next. */
@Serializable
data class ReferralMonth(
    val limit: Int = 0,
    val given: Int = 0,
    val opensAt: Instant? = null,
) {
    /** A friend who comes now still gets theirs, and the one who invited them nothing. */
    val full: Boolean get() = limit > 0 && given >= limit
}

/** `POST /v1/me/referral/claim`: the code of the person who invited this account. */
@Serializable
data class ReferralClaimBody(val code: String)

object ReferralCodes {
    /** Letters and digits of every code. */
    const val LENGTH = 8

    /** As the server makes them: Crockford's base32 without the letters and digits that read as others. */
    private const val LETTERS = "23456789ABCDEFGHJKMNPQRSTVWXYZ"

    /** Whether [char] can stand in a code. */
    fun has(char: Char): Boolean = char in LETTERS

    /** [text] as a code (spaces and dashes dropped, upper case), or null when it cannot be one. */
    fun normalize(text: String): String? =
        text.filterNot { it.isWhitespace() || it == '-' }.uppercase(Locale.ROOT).takeIf { it.length == LENGTH && it.all(::has) }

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
