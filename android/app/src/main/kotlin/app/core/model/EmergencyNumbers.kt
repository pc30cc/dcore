package app.core.model

import kotlinx.serialization.Serializable

/** What an emergency number reaches; the app names each kind in its own strings. */
@Serializable(with = EmergencyKind.Serializer::class)
enum class EmergencyKind(override val wire: String) : WireEnum {
    Emergency("emergency"), Police("police"), Ambulance("ambulance"), Fire("fire"), Helpline("helpline"), Unknown("");

    internal object Serializer : WireEnumSerializer<EmergencyKind>("EmergencyKind", EmergencyKind.entries.toTypedArray(), EmergencyKind.Unknown)
}

/** One number to call, as the phone's dialer takes it. */
@Serializable
data class EmergencyNumber(val kind: EmergencyKind = EmergencyKind.Emergency, val number: String)

/**
 * `GET /v1/config`'s `safety` (Super Admin → Safety): the emergency numbers
 * by country (ISO 3166 alpha-2, upper case) and the ones used anywhere else.
 * Absent from a server without it: the app's own list ([app.core.feature.safety.EmergencyNumbers]).
 */
@Serializable
data class SafetyConfig(
    val numbers: Map<String, List<EmergencyNumber>> = emptyMap(),
    val fallback: List<EmergencyNumber> = emptyList(),
)
