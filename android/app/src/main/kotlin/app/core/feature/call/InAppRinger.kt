package app.core.feature.call

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import app.core.common.Diag
import app.core.model.Id
import app.core.push.CallRing

/**
 * Where a ring shows. The system's incoming-call notification when the app
 * may post one; when it may not (notifications turned off for the app, or the
 * calls channel), the ring screen inside the app, with the phone's ringtone,
 * as long as the app is in front: somebody looking at the app must not miss a
 * call because they turned its notifications off. In the background, without
 * notifications, nothing can ring.
 */
class RingPresenter(
    /** Whether a ring's notification would show at all. */
    private val canNotify: () -> Boolean,
    /** Posts the ring's notification; false when nothing was posted. */
    private val notify: suspend (CallRing) -> Boolean,
    /** Opens the ring in the app when the app is in front; false when it is not, or another call is on. */
    private val openInApp: suspend (CallRing) -> Boolean,
    private val diag: Diag = Diag.Silent,
) {
    suspend fun show(ring: CallRing): Boolean {
        if (canNotify()) return notify(ring)
        val shown = openInApp(ring)
        diag.info(AREA, if (shown) "notifications off: ring shown in the app" else "notifications off and the app not in front")
        return shown
    }

    private companion object {
        const val AREA = "Ring"
    }
}

/**
 * The phone's ringtone and ring buzz for a ring shown only in the app, with
 * no notification to ring for it. The ringtone plays on the ring stream, so
 * the ringer mode and Do Not Disturb silence it as they would a phone call;
 * the buzz follows the ringer mode and the phone's "vibrate for calls". One
 * call at a time. It stops when told ([stop]) or by itself at the ring's end.
 */
class InAppRinger(private val context: Context, private val diag: Diag = Diag.Silent) {
    private val main = Handler(Looper.getMainLooper())
    private var callId: Id? = null
    private var ringtone: Ringtone? = null
    private var vibrator: Vibrator? = null
    private val runOut = Runnable { synchronized(this) { stopNow() } }

    /** The call it rings for now, or null. */
    val ringing: Id? get() = synchronized(this) { callId }

    /** Rings for [callId] for at most [forMillis]; a second start for the same call changes nothing. */
    fun start(callId: Id, forMillis: Long) {
        synchronized(this) { startLocked(callId, forMillis) }
    }

    /** Stops [callId]'s ring; another call's ring is left alone. */
    fun stop(callId: Id) {
        synchronized(this) { if (this.callId == callId) stopNow() }
    }

    private fun startLocked(callId: Id, forMillis: Long) {
        if (this.callId == callId) return
        stopNow()
        if (forMillis <= 0) return
        this.callId = callId
        ringtone = runCatching { playRingtone() }
            .onFailure { diag.warn(AREA, "in-app ringtone failed: ${it.javaClass.simpleName}") }
            .getOrNull()
        vibrator = runCatching { if (shouldBuzz()) buzz() else null }
            .onFailure { diag.warn(AREA, "in-app ring buzz failed: ${it.javaClass.simpleName}") }
            .getOrNull()
        main.postDelayed(runOut, forMillis)
    }

    private fun stopNow() {
        main.removeCallbacks(runOut)
        runCatching { ringtone?.stop() }
        runCatching { vibrator?.cancel() }
        ringtone = null
        vibrator = null
        callId = null
    }

    private fun playRingtone(): Ringtone? {
        val uri = RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_RINGTONE)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
            ?: return null
        val tone = RingtoneManager.getRingtone(context, uri) ?: return null
        tone.audioAttributes = RING_AUDIO
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) tone.isLooping = true
        tone.play()
        return tone
    }

    /** Silent: no buzz. Vibrate: a buzz. Ring: a buzz when the phone's "vibrate for calls" is on. */
    private fun shouldBuzz(): Boolean {
        val audio = context.getSystemService(AudioManager::class.java) ?: return false
        return when (audio.ringerMode) {
            AudioManager.RINGER_MODE_SILENT -> false
            AudioManager.RINGER_MODE_VIBRATE -> true
            // Android 13+ applies the phone's ring vibration setting to a ringtone's buzz itself.
            else -> Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ||
                Settings.System.getInt(context.contentResolver, VIBRATE_WHEN_RINGING, 0) != 0
        }
    }

    private fun buzz(): Vibrator? {
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Vibrator::class.java)
        }
        if (vibrator == null || !vibrator.hasVibrator()) return null
        when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> vibrator.vibrate(
                VibrationEffect.createWaveform(PATTERN, REPEAT_FROM),
                VibrationAttributes.createForUsage(VibrationAttributes.USAGE_RINGTONE),
            )
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.O -> {
                @Suppress("DEPRECATION")
                vibrator.vibrate(VibrationEffect.createWaveform(PATTERN, REPEAT_FROM), RING_AUDIO)
            }
            else -> {
                @Suppress("DEPRECATION")
                vibrator.vibrate(PATTERN, REPEAT_FROM, RING_AUDIO)
            }
        }
        return vibrator
    }

    private companion object {
        const val AREA = "Ring"

        val RING_AUDIO: AudioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        /** A phone's ring, as the ring notification's own buzz: on 800 ms, off 600 ms, again. */
        val PATTERN = longArrayOf(0, 800, 600, 800, 600)
        const val REPEAT_FROM = 1

        /** The phone's "vibrate for calls" before Android 13 (a system setting, 1 when on). */
        const val VIBRATE_WHEN_RINGING = "vibrate_when_ringing"
    }
}
