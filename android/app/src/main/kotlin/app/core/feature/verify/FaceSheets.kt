package app.core.feature.verify

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.deck.Sheet
import app.core.feature.deck.SheetTitle
import app.core.i18n.brandString
import app.core.model.VerificationStatus
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PrimaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme

/** What a badge says, after a tap on somebody's; with [onMine] the reader, who has none, can go and get one. */
@Composable
internal fun BadgeSheet(onMine: (() -> Unit)?, onDismiss: () -> Unit) = Sheet(onDismiss) {
    val close = LocalSheetClose.current
    BadgeWords(brandString(R.string.ui_verified), brandString(R.string.verify_about_line)) { VerifiedBadge(SheetSizes.badge) }
    if (onMine != null) {
        Spacer(Modifier.height(SheetSizes.actions))
        PrimaryButton(brandString(R.string.verify_about_me), { close(onMine) })
    }
}

/**
 * Asks before the main photo changes while something stands on it: the
 * badge, or a film the team is comparing with it. What the returned function
 * is given runs at once when nothing does, else after a yes.
 */
@Composable
internal fun rememberMainPhotoGuard(ui: FaceCheckUi?): (() -> Unit) -> Unit {
    var asked by remember { mutableStateOf<(() -> Unit)?>(null) }
    val state = ui?.said?.state
    asked?.let { change ->
        MainPhotoSheet(waits = state == VerificationStatus.Pending, onChange = change, onDismiss = { asked = null })
    }
    return { change -> if (state == VerificationStatus.Verified || state == VerificationStatus.Pending) asked = change else change() }
}

/** What another main photo costs: the badge, or the film that [waits]. */
@Composable
internal fun MainPhotoSheet(waits: Boolean, onChange: () -> Unit, onDismiss: () -> Unit) = Sheet(onDismiss) {
    val close = LocalSheetClose.current
    BadgeWords(brandString(R.string.verify_photo_title), brandString(if (waits) R.string.verify_photo_waits else R.string.verify_photo_line)) {
        if (waits) WaitSign() else VerifiedBadge(SheetSizes.badge)
    }
    Spacer(Modifier.height(SheetSizes.actions))
    PrimaryButton(brandString(R.string.verify_photo_go), { close(onChange) })
    TextAction(brandString(R.string.verify_photo_stay), { close {} }, kind = TextActionKind.Neutral, modifier = Modifier.align(Alignment.CenterHorizontally))
}

/** In the badge's place while there is none yet: a film is being looked at. */
@Composable
private fun WaitSign() {
    val tint = AppTheme.template.tints.sand
    Box(Modifier.size(SheetSizes.badge).background(tint.fill, CircleShape), contentAlignment = Alignment.Center) {
        Icon(AppIcons.Clock, contentDescription = null, tint = tint.ink, modifier = Modifier.size(SheetSizes.clock))
    }
}

/** The badge over what is said about it, in the sheet's middle. */
@Composable
private fun ColumnScope.BadgeWords(title: String, line: String, badge: @Composable () -> Unit) {
    val t = AppTheme.template
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Spacer(Modifier.height(SheetSizes.top))
        badge()
        SheetTitle(title, Modifier.padding(top = SheetSizes.title), centred = true)
        Text(line, style = t.type.body.evenLines(), color = t.colors.text2, textAlign = TextAlign.Center, modifier = Modifier.padding(top = SheetSizes.line))
    }
}

private object SheetSizes {
    val badge = 72.dp
    val clock = 34.dp
    val top = 6.dp
    val title = 12.dp
    val line = 6.dp
    val actions = 20.dp
}
