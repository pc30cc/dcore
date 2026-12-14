package app.core.model

import kotlinx.serialization.Serializable

/** The topics the help page groups its questions under, in the server's order. */
@Serializable(with = HelpTopicKind.Serializer::class)
enum class HelpTopicKind(override val wire: String) : WireEnum {
    Account("account"),
    Profile("profile"),
    Matching("matching"),
    ChatCalls("chat_calls"),
    Safety("safety"),
    Subscriptions("subscriptions"),
    Privacy("privacy"),
    SignIn("sign_in"),
    Unknown(""),
    ;

    internal object Serializer : WireEnumSerializer<HelpTopicKind>("HelpTopicKind", HelpTopicKind.entries.toTypedArray(), HelpTopicKind.Unknown)
}

@Serializable
data class HelpArticle(
    val id: Int,
    val question: String = "",
    /** Plain text: line breaks, and addresses the page opens in the browser. */
    val answer: String = "",
)

@Serializable
data class HelpTopic(
    val topic: HelpTopicKind = HelpTopicKind.Unknown,
    val articles: List<HelpArticle> = emptyList(),
)

/** `GET /v1/help?store=&locale=`: the published questions of this store in this language (English when it has none). */
@Serializable
data class HelpDocument(
    val v: Long = 0,
    val topics: List<HelpTopic> = emptyList(),
)
