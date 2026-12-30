package app.core.feature.referral

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.feature.paywall.AuroraTitle
import app.core.feature.paywall.Metal
import app.core.feature.settings.PageIcons
import app.core.i18n.LocalAppName
import app.core.i18n.Numerals
import app.core.i18n.brandPlural
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.ReferralInfo
import app.core.model.ReferralQualify
import app.core.model.ReferralReward
import app.core.model.WalletItem
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** What is written on the ticket of [info]'s account: [name] is who invites, null while the phone does not know it. */
@Composable
internal fun ticketWords(info: ReferralInfo, name: String?): TicketWords {
    val theirs = info.rewards.invitee?.let { rewardText(it) }
    // Whoever invites gets nothing for a friend who comes while their month is full: then the ticket speaks of the friend's gift alone.
    val both = info.rewards.invitee == info.rewards.inviter && info.month?.full != true
    return TicketWords(
        app = LocalAppName.current,
        kind = brandString(R.string.invite_ticket_label),
        from = name?.let { brandString(R.string.invite_ticket_from, it) } ?: brandString(R.string.invite_ticket_friend),
        gift = theirs?.let { brandString(if (both) R.string.invite_reward_both else R.string.invite_ticket_gift, it) },
        giftWhen = theirs?.let { brandString(if (info.qualify == ReferralQualify.Verified) R.string.invite_ticket_face else R.string.invite_ticket_photo) },
        codeName = brandString(R.string.invite_your_code),
        code = info.code,
        link = info.link,
    )
}

/** «یه بوست», "3 super likes"; null for a thing this version does not know. */
@Composable
internal fun rewardText(reward: ReferralReward): String? {
    val quantity = reward.quantity.takeIf { it > 0 } ?: return null
    val plural = when (reward.item) {
        WalletItem.Superlike -> R.plurals.packs_quantity_superlike
        WalletItem.Boost -> R.plurals.packs_quantity_boost
        WalletItem.Spotlight -> R.plurals.packs_quantity_spotlight
        WalletItem.Dm -> R.plurals.packs_quantity_dm
        WalletItem.Unknown -> return null
    }
    return brandPlural(plural, quantity, if (quantity == 1) brandString(R.string.invite_reward_single) else Numerals.format(quantity, screenLanguage()))
}

/**
 * The ticket on the page, the same a friend gets as a picture
 * ([TicketPicture]): [TicketArt]'s glass with real words on it, which grow
 * with the phone's text and are read aloud. It swings into its place, a
 * light runs over it once, and it leans towards a finger that touches it.
 * [tile] is the side of its code; a touch on the stub copies the letters
 * ([copied]: they were, just now).
 */
@Composable
internal fun Ticket(words: TicketWords, qr: TicketQr?, tile: Dp, copied: Boolean, onCopy: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    // As tall as its letters need: the notches sit where it begins.
    val stub = TicketLayout.stub * LocalDensity.current.fontScale.coerceAtLeast(1f)
    val motion = rememberTicketMotion()
    Column(
        modifier
            .widthIn(max = TicketLayout.widest)
            .fillMaxWidth()
            .ticketMotion(motion)
            .ticketGlass(stub, tile, motion)
            .clip(remember(stub) { TicketShape(stub) })
            .crossingLight { motion.light.value },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(
            Modifier.fillMaxWidth().padding(start = TicketLayout.pad, end = TicketLayout.pad, top = TicketLayout.headTop),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.sm),
        ) {
            Icon(AppIcons.Heart, contentDescription = null, tint = Color.White, modifier = Modifier.size(TicketLayout.heart))
            Text(words.app, style = t.type.label, color = Color.White, modifier = Modifier.weight(1f))
            Text(words.kind, style = t.type.captionStrong, color = SOFT_WHITE)
        }
        Column(
            Modifier.fillMaxWidth().padding(start = TicketLayout.pad, end = TicketLayout.pad, top = TicketLayout.fromTop),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            AuroraTitle(words.from, t.type.h1, TextAlign.Center, Modifier.semantics { heading() })
            words.gift?.let { gift ->
                Row(Modifier.padding(top = Space.xxs), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(TicketLayout.giftGap)) {
                    Icon(PageIcons.Gift, contentDescription = null, tint = GOLD, modifier = Modifier.size(TicketLayout.gift))
                    Text(gift, style = t.type.bodyStrong.evenLines(), color = Color.White, modifier = Modifier.weight(1f, fill = false))
                }
            }
        }
        CodeTile(qr, tile, motion, Modifier.padding(top = TicketLayout.tileTop, bottom = TicketLayout.tileBottom))
        Stub(words, copied, onCopy, stub)
    }
}

