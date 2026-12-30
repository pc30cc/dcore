package app.core.feature.referral

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.paywall.Metal
import app.core.feature.paywall.PANEL_ALPHA
import app.core.feature.paywall.SHADE
import app.core.feature.settings.PageIcons
import app.core.i18n.Numerals
import app.core.i18n.brandPlural
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.ReferralInfo
import app.core.model.ReferralMonth
import app.core.model.ReferralQualify
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlinx.coroutines.delay

/** A pane of dark glass on the aurora, as wide as the ticket: white words are read on it wherever a light stands behind it. */
@Composable
internal fun DarkPane(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(AppTheme.template.radii.xl)
    Column(
        modifier
            .widthIn(max = TicketLayout.widest)
            .fillMaxWidth()
            .background(SHADE.copy(alpha = PANEL_ALPHA), shape)
            .border(1.dp, Color.White.copy(alpha = 0.2f), shape)
            .padding(horizontal = Space.lg, vertical = FriendsLayout.edge),
        content = content,
    )
}

/**
 * The friends who came, a circle filling for each: a clock on the ones whose
 * photo is still waited for, a heart once the gift is given, and the next
 * places empty. Then what came of it for this person, while it brings them
 * something. No names: who they are stays theirs.
 */
@Composable
internal fun FriendsPane(info: ReferralInfo, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val language = screenLanguage()
    val own = info.rewards.inviter != null
    val waiting = (info.waiting ?: 0).coerceIn(0, info.invited)
    DarkPane(modifier) {
        Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { heading() }, verticalAlignment = Alignment.CenterVertically) {
            Text(brandString(R.string.invite_joined), style = t.type.h3.evenLines(), color = Color.White, modifier = Modifier.weight(1f))
            Text(Numerals.format(info.invited, language), style = t.type.number, color = Color.White)
        }
        val places = ((info.invited + PLACES - 1) / PLACES * PLACES).coerceIn(PLACES, PLACES * ROWS_MOST)
        BoxWithConstraints(Modifier.padding(top = FriendsLayout.gap)) {
            val side = ((maxWidth - FriendsLayout.apart * (PLACES - 1)) / PLACES).coerceAtMost(FriendsLayout.friend)
            Column(verticalArrangement = Arrangement.spacedBy(FriendsLayout.gap)) {
                for (row in (0 until places).chunked(PLACES)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        for (place in row) {
                            Friend(
                                when {
                                    place < info.rewarded -> Stand.Given
                                    place < info.rewarded + waiting -> Stand.Waiting
                                    place < info.invited -> Stand.Came
                                    else -> Stand.Free
                                },
                                side,
                                order = place,
                            )
                        }
                    }
                }
            }
        }
        Column(Modifier.padding(top = FriendsLayout.gap), verticalArrangement = Arrangement.spacedBy(FriendsLayout.lines)) {
            whenItComes(info, waiting)?.let { Note(it, AppIcons.Clock) }
            if (own) {
                Told(PageIcons.Gift, brandString(R.string.invite_rewarded), Numerals.format(info.rewarded, language))
                info.month?.takeIf { it.limit > 0 }?.let { ThisMonth(it, friendsStill = info.rewards.invitee != null) }
            }
        }
    }
}

/**
 * When the gift comes, for how many who are on the way, or in general: this
 * person's own while the month has room for it, else only the friend's.
 * Null where there is none, and in a full month with nobody on the way:
 * [ThisMonth] says it all then.
 */
@Composable
private fun whenItComes(info: ReferralInfo, waiting: Int): String? {
    val face = info.qualify == ReferralQualify.Verified
    val full = info.month?.full == true
    val onTheWay = when {
        info.rewards.inviter != null && !full -> if (face) R.plurals.invite_waiting_face else R.plurals.invite_waiting
        info.rewards.invitee != null -> if (face) R.plurals.invite_waiting_theirs_face else R.plurals.invite_waiting_theirs
        else -> return null
    }
    return when {
        waiting > 0 -> brandPlural(onTheWay, waiting, Numerals.format(waiting, screenLanguage()))
        full -> null
        else -> brandString(if (face) R.string.invite_when_face else R.string.invite_when)
    }
}

