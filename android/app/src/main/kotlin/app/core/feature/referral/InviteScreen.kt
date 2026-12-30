package app.core.feature.referral

import android.content.ClipData
import android.content.Intent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.auth.TeamNote
import app.core.feature.auth.brandPlural
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.settings.PageIcons
import app.core.feature.support.ListPage
import app.core.feature.support.PageMiddle
import app.core.i18n.LocalAppName
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.ReferralInfo
import app.core.model.ReferralReward
import app.core.model.WalletItem
import app.core.net.ApiError
import app.core.ui.components.AppTextField
import app.core.ui.components.EmptyState
import app.core.ui.components.LogoMark
import app.core.ui.components.PrimaryButton
import app.core.ui.components.QuietAction
import app.core.ui.components.QuietActions
import app.core.ui.components.RowEnd
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.components.SkeletonDisc
import app.core.ui.components.SkeletonLine
import app.core.ui.components.aurora
import app.core.ui.components.evenLines
import app.core.ui.components.passingLight
import app.core.ui.components.skeleton
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Space
import app.core.ui.theme.outerShadow
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The Invite screen's state: the account's link and counts, and the code being typed. */
data class InviteState(
    val loading: Boolean = true,
    val failed: Boolean = false,
    /** It [failed] for want of a connection. */
    val offline: Boolean = false,
    val info: ReferralInfo? = null,
    val claiming: Boolean = false,
    /** The last claim's answer: null none yet, "" claimed, else the server's refusal code (or [OFFLINE]). */
    val claimResult: String? = null,
) {
    companion object {
        const val OFFLINE = "offline"
    }
}

class InviteModel(private val referrals: Referrals) : ViewModel() {
    private val _state = MutableStateFlow(InviteState())
    val state: StateFlow<InviteState> = _state.asStateFlow()

    fun load() {
        _state.update { it.copy(loading = it.info == null, failed = false, offline = false) }
        viewModelScope.launch {
            runCatchingUnlessCancelled { referrals.info() }
                .onSuccess { info -> _state.update { it.copy(loading = false, info = info) } }
                .onFailure { e -> _state.update { it.copy(loading = false, failed = it.info == null, offline = e is ApiError.Network) } }
        }
    }

    fun claim(code: String) {
        if (_state.value.claiming) return
        _state.update { it.copy(claiming = true, claimResult = null) }
        viewModelScope.launch {
            val outcome = referrals.claim(code)
            val result = when (outcome) {
                ClaimOutcome.Claimed -> ""
                is ClaimOutcome.Refused -> outcome.code
                ClaimOutcome.Offline -> InviteState.OFFLINE
            }
            _state.update { state ->
                // Claimed (or too late, or already invited): the field goes away.
                val closed = result == "" || result == Referrals.TOO_LATE || result == Referrals.CLAIMED
                state.copy(claiming = false, claimResult = result, info = if (closed) state.info?.copy(claimUntil = null) else state.info)
            }
        }
    }
}

/**
 * Invite friends: the invitation as a ticket (what both people get, and the
 * account's own code), the system's share sheet for it, how many friends
 * came and were rewarded, and, while this account may still claim one, a
 * field for the code of whoever invited it.
 */
@Composable
fun InviteRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val model: InviteModel = viewModel(factory = viewModelFactory { initializer { InviteModel(graph.referrals) } })
    val state by model.state.collectAsStateWithLifecycle()
    LaunchedEffect(model) { model.load() }
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val shareTitle = brandString(R.string.invite_share_title)
    val shareText = state.info?.let { brandString(R.string.invite_share_text, it.link, it.code) }
    InviteScreen(
        state = state,
        onBack = onBack,
        onRetry = model::load,
        onShare = {
            val text = shareText ?: return@InviteScreen
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
            runCatching { context.startActivity(Intent.createChooser(send, shareTitle)) }
        },
        onCopy = { text -> scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(shareTitle, text))) } },
        onClaim = model::claim,
    )
}

@Composable
fun InviteScreen(
    state: InviteState,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onShare: () -> Unit,
    onCopy: (String) -> Unit,
    onClaim: (String) -> Unit,
) {
    val info = state.info
    val scroll = rememberScrollState()
    ListPage(
        title = brandString(R.string.invite_title),
        loaded = info != null,
        failed = state.failed,
        offline = state.offline,
        onBack = onBack,
        onRetry = onRetry,
        waiting = { WaitingInvitation() },
        under = { scroll.value > 0 },
    ) {
        when {
            info == null -> Unit
            info.enabled -> Invitation(info, state, scroll, onShare, onCopy, onClaim)
            else -> PageMiddle { EmptyState(brandString(R.string.invite_closed), body = brandString(R.string.invite_closed_line), photo = R.drawable.empty_requests) }
        }
    }
}

