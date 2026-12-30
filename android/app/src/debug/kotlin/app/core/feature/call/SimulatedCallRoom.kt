package app.core.feature.call

import app.core.model.CallToken
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * A room for the debug build's sample backend: no media server, no WebRTC,
 * no sound. It "joins" after a short wait and the other person "arrives" a
 * moment later and talks, a sentence and a breath at a time ([SENTENCE]), so
 * a call placed against the sample walks through every phase and its rings
 * have a voice to follow. Debug only ([CallRooms]); calls cannot connect for
 * real without a media server.
 */
class SimulatedCallRoom(
    private val joinDelayMs: Long = 600,
    private val peerDelayMs: Long = 900,
) : CallRoom {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val _events = MutableSharedFlow<CallRoom.Event>(extraBufferCapacity = 16)
    override val events: Flow<CallRoom.Event> = _events.asSharedFlow()

    private val _audioRoutes = MutableStateFlow(AudioRoutes(selected = AudioRoute.Earpiece))
    override val audioRoutes: StateFlow<AudioRoutes> = _audioRoutes.asStateFlow()

    private val _voice = MutableStateFlow(0f)
    override val voice: StateFlow<Float> = _voice.asStateFlow()

    private var joined = false
    private var peer = false
    private var arriving: Job? = null

    override suspend fun connect(credentials: CallToken, wantsVideo: Boolean, wantsMicrophone: Boolean): CallRoom.Result {
        delay(joinDelayMs)
        joined = true
        arriving = scope.launch {
            delay(peerDelayMs)
            peer = true
            _events.tryEmit(CallRoom.Event.PeerPresence(present = true))
            repeat(SENTENCES) {
                for (level in SENTENCE) {
                    _voice.value = level
                    delay(SYLLABLE_MS)
                }
            }
        }
        return CallRoom.Result.Joined(microphone = wantsMicrophone, camera = wantsVideo)
    }

    override suspend fun setMicrophone(enabled: Boolean): Boolean = joined
    override suspend fun setCamera(enabled: Boolean): Boolean = joined

    override fun setSpeaker(on: Boolean) {
        _audioRoutes.value = _audioRoutes.value.copy(selected = if (on) AudioRoute.Speaker else AudioRoute.Earpiece)
    }

    override fun selectRoute(route: AudioRoute) {
        _audioRoutes.value = _audioRoutes.value.copy(selected = route)
    }

    override suspend fun switchCamera(front: Boolean): Boolean = joined

    override val hasRemoteParticipant: Boolean get() = peer

    override suspend fun disconnect() {
        arriving?.cancel()
        joined = false
        peer = false
        _voice.value = 0f
    }

    override fun release() {
        scope.cancel()
    }

    private companion object {
        /** How loud one sentence is, syllable by syllable, and the breath after it, as a media server would report it. */
        val SENTENCE = listOf(0.32f, 0.5f, 0.42f, 0.64f, 0.5f, 0.36f, 0.56f, 0.24f, 0f, 0f, 0f, 0f)
        const val SYLLABLE_MS = 400L

        /** Half an hour of them: they end with the call, and by themselves in a test that waits for the clock to run dry. */
        const val SENTENCES = 375
    }
}
