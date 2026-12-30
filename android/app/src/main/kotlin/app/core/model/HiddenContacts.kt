@file:UseSerializers(InstantSerializer::class)

package app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import java.time.Instant

// «پنهان از آشناها»: phone numbers whose holders never find this person.
// `/v1/me/hidden-contacts`, only while `config.hiddenContacts.enabled`. The
// server never says whether a number is a member's, and neither does the app.

/** `config.hiddenContacts`. The two numbers are for the texts: the server counts. */
@Serializable
data class HiddenContactsConfig(
    val enabled: Boolean = false,
    /** New numbers in one day (UTC). */
    val perDay: Int = 20,
    /** Numbers in all. */
    val max: Int = 300,
)

/**
 * One number that was hidden from. The server keeps no number and no name (a
 * keyed hash only), so what the person knows the row by is this phone's to keep.
 */
@Serializable
data class HiddenContact(
    val id: Id,
    val createdAt: Instant,
)

/** `GET /v1/me/hidden-contacts`: all of them, the newest first. */
@Serializable
data class HiddenContacts(val items: List<HiddenContact> = emptyList())

/** `POST /v1/me/hidden-contacts`: one number with its country code. Never in a log line or a failure message. */
@Serializable
data class HideContactRequest(val phone: String) {
    override fun toString(): String = "HideContactRequest(phone=…)"
}

internal object HiddenContactsConfigSerializer : LenientOr<HiddenContactsConfig>(HiddenContactsConfig.serializer(), HiddenContactsConfig())