@Composable
private fun Invitation(info: ReferralInfo, state: InviteState, scroll: ScrollState, onShare: () -> Unit, onCopy: (String) -> Unit, onClaim: (String) -> Unit) {
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    // What was copied last, said in its place for a moment.
    var copied by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(copied) {
        if (copied != null) {
            delay(COPIED_MS)
            copied = null
        }
    }
    val copy = { text: String ->
        onCopy(text)
        copied = text
    }
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(scroll)
            .padding(start = Space.gutter, end = Space.gutter, top = InviteLayout.top, bottom = bottom + Space.xl),
        verticalArrangement = Arrangement.spacedBy(InviteLayout.gap),
    ) {
        Ticket(info, copied = copied == info.code, onCopy = { copy(info.code) })
        PrimaryButton(brandString(R.string.invite_share), onShare)
        QuietActions(Modifier.fillMaxWidth()) {
            QuietAction(
                brandString(if (copied == info.link) R.string.invite_copied else R.string.invite_copy),
                { copy(info.link) },
                icon = if (copied == info.link) AppIcons.CheckBold else PageIcons.Copy,
            )
        }
        Friends(info)
        if (info.claimUntil != null) ClaimCard(info.claimUntil, state, onClaim)
        if (state.claimResult == "") TeamNote(brandString(R.string.invite_claimed), "", AppIcons.CheckBold, AppTheme.template.tints.mint)
    }
}

/**
 * The invitation: what both people get, large, on the app's festive ground;
 * under the line where the ticket tears, this account's code, which one
 * touch copies.
 */
@Composable
private fun Ticket(info: ReferralInfo, copied: Boolean, onCopy: () -> Unit) {
    val t = AppTheme.template
    // The stub is as tall as its letters need: the notches sit where it begins.
    val stub = InviteLayout.stub * LocalDensity.current.fontScale.coerceAtLeast(1f)
    val shape = remember(stub) { TicketShape(InviteLayout.corner, InviteLayout.notch, stub) }
    Column(
        Modifier
            .fillMaxWidth()
            // The whole card's: it shows through the notches, as under paper.
            .outerShadow(RoundedCornerShape(InviteLayout.corner), listOf(ShadowLayer(0.dp, 12.dp, 26.dp, (-10).dp, t.colors.primary.copy(alpha = 0.4f))))
            .clip(shape)
            .aurora()
            .passingLight(strength = 0.16f),
    ) {
        Column(Modifier.fillMaxWidth().padding(InviteLayout.pad)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
                LogoMark(InviteLayout.mark, mono = true)
                Text(LocalAppName.current, style = t.type.labelSm, color = Color.White)
            }
            Text(
                rewardLine(info),
                style = t.type.h1.evenLines(),
                color = Color.White,
                modifier = Modifier.padding(top = InviteLayout.rewardTop).semantics { heading() },
            )
            Text(brandString(R.string.invite_when), style = t.type.bodySm.evenLines(), color = SOFT_WHITE, modifier = Modifier.padding(top = Space.xs))
        }
        val action = brandString(R.string.invite_copy_code)
        Row(
            Modifier
                .fillMaxWidth()
                .height(stub)
                .drawBehind {
                    // Where it tears, from notch to notch.
                    val from = (InviteLayout.notch + InviteLayout.tearInset).toPx()
                    drawLine(
                        Color.White.copy(alpha = 0.4f),
                        Offset(from, 0f),
                        Offset(size.width - from, 0f),
                        strokeWidth = 1.5.dp.toPx(),
                        cap = StrokeCap.Round,
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(5.dp.toPx(), 6.dp.toPx())),
                    )
                }
                .clickable(role = Role.Button, onClickLabel = action, onClick = onCopy)
                .padding(horizontal = InviteLayout.pad),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            Column(Modifier.weight(1f)) {
                Text(brandString(if (copied) R.string.invite_copied else R.string.invite_your_code), style = t.type.caption, color = SOFT_WHITE)
                Text(
                    info.code,
                    style = t.type.h1.copy(fontFamily = t.type.fontLat, fontSize = 28.sp, letterSpacing = 0.1.em, textDirection = TextDirection.Ltr),
                    color = Color.White,
                    maxLines = 1,
                    // Never a letter less: on a narrow phone, or with large text, the code is written smaller.
                    autoSize = TextAutoSize.StepBased(minFontSize = 12.sp, maxFontSize = 28.sp, stepSize = 0.5.sp),
                    modifier = Modifier.testTag(CODE_TAG),
                )
            }
            Box(Modifier.size(InviteLayout.copy).background(Color.White.copy(alpha = 0.18f), CircleShape), contentAlignment = Alignment.Center) {
                Crossfade(copied, animationSpec = tween(Motion.SHORT_MS), label = "copied") { done ->
                    Icon(if (done) AppIcons.CheckBold else PageIcons.Copy, contentDescription = null, tint = Color.White, modifier = Modifier.size(InviteLayout.copyIcon))
                }
            }
        }
    }
}

