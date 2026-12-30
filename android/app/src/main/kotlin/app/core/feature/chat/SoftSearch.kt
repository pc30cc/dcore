package app.core.feature.chat

import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.AppIconButton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion

/**
 * A search as a soft capsule without an edge: the glass, the words and,
 * where it is [clearable], the way to empty it once there are any. [input]
 * goes on the field itself (its focus, a tag).
 */
@Composable
internal fun SoftSearch(value: String, onValue: (String) -> Unit, hint: String, modifier: Modifier = Modifier, input: Modifier = Modifier, clearable: Boolean = false) {
    val t = AppTheme.template
    val keyboard = LocalSoftwareKeyboardController.current
    // Beside the glass in every script: a name typed in Latin letters does not start at the far end.
    val beside = if (LocalLayoutDirection.current == LayoutDirection.Rtl) TextAlign.Right else TextAlign.Left
    Row(
        modifier
            .heightIn(min = TopLayout.search)
            .clip(CircleShape)
            .background(t.colors.surface2)
            .padding(start = TopLayout.searchPad, end = if (clearable) 0.dp else TopLayout.searchPad),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TopLayout.searchGap),
    ) {
        Icon(AppIcons.Search, contentDescription = null, tint = t.colors.text2, modifier = Modifier.size(TopLayout.searchIcon))
        BasicTextField(
            value = value,
            onValueChange = onValue,
            singleLine = true,
            textStyle = t.type.body.copy(color = t.colors.text, textDirection = TextDirection.Content, textAlign = beside),
            cursorBrush = SolidColor(t.colors.primary),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { keyboard?.hide() }),
            modifier = Modifier.weight(1f).then(input).semantics { contentDescription = hint },
            decorationBox = { field ->
                Box(contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) Text(hint, style = t.type.body, color = t.colors.text3, maxLines = 1)
                    Box(Modifier.fillMaxWidth(), propagateMinConstraints = true) { field() }
                }
            },
        )
        if (clearable) {
            // Its room is kept: the words do not move when it comes.
            Box(Modifier.size(TopLayout.search)) {
                // Named in full: the row's own kind would not be allowed in here.
                androidx.compose.animation.AnimatedVisibility(value.isNotEmpty(), enter = fadeIn(tween(Motion.SHORT_MS)), exit = fadeOut(tween(Motion.INSTANT_MS))) {
                    AppIconButton(AppIcons.Close, brandString(R.string.ui_clear), { onValue("") }, iconSize = TopLayout.searchIcon, tint = t.colors.text2)
                }
            }
        }
    }
}
