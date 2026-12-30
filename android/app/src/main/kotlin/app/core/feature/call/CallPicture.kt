package app.core.feature.call

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import io.livekit.android.room.track.VideoTrack

/**
 * One moving picture of a call, as the call's screens hold it: they say where
 * it goes and whether it is a mirror, [draw] knows what it is made of (a
 * LiveKit track in the app). A new [key] gets a new view, never the last
 * frame of the one before. Until its first frame ([seen]) it is clear, and
 * what lies under it shows.
 */
@Immutable
class CallPicture(val key: Any, val seen: Boolean = true, val draw: @Composable (modifier: Modifier, mirror: Boolean) -> Unit) {
    override fun equals(other: Any?): Boolean = other is CallPicture && other.key == key && other.seen == seen
    override fun hashCode(): Int = key.hashCode()
}

/** What a video call has to show: the other person's picture and this phone's own, each while its camera is on. */
@Immutable
data class CallPictures(val theirs: CallPicture? = null, val own: CallPicture? = null)

/** [track] for the call's screens, drawn by [room]'s own renderer; null while there is none. [seen]: a frame of it has come. */
@Composable
internal fun rememberTrackPicture(track: VideoTrack?, room: LiveKitRoom?, seen: Boolean = true): CallPicture? = remember(track, room, seen) {
    if (track == null || room == null) null
    else CallPicture(track, seen) { modifier, mirror -> VideoView(track, room, modifier, mirror) }
}