/** The page before its first answer: the ticket, the way to send it, and the friends' places, as shapes. */
@Composable
private fun WaitingInvitation() {
    val t = AppTheme.template
    val shape = remember { TicketShape(InviteLayout.corner, InviteLayout.notch, InviteLayout.stub) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(InviteLayout.gap), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.fillMaxWidth().height(InviteLayout.waitTicket).skeleton(shape))
        Box(Modifier.fillMaxWidth().height(t.sizes.buttonH).skeleton(RoundedCornerShape(t.radii.button)))
        SkeletonLine(InviteLayout.waitLink, InviteLayout.waitLinkHeight, Modifier.padding(vertical = InviteLayout.waitLinkPad))
        SettingsGroup {
            SkeletonLine(InviteLayout.waitJoined, modifier = Modifier.padding(top = InviteLayout.friendsPad + InviteLayout.waitLinkPad))
            Row(Modifier.fillMaxWidth().padding(vertical = InviteLayout.friendsPad), horizontalArrangement = Arrangement.SpaceBetween) {
                repeat(PLACES) { SkeletonDisc(InviteLayout.friend) }
            }
        }
    }
}

/** A ticket: round corners and, [stub] above its bottom edge, a notch out of each side where it tears. */
private class TicketShape(private val corner: Dp, private val notch: Dp, private val stub: Dp) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline = with(density) {
        val tear = size.height - stub.toPx()
        val card = Path().apply { addRoundRect(RoundRect(Rect(Offset.Zero, size), CornerRadius(corner.toPx()))) }
        val notches = Path().apply {
            addOval(Rect(Offset(0f, tear), notch.toPx()))
            addOval(Rect(Offset(size.width, tear), notch.toPx()))
        }
        Outline.Generic(Path().apply { op(card, notches, PathOperation.Difference) })
    }
}

/**
 * The friends who came, a circle filling for each (a heart once its prize
 * is in), the next ones waiting empty; and how many prizes came of it. No
 * names: who they are stays theirs.
 */
@Composable
private fun Friends(info: ReferralInfo) {
    val t = AppTheme.template
    val language = screenLanguage()
    val places = ((info.invited + PLACES - 1) / PLACES * PLACES).coerceIn(PLACES, PLACES * ROWS_MOST)
    SettingsGroup {
        Row(Modifier.fillMaxWidth().padding(top = InviteLayout.friendsPad).semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically) {
            Text(brandString(R.string.invite_joined), style = t.type.h3.evenLines(), color = t.colors.text, modifier = Modifier.weight(1f))
            Text(Numerals.format(info.invited, language), style = t.type.number, color = t.colors.text)
        }
        for (row in (0 until places).chunked(PLACES)) {
            Row(Modifier.fillMaxWidth().padding(top = InviteLayout.friendsGap), horizontalArrangement = Arrangement.SpaceBetween) {
                for (place in row) Friend(came = place < info.invited, rewarded = place < info.rewarded, order = place)
            }
        }
        SettingsRow(
            brandString(R.string.invite_rewarded),
            value = Numerals.format(info.rewarded, language),
            end = RowEnd.None,
            icon = PageIcons.Gift,
            tint = t.tints.sand,
            modifier = Modifier.padding(top = Space.sm),
        )
    }
}

/** A friend's place: empty with a dashed edge, a person once they came, a heart once the prize is in. */
@Composable
private fun Friend(came: Boolean, rewarded: Boolean, order: Int) {
    val t = AppTheme.template
    val still = LocalReducedMotion.current
    val shown = remember { Animatable(if (still || !came) 1f else 0f) }
    LaunchedEffect(came) {
        if (shown.value < 1f) {
            delay(order * FRIEND_EVERY_MS)
            shown.animateTo(1f, Motion.badgePop())
        }
    }
    val edge = t.colors.lineStrong
    Box(
        Modifier
            .size(InviteLayout.friend)
            .drawBehind {
                val dash = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx()))
                if (!came || shown.value < 1f) drawCircle(edge, size.minDimension / 2f - 1.dp.toPx(), style = Stroke(1.5.dp.toPx(), pathEffect = dash))
            },
        contentAlignment = Alignment.Center,
    ) {
        if (came) {
            Box(
                Modifier
                    .matchParentSize()
                    .graphicsLayer {
                        scaleX = shown.value
                        scaleY = shown.value
                        alpha = shown.value.coerceAtMost(1f)
                    }
                    .then(if (rewarded) Modifier.background(t.paints.likeFill, CircleShape) else Modifier.background(t.tints.violet.fill, CircleShape)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    if (rewarded) AppIcons.Heart else AppIcons.Person,
                    contentDescription = null,
                    tint = if (rewarded) Color.White else t.tints.violet.ink,
                    modifier = Modifier.size(InviteLayout.friendIcon),
                )
            }
        } else {
            Icon(AppIcons.Plus, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(InviteLayout.placeIcon))
        }
    }
}