/** The QR code on its white tile; it comes from the middle outwards, the heart first. */
@Composable
private fun CodeTile(qr: TicketQr?, side: Dp, motion: TicketMotion, modifier: Modifier) {
    val label = brandString(R.string.invite_qr)
    LaunchedEffect(qr != null) { if (qr != null && motion.code.value < 1f) motion.code.animateTo(1f, tween(CODE_MS, delayMillis = CODE_AFTER_MS, easing = Motion.Standard)) }
    Canvas(
        modifier.size(side).semantics {
            contentDescription = label
            role = Role.Image
        },
    ) { codeTile(qr, Offset.Zero, size.width, motion.code.value) }
}

/** Under the holes: the code in letters, and the touch that copies them. */
@Composable
private fun Stub(words: TicketWords, copied: Boolean, onCopy: () -> Unit, height: Dp) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val action = brandString(R.string.invite_copy_code)
    // Letter by letter: as a word it would be read as nothing at all.
    val spelled = remember(words) { words.code.toList().joinToString(" ") }
    Row(
        Modifier
            .fillMaxWidth()
            .height(height)
            .clickable(role = Role.Button, onClickLabel = action) {
                haptics(Touch.Tap)
                onCopy()
            }
            .padding(horizontal = TicketLayout.pad),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Column(Modifier.weight(1f)) {
            Text(if (copied) brandString(R.string.invite_copied) else words.codeName, style = t.type.caption, color = SOFT_WHITE, modifier = Modifier.saidOnce(copied))
            Text(
                words.code,
                style = t.type.h1.copy(fontFamily = t.type.fontLat, fontSize = CODE_MOST, letterSpacing = 0.1.em, textDirection = TextDirection.Ltr),
                color = Color.White,
                maxLines = 1,
                softWrap = false,
                // Never a letter less: on a narrow phone, or with large text, the code is written smaller.
                autoSize = TextAutoSize.StepBased(minFontSize = 12.sp, maxFontSize = CODE_MOST, stepSize = 0.5.sp),
                modifier = Modifier.testTag(CODE_TAG).semantics { contentDescription = spelled },
            )
        }
        Box(Modifier.size(TicketLayout.copy).background(Color.White.copy(alpha = 0.18f), CircleShape), contentAlignment = Alignment.Center) {
            Crossfade(copied, animationSpec = tween(Motion.SHORT_MS), label = "copied") { done ->
                Icon(if (done) AppIcons.CheckBold else PageIcons.Copy, contentDescription = null, tint = Color.White, modifier = Modifier.size(TicketLayout.copyIcon))
            }
        }
    }
}

// ─── How it moves ───────────────────────────────────────────────────────────

/** [here]: how far it has swung into its place; [light]: how far its one light is over it; [code]: how much of the code has come; [lean]: towards a finger, -1 to 1 each way. */
@Stable
private class TicketMotion(arrived: Boolean) {
    val here = Animatable(if (arrived) 1f else 0f)
    val light = Animatable(if (arrived) 1f else 0f)
    val code = Animatable(if (arrived) 1f else 0f)
    val lean = Animatable(Offset.Zero, Offset.VectorConverter)
}