/** «این ماه ۳ از ۱۰», and once the month is full, when it goes on. */
@Composable
private fun ThisMonth(month: ReferralMonth, friendsStill: Boolean) {
    val language = screenLanguage()
    val given = month.given.coerceIn(0, month.limit)
    Column(verticalArrangement = Arrangement.spacedBy(Space.sm)) {
        Told(AppIcons.Heart, brandString(R.string.invite_month), brandString(R.string.invite_month_count, Numerals.format(given, language), Numerals.format(month.limit, language)))
        MonthBar(given / month.limit.toFloat())
        val again = month.opensAt?.takeIf { month.full } ?: return@Column
        val clock = rememberChatClock()
        val day = clock.day(clock.date(again), rememberToday(rememberMinuteNow()))
        val t = AppTheme.template
        Column(Modifier.padding(top = Space.xs).semantics(mergeDescendants = true) {}) {
            Text(brandString(R.string.invite_full_title), style = t.type.bodyStrong, color = Metal.Gold.light)
            Text(brandString(if (friendsStill) R.string.invite_full_friends else R.string.invite_full_again, day), style = t.type.bodySm.evenLines(), color = SOFT_WHITE)
        }
    }
}

/** How much of the month's gifts was given, in gold; it fills from where the page is read from. */
@Composable
private fun MonthBar(share: Float) {
    val still = LocalReducedMotion.current
    val filled = remember { Animatable(if (still) share else 0f) }
    LaunchedEffect(share) { filled.animateTo(share, tween(if (still) 0 else BAR_MS, delayMillis = if (still) 0 else BAR_AFTER_MS, easing = Motion.EmphasizedDecelerate)) }
    Box(
        Modifier.fillMaxWidth().height(FriendsLayout.bar).drawBehind {
            val round = CornerRadius(size.height / 2f)
            drawRoundRect(Color.White.copy(alpha = 0.2f), cornerRadius = round)
            val part = size.width * filled.value
            if (part <= 0f) return@drawBehind
            // One of many is still seen as one.
            val wide = part.coerceAtLeast(size.height)
            drawRoundRect(GOLD, Offset(if (layoutDirection == LayoutDirection.Rtl) size.width - wide else 0f, 0f), Size(wide, size.height), round)
        },
    )
}

/**
 * How it goes, before anybody has come: send it, they come, and what then
 * comes to whom, with the month's limit said at once rather than when it is
 * reached.
 */
@Composable
internal fun StepsPane(info: ReferralInfo, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val language = screenLanguage()
    val gift = whatBothGet(info)
    DarkPane(modifier) {
        Text(brandString(R.string.invite_how), style = t.type.h3, color = Color.White, modifier = Modifier.semantics { heading() })
        val steps = listOfNotNull(
            InviteIcons.Send to brandString(R.string.invite_how_send),
            AppIcons.Person to brandString(if (info.qualify == ReferralQualify.Verified) R.string.invite_how_join_face else R.string.invite_how_join),
            gift?.let { PageIcons.Gift to it },
        )
        steps.forEachIndexed { i, (icon, words) ->
            Row(
                Modifier.fillMaxWidth().padding(top = FriendsLayout.gap).semantics(mergeDescendants = true) {},
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.md),
            ) {
                Disc(icon, gold = i == steps.lastIndex && gift != null)
                Text(words, style = t.type.body.evenLines(), color = Color.White, modifier = Modifier.weight(1f))
            }
        }
        info.month?.takeIf { it.limit > 0 && info.rewards.inviter != null }?.let {
            Text(brandString(R.string.invite_limit, Numerals.format(it.limit, language)), style = t.type.bodySm, color = SOFT_WHITE, modifier = Modifier.padding(top = FriendsLayout.gap))
        }
    }
}

/** «هر دوتون یه بوست می‌گیرین», or each side's part when they differ; null when nobody gets anything. */
@Composable
private fun whatBothGet(info: ReferralInfo): String? {
    val yours = info.rewards.inviter?.let { rewardText(it) }
    val theirs = info.rewards.invitee?.let { rewardText(it) }
    return when {
        yours != null && info.rewards.inviter == info.rewards.invitee -> brandString(R.string.invite_reward_both, yours)
        yours != null && theirs != null -> brandString(R.string.invite_reward_each, yours, theirs)
        yours != null -> brandString(R.string.invite_reward_you, yours)
        theirs != null -> brandString(R.string.invite_reward_friend, theirs)
        else -> null
    }
}

/** A small white-glass disc with a mark; [gold] where it is the gift. */
@Composable
private fun Disc(icon: ImageVector, gold: Boolean) {
    Box(Modifier.size(FriendsLayout.disc).background(if (gold) GOLD else Color.White.copy(alpha = 0.18f), CircleShape), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = if (gold) Metal.Gold.mark else Color.White, modifier = Modifier.size(FriendsLayout.discIcon))
    }
}

