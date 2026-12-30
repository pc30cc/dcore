@file:UseSerializers(InstantSerializer::class)

package app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.UseSerializers
import java.time.Instant

/** `config.crashReports`: whether the app keeps and sends crash reports, and how many a day at most. */
@Serializable
data class CrashReportsConfig(
    val enabled: Boolean = false,
    val perDay: Int = 5,
)

/** What ended the app: an exception, no answer to the system, native code, or want of memory. */
@Serializable(with = CrashKind.Serializer::class)
enum class CrashKind(override val wire: String) : WireEnum {
    Crash("crash"), Anr("anr"), Native("native"), Memory("memory"), Unknown("");

    internal object Serializer : WireEnumSerializer<CrashKind>("CrashKind", CrashKind.entries.toTypedArray(), CrashKind.Unknown)
}

/**
 * `POST /v1/events/crash`: one report, without a session, a name, an id or a
 * text. [stack] holds class names and frames only, never an exception's
 * message (it can carry what somebody wrote, an address or a token).
 */
@Serializable
data class CrashReport(
    val kind: CrashKind,
    /** The version code of the build that crashed, not of the one that sends. */
    val build: Int,
    val buildName: String? = null,
    val store: String,
    val osVersion: String? = null,
    val maker: String? = null,
    val model: String? = null,
    val freeMemoryMb: Int? = null,
    val lowMemory: Boolean? = null,
    val openSeconds: Long? = null,
    /** The app's own name of the screen, one Latin word: no argument, no id. */
    val screen: String? = null,
    val at: Instant? = null,
    /** Empty when there is none. */
    val stack: String,
) {
    companion object {
        /** The longest [stack] the server takes, in characters. */
        const val STACK_MAX = 16_384
    }
}

internal object CrashReportsConfigSerializer : LenientOr<CrashReportsConfig>(CrashReportsConfig.serializer(), CrashReportsConfig())
