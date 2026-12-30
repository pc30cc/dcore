package app.core.feature.verify

import android.net.Uri
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.compose.ContentFrame
import androidx.media3.ui.compose.SURFACE_TYPE_TEXTURE_VIEW
import app.core.R
import app.core.i18n.brandString
import app.core.media.LocalVideoPlayers
import java.io.File

/**
 * The [film] again and again, without a sound, on one of the app's players
 * (held while this shows and the app is in front). It is shown as the mirror
 * the person filmed themselves in; the file itself is not mirrored. Black
 * until its first picture, and where the app has no players (tests).
 */
@OptIn(UnstableApi::class)
@Composable
internal fun FaceFilm(film: File, modifier: Modifier = Modifier) {
    val players = LocalVideoPlayers.current
    val said = brandString(R.string.verify_film_said)
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val inFront = lifecycle.isAtLeast(Lifecycle.State.STARTED)
    var player by remember { mutableStateOf<ExoPlayer?>(null) }
    if (players != null) {
        DisposableEffect(players, film, inFront) {
            if (!inFront) return@DisposableEffect onDispose { }
            val owner = Any()
            val held = players.pool.acquire(owner) { player = null }
            held.repeatMode = Player.REPEAT_MODE_ALL
            held.volume = 0f
            held.setMediaItem(MediaItem.fromUri(Uri.fromFile(film)))
            held.prepare()
            held.playWhenReady = true
            player = held
            onDispose {
                if (player === held) player = null
                players.pool.release(owner)
            }
        }
    }
    Box(modifier.background(Color.Black).semantics { contentDescription = said }) {
        ContentFrame(
            player = player,
            modifier = Modifier.fillMaxSize().graphicsLayer { scaleX = -1f }.clearAndSetSemantics { },
            surfaceType = SURFACE_TYPE_TEXTURE_VIEW,
            contentScale = ContentScale.Crop,
            shutter = { Box(Modifier.fillMaxSize().background(Color.Black)) },
        )
    }
}
