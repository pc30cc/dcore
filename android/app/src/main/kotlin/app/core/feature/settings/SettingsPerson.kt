package app.core.feature.settings

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.feature.card.isolate
import app.core.feature.onboarding.StepError
import app.core.feature.profile.OwnPhotoImage
import app.core.feature.profile.mainPhoto
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.OwnProfile
import app.core.ui.components.AvatarFocus
import app.core.ui.components.PersonSilhouette
import app.core.ui.components.Pill
import app.core.ui.components.PillKind
import app.core.ui.components.SkeletonDisc
import app.core.ui.components.SkeletonLine
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.badgeShown
import app.core.ui.components.tabTopInsets
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space

/**
 * Who this is, first on the page: the photo in a ring as full as the
 * profile is, the name, what the account is signed in with ([signIn]) and
 * the [plan] ([paid] in the colours of what is paid for). A tap opens the
 * profile's editor. Until the account is read ([profile] null) its place is
 * kept, so the groups under it do not move; when it cannot be ([unread]) the
 * card says why, and a tap asks again ([onRetry]).
 */
@Composable
internal fun PersonCard(
    profile: OwnProfile?,
    signIn: String?,
    plan: String?,
    paid: Boolean,
    onOpen: () -> Unit,
    modifier: Modifier = Modifier,
    unread: StepError? = null,
    onRetry: () -> Unit = {},
) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    val wash = t.colors.primaryTint
    Row(
        modifier
            .fillMaxWidth()
            .templateCard(shape)
            .clip(shape)
            // A breath of the accent behind the person, gone before the words end.
            .drawBehind {
                val rtl = layoutDirection == LayoutDirection.Rtl
                val from = if (rtl) size.width else 0f
                drawRect(Brush.horizontalGradient(listOf(wash, wash.copy(alpha = 0f)), startX = from, endX = size.width - from))
            }
            .then(
                when {
                    profile != null -> Modifier.clickable(role = Role.Button, onClickLabel = brandString(R.string.me_edit), onClick = onOpen)
                    unread != null -> Modifier.clickable(role = Role.Button, onClick = onRetry)
                    else -> Modifier
                },
            )
            .heightIn(min = PersonLayout.card)
            .padding(horizontal = Space.lg, vertical = Space.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.lg),
    ) {
        if (profile == null && unread != null) {
            Box(Modifier.size(PersonLayout.ring), contentAlignment = Alignment.Center) {
                Box(Modifier.size(PersonLayout.photo).background(t.colors.photoPlaceholder, CircleShape), contentAlignment = Alignment.Center) { PersonSilhouette(PersonLayout.photo) }
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(PersonLayout.lineGap)) {
                Text(brandString(if (unread == StepError.Offline) R.string.state_offline_title else R.string.state_failed_title), style = t.type.bodyStrong, color = t.colors.text)
                Text(brandString(R.string.action_try_again), style = t.type.labelSm, color = t.colors.primary)
            }
            Icon(AppIcons.Rotate, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(PersonLayout.chevron))
        } else if (profile == null) {
            SkeletonDisc(PersonLayout.ring)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.sm)) {
                SkeletonLine(PersonLayout.nameWait)
                SkeletonLine(PersonLayout.signInWait)
            }
        } else {
            RingedPhoto(profile)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(PersonLayout.lineGap)) {
                NameLine(profile)
                if (signIn != null) Text(signIn, style = t.type.bodySm, color = t.colors.text2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (plan != null) PlanPill(plan, paid, Modifier.padding(top = PersonLayout.planTop))
            }
            Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(PersonLayout.chevron))
        }
    }
}

/**
 * The name and the age, and right after them, on whichever line they end,
 * the badge of a checked photo; for TalkBack its words are part of the line.
 */
@Composable
private fun NameLine(profile: OwnProfile) {
    val t = AppTheme.template
    val language = screenLanguage()
    val name = isolate(profile.name)
    val words = profile.age?.let { brandString(R.string.deck_name_age, name, Numerals.format(it, language)) } ?: name
    val verified = brandString(R.string.ui_verified)
    val badged = badgeShown(profile.verified)
    val badge = InlineTextContent(Placeholder(PersonLayout.badge, PersonLayout.badge, PlaceholderVerticalAlign.TextCenter)) {
        VerifiedBadge(with(LocalDensity.current) { PersonLayout.badge.toDp() }, Modifier.clearAndSetSemantics {})
    }
    Text(
        buildAnnotatedString {
            append(words)
            if (badged) {
                // Never alone on a line of its own.
                append('\u00A0')
                appendInlineContent(BADGE, verified)
            }
        },
        style = t.type.h2,
        color = t.colors.text,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        inlineContent = mapOf(BADGE to badge),
    )
}

