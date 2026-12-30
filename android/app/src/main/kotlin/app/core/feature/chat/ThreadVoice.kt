package app.core.feature.chat

import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Build
import app.core.common.Diag
import app.core.media.VoiceEngine
import app.core.media.VoicePlayback
import app.core.media.VoicePlayer
import app.core.model.Id
import app.core.model.MessageMedia
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/** A [VoiceEngine] that can be taken to any place of the sound, and play it faster. */
interface SeekingVoiceEngine : VoiceEngine {
    fun seekTo(ms: Long)

    /** [pace] times as fast, for what plays now and next; the voice keeps its pitch. */
    fun pace(pace: Float)
}

/** The thread's player, over [MediaPlayer]. */
class ThreadVoiceEngine : SeekingVoiceEngine {
    private var player: MediaPlayer? = null
    private var pace = 1f

    override fun start(file: File, onEnd: () -> Unit, onError: () -> Unit): Long {
        release()
        val next = MediaPlayer()
        try {
            next.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            next.setDataSource(file.absolutePath)
            next.setOnCompletionListener { onEnd() }
            next.setOnErrorListener { _, _, _ ->
                onError()
                true
            }
            next.prepare()
            next.start()
        } catch (e: Exception) {
            next.release()
            throw e
        }
        player = next
        applyPace()
        return next.duration.toLong().coerceAtLeast(0)
    }

    override fun pause() {
        runCatching { player?.takeIf { it.isPlaying }?.pause() }
    }

    override fun resume() {
        runCatching { player?.start() }
        applyPace()
    }

    override fun positionMs(): Long = runCatching { player?.currentPosition?.toLong() }.getOrNull() ?: 0L

    override fun seekTo(ms: Long) {
        val now = player ?: return
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) now.seekTo(ms, MediaPlayer.SEEK_CLOSEST) else now.seekTo(ms.toInt())
        }
    }

    override fun pace(pace: Float) {
        this.pace = pace
        applyPace()
    }

    /** Only while it plays: a pace given to a paused player would start it. */
    private fun applyPace() {
        val now = player ?: return
        runCatching { if (now.isPlaying && now.playbackParams.speed != pace) now.playbackParams = now.playbackParams.setSpeed(pace) }
    }

    override fun release() {
        player?.let { runCatching { it.release() } }
        player = null
    }
}

/**
 * The voice messages of a thread: one plays at a time ([VoicePlayer]), and
 * where the engine can ([SeekingVoiceEngine]) the one playing or paused is
 * taken to another place, and all of them play faster.
 */
class ThreadVoicePlayer(
    private val scope: CoroutineScope,
    source: suspend (Id, MessageMedia) -> File?,
    engine: VoiceEngine,
    diag: Diag,
    onFailed: (offline: Boolean) -> Unit = {},
) {
    private val player = VoicePlayer(scope, source, engine, diag, onFailed)
    private val seeking = engine as? SeekingVoiceEngine

    /** The place a message was just taken to, until the player reports from there: at its next tick, or once it plays on. */
    private val sought = MutableStateFlow<Pair<String, Long>?>(null)

    val state: StateFlow<VoicePlayback?> = combine(player.state, sought) { now, to ->
        if (now != null && to != null && to.first == now.key) now.copy(positionMs = to.second) else now
    }.stateIn(scope, SharingStarted.Eagerly, null)

    private val _pace = MutableStateFlow(if (seeking != null) VOICE_PACES.first() else null)

    /** How fast they play; null where the engine has one pace and cannot be taken to a place. */
    val pace: StateFlow<Float?> = _pace.asStateFlow()

    fun toggle(key: String, conversationId: Id, media: MessageMedia) {
        player.toggle(key, conversationId, media)
        sought.value = null
    }

    /** Takes the message [key], playing or paused, to the place [to] of its length (0 to 1); another one stays where it is. */
    fun seek(key: String, to: Float) {
        val now = player.state.value?.takeIf { it.key == key && !it.loading && it.durationMs > 0 } ?: return
        val at = (now.durationMs * to.coerceIn(0f, 1f)).toLong()
        (seeking ?: return).seekTo(at)
        val place = key to at
        sought.value = place
        if (now.playing) {
            scope.launch {
                delay(VoicePlayer.TICK_MS * 2)
                sought.compareAndSet(place, null)
            }
        }
    }

    /** What plays now, and next, plays [pace] times as fast. */
    fun pace(pace: Float) {
        (seeking ?: return).pace(pace)
        _pace.value = pace
    }

    fun stop() = player.stop()

    fun pause() = player.pause()
}

/** The paces a voice message can play at, in the order a tap goes through them. */
internal val VOICE_PACES = listOf(1f, 1.5f, 2f)

/** The pace after [pace]. */
internal fun nextPace(pace: Float): Float = VOICE_PACES[(VOICE_PACES.indexOf(pace) + 1) % VOICE_PACES.size]
