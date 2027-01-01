package app.core.feature.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.boost.boostsLeft
import app.core.feature.boost.messagesLeft
import app.core.feature.boost.superlikesLeft
import app.core.feature.card.messagesOffered
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.likes.SuperGold
import app.core.feature.paywall.planName
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.Entitlements
import app.core.model.PlanKey
import app.core.ui.components.RollingNumber
import app.core.ui.components.aurora
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint

/**
 * What the account has: the plan on the festive ground, and under it what is
 * left of the messages, the boosts and the super likes, each a way to more.
 * Messages are not offered while the panel hides their button from it
 * ([messagesOffered]).
 * Nothing is said until the entitlements are read: a paying account is never
 * offered a plan on the way.
 */
@Composable
internal fun Store(entitlements: Entitlements?, planNames: Map<String, String>, boostMinutes: Int?, actions: HomeActions, modifier: Modifier = Modifier) {
    val tints = AppTheme.template.tints
    val language = screenLanguage()
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(StoreLayout.gap)) {
        PlanCard(entitlements, planNames, actions.onPlan)
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(StoreLayout.gap)) {
            if (messagesOffered(entitlements)) {
                Counter(tints.sky, AppIcons.Message, brandString(R.string.me_store_messages), entitlements != null, entitlements?.messagesLeft(), actions.onMessages)
            }
            Counter(
                tints.mint,
                AppIcons.Bolt,
                brandString(R.string.ui_boost),
                entitlements != null,
                entitlements?.boostsLeft(),
                actions.onBoost,
                running = boostMinutes?.let { brandString(R.string.me_boost_minutes, Numerals.format(it, language)) },
            )
            Counter(tints.sand, AppIcons.Star, brandString(R.string.deck_action_superlike), entitlements != null, entitlements?.superlikesLeft(), actions.onSuperlikes)
        }
    }
}

/**
 * The plan: to someone without one what it would bring, with the way to the
 * plans; to someone who has one its name with a gold crown and until when;
 * to someone whose plan ended in the last days that it did, and why it may have.
 */
@Composable
private fun PlanCard(entitlements: Entitlements?, planNames: Map<String, String>, onClick: () -> Unit) {
    val t = AppTheme.template
    val c = t.colors
    val paid = entitlements?.let { PlanKey.isPaid(it.plan) } == true
    val ended = entitlements?.ended
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Box(
        Modifier
            .fillMaxWidth()
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .clip(RoundedCornerShape(StoreLayout.radius))
            .aurora()
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .heightIn(min = StoreLayout.plan)
            .semantics(mergeDescendants = true) {},
    ) {
        if (paid) {
            GoldCrown(Modifier.align(Alignment.CenterEnd))
            Column(Modifier.align(Alignment.CenterStart).padding(start = Space.lgx, end = StoreLayout.crown + StoreLayout.crownEnd, top = Space.lgx, bottom = Space.lgx)) {
                Text(brandString(R.string.me_plan), style = t.type.captionStrong, color = c.onPhoto2)
                planValue(entitlements, planNames)?.let { Text(it, style = t.type.h1, color = c.onPhoto) }
                planDateLine(entitlements)?.let { Text(it, style = t.type.bodySm, color = c.onPhoto) }
            }
        } else {
            // The crown it would bring, large and partly out of the card.
            Icon(
                AppIcons.Crown,
                contentDescription = null,
                tint = Color.White,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .offset(22.dp, 24.dp)
                    .size(StoreLayout.crownBehind)
                    .graphicsLayer {
                        rotationZ = -14f
                        alpha = 0.2f
                    },
            )
            Column(Modifier.align(Alignment.CenterStart).padding(Space.lgx), horizontalAlignment = Alignment.Start) {
                Text(
                    when {
                        entitlements == null -> brandString(R.string.me_plan)
                        ended != null -> brandString(R.string.home_plan_ended, planName(ended.plan, planNames))
                        else -> brandString(R.string.home_plan_offer)
                    },
                    // Broken in two even lines, not one long and a word.
                    style = t.type.h2.copy(lineBreak = LineBreak.Heading),
                    color = c.onPhoto,
                    modifier = Modifier.padding(end = 56.dp),
                )
                if (ended != null) {
                    val line = if (ended.renewing) brandString(R.string.home_plan_ended_unpaid, brandString(R.string.store_name)) else brandString(R.string.home_plan_ended_line)
                    Text(line, style = t.type.bodySm, color = c.onPhoto, modifier = Modifier.padding(top = Space.xs, end = 56.dp))
                }
                if (entitlements != null) {
                    Spacer(Modifier.height(Space.lg))
                    CapsuleFace(AppIcons.Crown, brandString(R.string.me_store_see))
                }
            }
        }
    }
}

/** The crown of someone who has a plan: solid gold in its own soft light. */
@Composable
private fun GoldCrown(modifier: Modifier) {
    Box(
        modifier
            .padding(end = StoreLayout.crownEnd - Space.md)
            .size(StoreLayout.crown)
            .drawBehind {
                drawCircle(Brush.radialGradient(listOf(Color(0x66FFD98A), Color(0x22FFD98A), Color.Transparent), radius = size.width * 1.1f), size.width * 1.1f)
            }
            .graphicsLayer {
                rotationZ = -8f
                compositingStrategy = CompositingStrategy.Offscreen
            }
            .drawWithCache {
                onDrawWithContent {
                    drawContent()
                    drawRect(SuperGold, blendMode = BlendMode.SrcIn)
                }
            },
    ) { Icon(CrownSolid, contentDescription = null, tint = Color.White, modifier = Modifier.fillMaxSize()) }
}

