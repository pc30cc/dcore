package app.core.feature.card

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.model.ItemKind
import app.core.model.LikedItem
import app.core.model.ProfileCard
import app.core.ui.theme.AppTheme

// A birthday someone chose to show: the day is theirs, and «تبریک بگو» is an ordinary like
// with a note, so it costs what a like costs and starts a chat only when they like back.

/** The like «تبریک بگو» opens: their first photo with the wish written, or null when it is not their birthday. */
@Composable
@ReadOnlyComposable
fun birthdayWish(card: ProfileCard): LikeTarget? {
    if (!card.birthday) return null
    val photo = card.photos.firstOrNull() ?: return null
    return LikeTarget(card, LikedItem(ItemKind.Photo, photo.id), photoIndex = 0, note = brandString(R.string.birthday_wish))
}

/** «تبریک بگو»: a filled pill in a 48 dp target. */
@Composable
fun CongratulateButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val t = AppTheme.template
    Box(
        modifier
            .heightIn(min = 48.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .heightIn(min = 36.dp)
                .background(t.paints.tagFill, CircleShape)
                .padding(horizontal = 14.dp, vertical = 6.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(brandString(R.string.birthday_congratulate), style = t.type.captionStrong, color = t.colors.onPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** On an open profile: «امروز تولدشه!» on a card of its own, first of all, and the button under it. */
@Composable
internal fun BirthdayCard(onCongratulate: (() -> Unit)?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val tint = t.tints.violet
    Row(
        modifier
            .fillMaxWidth()
            .tinted(tint, RoundedCornerShape(t.radii.xl))
            // The button's own target already keeps it off the card's foot.
            .padding(start = CardLayout.pad, end = CardLayout.pad, top = CardLayout.pad, bottom = if (onCongratulate != null) CardLayout.gap else CardLayout.pad),
        horizontalArrangement = Arrangement.spacedBy(CardLayout.goalGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CardSign(ProfileIcons.Cake, tint)
        Column(Modifier.weight(1f)) {
            Text(brandString(R.string.birthday_today_long), style = t.type.h2, color = t.colors.text)
            if (onCongratulate != null) CongratulateButton(onCongratulate)
        }
    }
}
