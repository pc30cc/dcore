package app.core.feature.main

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.core.LocalAppGraph
import kotlinx.coroutines.delay

/** While the main screens are in front, the home goes where the phone is ([app.core.places.HomeFollows]). */
@Composable
internal fun HomeFollowsPhone() {
    val follows = LocalAppGraph.current.homeFollows
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(follows, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            // The first pages first; nobody waits for this.
            delay(SETTLE_MS)
            follows.check()
        }
    }
}

private const val SETTLE_MS = 3_000L