/** A line under the friends: a mark, and what it says. */
@Composable
private fun Note(words: String, icon: ImageVector) {
    val t = AppTheme.template
    Row(horizontalArrangement = Arrangement.spacedBy(FriendsLayout.told)) {
        Icon(icon, contentDescription = null, tint = SOFT_WHITE, modifier = Modifier.padding(top = Space.xxs).size(FriendsLayout.mark))
        Text(words, style = t.type.bodySm.evenLines(), color = SOFT_WHITE, modifier = Modifier.weight(1f))
    }
}

/** What there is, and how much of it. */
@Composable
private fun Told(icon: ImageVector, what: String, much: String) {
    val t = AppTheme.template
    Row(
        Modifier.fillMaxWidth().heightIn(min = FriendsLayout.toldLeast).semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(FriendsLayout.told),
    ) {
        Icon(icon, contentDescription = null, tint = GOLD, modifier = Modifier.size(FriendsLayout.mark))
        Text(what, style = t.type.body, color = Color.White, modifier = Modifier.weight(1f))
        Text(much, style = t.type.bodyStrong, color = Color.White)
    }
}

/** How a place for a friend stands: free, they came, their photo is waited for, their gift was given. */
private enum class Stand { Free, Came, Waiting, Given }

/** A friend's place: an empty ring, then a person, then a heart; whoever is there already pops in, one after the other. */
@Composable
private fun Friend(stand: Stand, side: Dp, order: Int) {
    val t = AppTheme.template
    val still = LocalReducedMotion.current
    val there = stand != Stand.Free
    val shown = remember { Animatable(if (still || !there) 1f else 0f) }
    LaunchedEffect(there) {
        if (shown.value < 1f) {
            delay(FRIENDS_AFTER_MS + order * FRIEND_EVERY_MS)
            shown.animateTo(1f, Motion.badgePop())
        }
    }
    Box(
        Modifier.size(side).drawBehind {
            val dash = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx()))
            if (!there || shown.value < 1f) drawCircle(Color.White.copy(alpha = 0.42f), size.minDimension / 2f - 1.dp.toPx(), style = Stroke(1.5.dp.toPx(), pathEffect = dash))
        },
        contentAlignment = Alignment.Center,
    ) {
        if (!there) {
            Icon(AppIcons.Plus, contentDescription = null, tint = Color.White.copy(alpha = 0.6f), modifier = Modifier.size(FriendsLayout.free))
            return@Box
        }
        Box(
            Modifier.matchParentSize().graphicsLayer {
                scaleX = shown.value
                scaleY = shown.value
                alpha = shown.value.coerceAtMost(1f)
            },
            contentAlignment = Alignment.Center,
        ) {
            val fill = if (stand == Stand.Given) Modifier.background(t.paints.likeFill, CircleShape) else Modifier.background(Color.White.copy(alpha = 0.2f), CircleShape)
            Box(fill.matchParentSize(), contentAlignment = Alignment.Center) {
                Icon(if (stand == Stand.Given) AppIcons.Heart else AppIcons.Person, contentDescription = null, tint = Color.White, modifier = Modifier.size(FriendsLayout.friendIcon))
            }
            if (stand == Stand.Waiting) {
                Box(Modifier.align(Alignment.BottomEnd).size(FriendsLayout.badge).background(Color.White, CircleShape), contentAlignment = Alignment.Center) {
                    Icon(AppIcons.Clock, contentDescription = null, tint = SHADE, modifier = Modifier.size(FriendsLayout.badgeIcon))
                }
            }
        }
    }
}

/** Places for friends on a row, and the most rows drawn: the number says the rest. */
private const val PLACES = 5
private const val ROWS_MOST = 2
private const val FRIENDS_AFTER_MS = 240L
private const val FRIEND_EVERY_MS = 90L
private const val BAR_MS = 900
private const val BAR_AFTER_MS = 420

private object FriendsLayout {
    val edge = 14.dp
    val gap = 14.dp
    val lines = 10.dp

    /** A friend's place, and the least there is between two: on a narrow phone they are drawn smaller. */
    val friend = 48.dp
    val apart = 10.dp
    val friendIcon = 22.dp
    val free = 18.dp
    val badge = 20.dp
    val badgeIcon = 14.dp
    val told = 10.dp
    val toldLeast = 28.dp
    val mark = 18.dp
    val bar = 6.dp
    val disc = 40.dp
    val discIcon = 20.dp
}
