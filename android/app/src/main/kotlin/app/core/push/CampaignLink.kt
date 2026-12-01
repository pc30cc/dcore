package app.core.push

/** Where a campaign push opens the app: a closed set, so a push can never open a web page. */
sealed interface CampaignDestination {
    data object Discover : CampaignDestination
    data object Likes : CampaignDestination
    data object Chats : CampaignDestination
    data object Profile : CampaignDestination
    data object EditProfile : CampaignDestination

    /** The plans, with [plan] shown first when the push names one. */
    data class Plans(val plan: String?) : CampaignDestination
}

/**
 * Reads a campaign push's in-app path (`deeplink`), as the server writes it
 * (`campaignDeeplink` in the shared package): `/` Discover, `/likes`,
 * `/chats`, `/profile`, `/profile/edit`, `/store` with an optional
 * `?plan=<key>`. Anything else, an old path or a newer one, opens Discover.
 */
object CampaignLink {
    private val PLAN = Regex("^[a-z][a-z0-9_]{1,31}$")

    fun of(deeplink: String): CampaignDestination {
        val path = deeplink.substringBefore('?')
        val query = deeplink.substringAfter('?', missingDelimiterValue = "")
        return when (path) {
            "/likes" -> CampaignDestination.Likes
            "/chats" -> CampaignDestination.Chats
            "/profile" -> CampaignDestination.Profile
            "/profile/edit" -> CampaignDestination.EditProfile
            "/store" -> CampaignDestination.Plans(planOf(query))
            else -> CampaignDestination.Discover
        }
    }

    /** The first `plan` of [query] when it is a plan key; a key the catalogue no longer has opens the plans unselected. */
    private fun planOf(query: String): String? =
        query.split('&').firstOrNull { it.substringBefore('=') == "plan" }
            ?.substringAfter('=', missingDelimiterValue = "")
            ?.takeIf { PLAN.matches(it) }
}
