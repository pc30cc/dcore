package app.core.model

import kotlinx.serialization.Serializable
import java.net.URLDecoder

/** A store listing's campaign tags (`utm_source`, `utm_medium`, `utm_campaign`); never the raw referrer. */
@Serializable
data class InstallCampaign(
    val source: String? = null,
    val medium: String? = null,
    val name: String? = null,
)

/** What sign-up may tell the server about where the install came from, sanitised to the server's rules. */
object InstallSource {
    private val INSTALLER = Regex("[A-Za-z0-9._]{1,100}")
    private val TAG = Regex("[A-Za-z0-9._-]{1,40}")
    private const val TAG_MAX = 40

    /** The installing package's name when it is one the server accepts, else null. */
    fun installer(name: String?): String? = name?.trim()?.takeIf(INSTALLER::matches)

    /**
     * The campaign tags of an install referrer (`a=b&c=d`, values possibly
     * percent-encoded). A tag longer than the server takes is cut; one with
     * other characters is dropped; no tag at all is null.
     */
    fun campaign(referrer: String?): InstallCampaign? {
        if (referrer.isNullOrBlank()) return null
        val tags = referrer.split('&').mapNotNull { part ->
            val key = part.substringBefore('=', missingDelimiterValue = "")
            if (key.isEmpty()) return@mapNotNull null
            val value = runCatching { URLDecoder.decode(part.substringAfter('='), "UTF-8") }.getOrNull()
            tag(value)?.let { key to it }
        }.toMap()
        val campaign = InstallCampaign(source = tags["utm_source"], medium = tags["utm_medium"], name = tags["utm_campaign"])
        return campaign.takeIf { it.source != null || it.medium != null || it.name != null }
    }

    private fun tag(value: String?): String? = value?.trim()?.take(TAG_MAX)?.takeIf(TAG::matches)
}