/** The code of whoever invited this account, while it may still be given. */
@Composable
private fun ClaimCard(until: Instant, state: InviteState, onClaim: (String) -> Unit) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    val today = rememberToday(rememberMinuteNow())
    var code by rememberSaveable { mutableStateOf("") }
    val error = when (state.claimResult) {
        null, "" -> null
        Referrals.SELF -> brandString(R.string.invite_code_self)
        InviteState.OFFLINE -> brandString(R.string.error_offline)
        else -> brandString(R.string.invite_code_unknown)
    }
    Column(
        Modifier.fillMaxWidth().templateCard(RoundedCornerShape(t.radii.card)).padding(Space.lg),
        verticalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        AppTextField(
            value = code,
            onValueChange = { code = it.take(CODE_FIELD_MAX) },
            label = brandString(R.string.invite_code_label),
            placeholder = brandString(R.string.invite_code_placeholder),
            helper = brandString(R.string.invite_code_until, clock.day(clock.date(until), today)),
            error = error,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false),
            modifier = Modifier.testTag(CLAIM_TAG),
        )
        SecondaryButton(
            brandString(R.string.invite_code_apply),
            { onClaim(code) },
            enabled = code.isNotBlank() && !state.claiming,
            medium = true,
        )
    }
}

/** «هر دوتون یه بوست می‌گیرید», or each side's when they differ. */
@Composable
private fun rewardLine(info: ReferralInfo): String {
    val inviter = info.rewards.inviter?.let { rewardText(it) }
    val invitee = info.rewards.invitee?.let { rewardText(it) }
    return when {
        inviter != null && inviter == invitee -> brandString(R.string.invite_reward_both, inviter)
        inviter != null && invitee != null -> brandString(R.string.invite_reward_each, inviter, invitee)
        inviter != null -> brandString(R.string.invite_reward_you, inviter)
        else -> brandString(R.string.invite_title)
    }
}

@Composable
private fun rewardText(reward: ReferralReward): String? {
    val language = screenLanguage()
    val quantity = reward.quantity.takeIf { it > 0 } ?: return null
    val count = if (quantity == 1) brandString(R.string.invite_reward_single) else Numerals.format(quantity, language)
    val plural = when (reward.item) {
        WalletItem.Superlike -> R.plurals.packs_quantity_superlike
        WalletItem.Boost -> R.plurals.packs_quantity_boost
        WalletItem.Spotlight -> R.plurals.packs_quantity_spotlight
        WalletItem.Dm -> R.plurals.packs_quantity_dm
        WalletItem.Unknown -> return null
    }
    return brandPlural(plural, quantity, count)
}

/** The account's own code on its ticket, and the field for another's, for tests. */
const val CODE_TAG = "invite.code"
const val CLAIM_TAG = "invite.claim"
private const val CODE_FIELD_MAX = 16

/** How long «کپی شد» stays. */
private const val COPIED_MS = 2_000L

/** Places for friends on a row, and the most rows drawn: the number says the rest. */
private const val PLACES = 5
private const val ROWS_MOST = 2
private const val FRIEND_EVERY_MS = 90L

/** Second words on the ticket's ground. */
private val SOFT_WHITE = Color.White.copy(alpha = 0.86f)

/** The page on the design's phone (dp). */
private object InviteLayout {
    val top = 8.dp
    val gap = 16.dp
    val corner = 28.dp
    val notch = 9.dp
    val tearInset = 8.dp
    val stub = 92.dp
    val pad = 22.dp
    val mark = 28.dp
    val rewardTop = 22.dp
    val copy = 48.dp
    val copyIcon = 22.dp
    val friendsPad = 14.dp
    val friendsGap = 12.dp
    val friend = 48.dp
    val friendIcon = 22.dp
    val placeIcon = 18.dp

    /** The shapes of a page that is not here yet. */
    val waitTicket = 252.dp
    val waitLink = 108.dp
    val waitLinkHeight = 40.dp
    val waitLinkPad = 4.dp
    val waitJoined = 124.dp
}