@Composable
private fun rememberTicketMotion(): TicketMotion {
    val still = LocalReducedMotion.current
    // Once for the page, not again for each turn of the phone.
    var arrived by rememberSaveable { mutableStateOf(false) }
    val motion = remember(still) { TicketMotion(still || arrived) }
    LaunchedEffect(motion) {
        if (motion.here.value < 1f) motion.here.animateTo(1f, spring(dampingRatio = 0.55f, stiffness = 160f))
        if (motion.light.value < 1f) motion.light.animateTo(1f, tween(LIGHT_MS, easing = Motion.Standard))
        arrived = true
    }
    return motion
}

/** Where it is on its way in, and how it leans under a finger, which goes on to scroll the page as if nothing had felt it. */
@Composable
private fun Modifier.ticketMotion(motion: TicketMotion): Modifier {
    val moved = graphicsLayer {
        val away = 1f - motion.here.value
        // Drawn apart it would lose the shadow that falls outside of it.
        compositingStrategy = CompositingStrategy.ModulateAlpha
        alpha = (motion.here.value * 2.5f).coerceIn(0f, 1f)
        translationY = away * TicketLayout.rise.toPx()
        rotationZ = away * SWING
        cameraDistance = CAMERA * density
        rotationY = motion.lean.value.x * LEAN
        rotationX = -motion.lean.value.y * LEAN
    }
    if (LocalReducedMotion.current) return moved
    return moved.pointerInput(motion) {
        coroutineScope {
            awaitEachGesture {
                var finger = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                while (finger.pressed) {
                    val towards = Offset(share(finger.position.x, size.width), share(finger.position.y, size.height))
                    launch { motion.lean.animateTo(towards, spring(dampingRatio = 0.75f, stiffness = 260f)) }
                    finger = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == finger.id } ?: break
                }
                launch { motion.lean.animateTo(Offset.Zero, spring(dampingRatio = 0.42f, stiffness = 110f)) }
            }
        }
    }
}

/** -1 at one end of [length], 1 at the other. */
private fun share(at: Float, length: Int): Float = (at / length * 2f - 1f).coerceIn(-1f, 1f)

/** [TicketArt] behind what follows, its light moving against the ticket's lean as on real glass. */
private fun Modifier.ticketGlass(stub: Dp, tile: Dp, motion: TicketMotion): Modifier = drawWithCache {
    val low = stub.toPx()
    val art = TicketArt(size, low, Offset(size.width / 2f, size.height - low - (TicketLayout.tileBottom + tile / 2).toPx()), this)
    onDrawBehind { art.draw(this, -motion.lean.value) }
}

/** One light over what this holds, on its way across as [at] goes from 0 to 1. */
private fun Modifier.crossingLight(at: () -> Float): Modifier = drawWithCache {
    val light = LeaningLight(size.height * 0.62f, size.height, strongest = 0.34f)
    onDrawWithContent {
        drawContent()
        val share = at()
        if (share > 0f && share < 1f) light.across(this, size.width, share)
    }
}

/** The ticket on the design's phone (dp). */
internal object TicketLayout {
    val widest = 400.dp
    val pad = 22.dp
    val headTop = 18.dp
    val heart = 20.dp
    val fromTop = 12.dp
    val gift = 20.dp
    val giftGap = 6.dp
    val tileTop = 14.dp
    val tileBottom = 18.dp

    /** The code's tile, and on a phone too short for that and the buttons under it. */
    val tile = 172.dp
    val tileShort = 136.dp
    val stub = 88.dp
    val copy = 48.dp
    val copyIcon = 22.dp
    val rise = 36.dp
}

/** The account's own code on its ticket, for tests. */
internal const val CODE_TAG = "invite.code"

/** Second words on the aurora. */
internal val SOFT_WHITE = Color.White.copy(alpha = 0.88f)

/** What is a gift is gold. */
internal val GOLD = Metal.Gold.mid

private val CODE_MOST = 28.sp

/** How it hangs before it swings in, in degrees, and how far it leans at most. */
private const val SWING = -7f
private const val LEAN = 7f
private const val CAMERA = 14f
private const val LIGHT_MS = 1_150
private const val CODE_MS = 720
private const val CODE_AFTER_MS = 160
