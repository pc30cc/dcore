package app.core.feature.support

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.feature.settings.PageIcons
import app.core.model.HelpTopicKind
import app.core.ui.components.LogoMark
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Tint

/** The team as the other side of a talk: the app's own mark on a soft disc. Decoration: its name stands beside it. */
@Composable
internal fun TeamAvatar(size: Dp, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Box(
        modifier.size(size).background(t.colors.primaryTint, CircleShape).border(1.dp, t.colors.line, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        LogoMark(size * MARK)
    }
}

private const val MARK = 0.66f

/** A breath of the accent at the top of a help or safety page, gone before its first card. */
@Composable
internal fun Modifier.pageWash(tint: Tint = AppTheme.template.tints.violet): Modifier = drawBehind {
    drawRect(Brush.radialGradient(listOf(tint.fill, tint.fill.copy(alpha = 0f)), center = Offset(size.width / 2f, 0f), radius = size.width * 0.96f))
}

/** What stands for something in a list: its icon and the colour of its tile. */
internal class Look(val icon: ImageVector, val tint: Tint)

/** What stands for a topic of the common questions. */
@Composable
internal fun helpTopicLook(topic: HelpTopicKind): Look {
    val tints = AppTheme.template.tints
    return when (topic) {
        HelpTopicKind.Account -> Look(AppIcons.Person, tints.violet)
        HelpTopicKind.Profile -> Look(AppIcons.Image, tints.rose)
        HelpTopicKind.Matching -> Look(AppIcons.HeartLine, tints.rose)
        HelpTopicKind.ChatCalls -> Look(AppIcons.Message, tints.sky)
        HelpTopicKind.Safety -> Look(AppIcons.Shield, tints.mint)
        HelpTopicKind.Subscriptions -> Look(AppIcons.Crown, tints.sand)
        HelpTopicKind.Privacy -> Look(AppIcons.Lock, tints.sky)
        HelpTopicKind.SignIn -> Look(PageIcons.Phone, tints.mint)
        HelpTopicKind.Unknown -> Look(PageIcons.Question, tints.violet)
    }
}

/** What stands for a request's topic ([SUPPORT_CATEGORY_KEYS]); a topic this build does not know is a talk like any other. */
@Composable
internal fun supportCategoryLook(key: String): Look {
    val tints = AppTheme.template.tints
    return when (key) {
        "account" -> Look(AppIcons.Person, tints.violet)
        "billing" -> Look(PageIcons.Card, tints.sand)
        SAFETY_CATEGORY -> Look(AppIcons.Shield, tints.mint)
        "bug" -> Look(PageIcons.Bug, tints.rose)
        "privacy" -> Look(AppIcons.Lock, tints.sky)
        "feedback" -> Look(PageIcons.Bulb, tints.sand)
        else -> Look(AppIcons.Message, tints.violet)
    }
}
