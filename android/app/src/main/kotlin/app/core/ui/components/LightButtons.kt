package app.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.theme.AppTheme
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Space
import app.core.ui.theme.outerShadow

/** The one button on the [aurora]: white, its words in the aurora's own dark. [loading] shows it at work, and keeps it from a second tap. */
@Composable
fun LightButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, loading: Boolean = false) {
    val t = AppTheme.template
    val shape = buttonShape()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val active = enabled && !loading
    val scale by pressScale(pressed && active)
    val ink = auroraColors(t).ground
    val loadingLabel = brandString(R.string.ui_loading)
    Box(
        modifier
            .fillMaxWidth()
            .heightIn(min = LIGHT_BUTTON)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .outerShadow(shape, LIGHT_SHADOW)
            .clip(shape)
            .background(if (pressed || !enabled) Color.White.copy(alpha = 0.9f) else Color.White)
            .clickable(interactionSource = interaction, indication = null, enabled = active, role = Role.Button, onClick = onClick)
            .then(if (loading) Modifier.semantics { stateDescription = loadingLabel } else Modifier)
            .padding(horizontal = Space.xl, vertical = Space.sm),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = t.type.label, color = ink, textAlign = TextAlign.Center, modifier = Modifier.alpha(if (loading) 0f else 1f))
        if (loading) CircularProgressIndicator(color = ink, trackColor = ink.copy(alpha = 0.2f), strokeWidth = 2.5.dp, modifier = Modifier.size(22.dp))
    }
}

/** A quiet way on, in white on the [aurora]: 48 dp. */
@Composable
fun LightAction(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Box(
        modifier.heightIn(min = Space.minTouch).widthIn(min = 96.dp).clip(buttonShape()).clickable(role = Role.Button, onClick = onClick).padding(horizontal = Space.lg),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = AppTheme.template.type.link, color = Color.White.copy(alpha = 0.86f), textAlign = TextAlign.Center)
    }
}

private val LIGHT_BUTTON = 56.dp
private val LIGHT_SHADOW = listOf(ShadowLayer(0.dp, 10.dp, 24.dp, (-6).dp, Color(0xFF14062E).copy(alpha = 0.5f)))