/** [AppIcons.Crown] filled, on its band. */
private val CrownSolid: ImageVector by lazy {
    ImageVector.Builder("crownSolid", 24.dp, 24.dp, 24f, 24f)
        .addPath(
            addPathNodes("M3.8,8.4l4.4,3.8l3.8,-6l3.8,6l4.4,-3.8l-1.6,8.4h-13.2z"),
            fill = SolidColor(Color.Black),
            stroke = SolidColor(Color.Black),
            strokeLineWidth = 1.8f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
        )
        .addPath(addPathNodes("M6,20.4h12"), stroke = SolidColor(Color.Black), strokeLineWidth = 1.8f, strokeLineCap = StrokeCap.Round)
        .build()
}

/**
 * How many are left, large, in the tile's own colour. None left is a «+»:
 * the way to more, and to TalkBack still the number. Without a limit it is
 * the endless sign. [running] is said instead while a boost runs.
 */
@Composable
private fun RowScope.Counter(tint: Tint, icon: ImageVector, label: String, read: Boolean, left: Int?, onClick: () -> Unit, running: String? = null) {
    val t = AppTheme.template
    val language = screenLanguage()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    val unlimited = brandString(R.string.me_unlimited)
    Column(
        Modifier
            .weight(1f)
            .fillMaxHeight()
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .clip(RoundedCornerShape(StoreLayout.tileRadius))
            .background(tint.fill)
            .clickable(interactionSource = interaction, indication = null, onClickLabel = brandString(R.string.home_get_more), role = Role.Button, onClick = onClick)
            .padding(horizontal = Space.sm, vertical = 14.dp)
            .semantics(mergeDescendants = true) {},
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(22.dp))
        Spacer(Modifier.height(Space.sm))
        Box(contentAlignment = Alignment.Center) {
            val style = t.type.number
            // One height for whatever stands here, so nothing moves once the number is known.
            Text(Numerals.format(0, language), style = style, modifier = Modifier.alpha(0f).clearAndSetSemantics {})
            when {
                running != null -> Text(running, style = t.type.h3, color = tint.ink, textAlign = TextAlign.Center)
                !read -> Unit
                left == null -> Icon(EndlessSign, contentDescription = unlimited, tint = tint.ink, modifier = Modifier.size(34.dp))
                left == 0 -> Icon(AppIcons.Plus, contentDescription = Numerals.format(0, language), tint = tint.ink, modifier = Modifier.size(26.dp))
                else -> RollingNumber(left, Numerals.format(left, language), style, tint.ink)
            }
        }
        Text(label, style = t.type.bodySm, color = t.colors.text2, textAlign = TextAlign.Center)
    }
}

/** ∞, in the icons' own lines: the fonts draw it small, or not at all. */
private val EndlessSign: ImageVector by lazy {
    ImageVector.Builder("endless", 24.dp, 24.dp, 24f, 24f)
        .addPath(
            addPathNodes("M12,12c-1.9,-2.6 -3.3,-3.9 -5.2,-3.9a3.9,3.9 0 0,0 0,7.8c1.9,0 3.3,-1.3 5.2,-3.9c1.9,-2.6 3.3,-3.9 5.2,-3.9a3.9,3.9 0 0,1 0,7.8c-1.9,0 -3.3,-1.3 -5.2,-3.9z"),
            stroke = SolidColor(Color.Black),
            strokeLineWidth = 1.9f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
        )
        .build()
}

/** The plan's name, «رایگان» on the free plan, nothing while the entitlements are not read yet. */
@Composable
internal fun planValue(entitlements: Entitlements?, planNames: Map<String, String>): String? {
    entitlements ?: return null
    val plan = entitlements.plan.takeIf(PlanKey::isPaid)
    return plan?.let { planName(it, planNames) } ?: brandString(R.string.me_free)
}

/**
 * Under a paid plan with an end: «تمدید خودکار در ۲۲ دی» while it renews,
 * «پایان در ۲۲ دی» once it will not (a cancelled subscription, a grant);
 * nothing for the free plan or a plan without an end.
 */
@Composable
internal fun planDateLine(entitlements: Entitlements?): String? {
    val e = entitlements ?: return null
    val ends = e.planExpiresAt?.takeIf { PlanKey.isPaid(e.plan) } ?: return null
    val clock = rememberChatClock()
    val today = rememberToday(rememberMinuteNow())
    val day = clock.day(clock.date(ends), today)
    return brandString(if (e.autoRenew == true) R.string.me_plan_renews else R.string.me_plan_ends, day)
}

private object StoreLayout {
    val gap = 12.dp
    val radius = 24.dp
    val plan = 116.dp
    val crown = 60.dp
    val crownEnd = 36.dp
    val crownBehind = 132.dp
    val tileRadius = 20.dp
}
