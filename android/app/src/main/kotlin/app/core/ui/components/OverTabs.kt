package app.core.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf

/** What a tab draws over the whole main screen, its tab bar included, in the same window: glass over it blurs the tab itself. */
@Stable
class OverTabs {
    var content by mutableStateOf<(@Composable () -> Unit)?>(null)
}

/** The main screen's [OverTabs]; null for a screen drawn alone, which draws it over itself. */
val LocalOverTabs = staticCompositionLocalOf<OverTabs?> { null }
