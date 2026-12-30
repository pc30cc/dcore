package app.core.ui.components

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.theme.AppTheme

/** What each tab's header draws at its start: the way to one's own profile. Null where there is none (a screen drawn alone). */
val LocalProfileButton = compositionLocalOf<(@Composable () -> Unit)?> { null }

/** One's own round photo, 36 dp in a 48 dp target; the silhouette until there is one. */
@Composable
fun ProfileButton(onClick: () -> Unit, photo: (@Composable BoxScope.() -> Unit)?) {
    val label = brandString(R.string.tab_profile)
    Box(
        Modifier
            .size(48.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .clearAndSetSemantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Avatar(36.dp, Modifier.border(1.5.dp, AppTheme.template.colors.onPhoto, CircleShape), photo = photo)
    }
}