/** The own photo in a ring that fills to how complete the profile is, with the share on it until it is whole. */
@Composable
private fun RingedPhoto(profile: OwnProfile) {
    val t = AppTheme.template
    val percent = profile.completeness.coerceIn(0, 100)
    val reduced = LocalReducedMotion.current
    val shown = remember { Animatable(if (reduced) percent / 100f else 0f) }
    LaunchedEffect(percent, reduced) {
        if (reduced) shown.snapTo(percent / 100f) else shown.animateTo(percent / 100f, tween(PersonLayout.FILL_MS, easing = Motion.EmphasizedDecelerate))
    }
    Box(Modifier.size(PersonLayout.ring), contentAlignment = Alignment.Center) {
        Box(
            Modifier.fillMaxSize().drawBehind {
                val line = PersonLayout.line.toPx()
                val box = Size(size.width - line, size.height - line)
                val corner = Offset(line / 2f, line / 2f)
                drawArc(t.colors.surface3, 0f, 360f, false, corner, box, style = Stroke(line))
                val turn = if (layoutDirection == LayoutDirection.Rtl) -360f else 360f
                drawArc(t.paints.primaryRing, -90f, turn * shown.value, false, corner, box, style = Stroke(line, cap = StrokeCap.Round))
            },
        )
        Box(Modifier.size(PersonLayout.photo).clip(CircleShape).background(t.colors.photoPlaceholder), contentAlignment = Alignment.Center) {
            val photo = profile.mainPhoto
            if (photo != null) OwnPhotoImage(photo, Modifier.fillMaxSize(), alignment = AvatarFocus) else PersonSilhouette(PersonLayout.photo)
        }
        if (percent < 100) {
            val text = Numerals.percent(percent, screenLanguage())
            val complete = brandString(R.string.home_complete, text)
            Text(
                text,
                style = t.type.captionStrong,
                color = t.colors.onPrimary,
                maxLines = 1,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .offset(y = PersonLayout.shareDown)
                    .background(t.colors.surface1, CircleShape)
                    .padding(PersonLayout.shareEdge)
                    .background(t.paints.primaryFill, CircleShape)
                    .padding(horizontal = PersonLayout.shareSide)
                    .semantics { contentDescription = complete },
            )
        }
    }
}

/** The plan's name: a crown on the colours of what is paid for, or a quiet pill for the free one. */
@Composable
private fun PlanPill(name: String, paid: Boolean, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    if (!paid) {
        Pill(name, modifier, kind = PillKind.Tint)
        return
    }
    Row(
        modifier.background(t.paints.moneyFill, CircleShape).heightIn(min = PersonLayout.pill).padding(horizontal = PersonLayout.pillSide),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PersonLayout.planGap),
    ) {
        Icon(AppIcons.Crown, contentDescription = null, tint = Color.White, modifier = Modifier.size(PersonLayout.pillIcon))
        Text(name, style = t.type.captionStrong, color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * The page's title once it has scrolled away: small, over the page's own
 * colour, so the rows do not run under the clock. It comes in with the
 * scroll itself. TalkBack has the large one.
 */
@Composable
internal fun ScrolledTitle(title: String, scroll: ScrollState) {
    val t = AppTheme.template
    val (from, to) = with(LocalDensity.current) { PersonLayout.titleFrom.toPx() to PersonLayout.titleTo.toPx() }
    val there by remember(scroll, to) { derivedStateOf { scroll.value >= to } }
    Box(
        Modifier
            .fillMaxWidth()
            .graphicsLayer { alpha = ((scroll.value - from) / (to - from)).coerceIn(0f, 1f) }
            // What it covers cannot be tapped through it.
            .then(if (there) Modifier.pointerInput(Unit) {} else Modifier)
            .background(t.colors.bg)
            .drawBehind { drawRect(t.colors.line, topLeft = Offset(0f, size.height - 1.dp.toPx()), size = Size(size.width, 1.dp.toPx())) }
            .tabTopInsets()
            .height(PersonLayout.title)
            .clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        Text(title, style = t.type.h3, color = t.colors.text, maxLines = 1)
    }
}

/** The badge's place in the name's line. */
private const val BADGE = "badge"

private object PersonLayout {
    val card = 104.dp
    val ring = 76.dp
    val photo = 64.dp
    val line = 3.dp
    const val FILL_MS = 700
    val shareDown = 6.dp
    val shareEdge = 2.dp
    val shareSide = 7.dp
    val lineGap = 2.dp
    val badge = 18.sp
    val planGap = 5.dp
    val planTop = 5.dp
    val pill = 24.dp
    val pillSide = 10.dp
    val pillIcon = 14.dp
    val chevron = 20.dp
    val nameWait = 128.dp
    val signInWait = 92.dp
    val title = 44.dp

    /** Between these two scrolls the large title leaves and the small one comes. */
    val titleFrom = 28.dp
    val titleTo = 56.dp
}
