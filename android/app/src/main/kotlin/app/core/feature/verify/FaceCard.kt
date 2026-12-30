package app.core.feature.verify

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.card.tinted
import app.core.feature.paywall.growth
import app.core.feature.profile.EditorLayout
import app.core.feature.profile.OwnPhotoImage
import app.core.feature.profile.orderedPhotos
import app.core.feature.profile.pressable
import app.core.i18n.brandString
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.Verification
import app.core.model.VerificationStatus
import app.core.ui.components.AvatarFocus
import app.core.ui.components.LocalVerifiedBadges
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import java.time.Instant

/**
 * How the face check stands for the profile editor; null while it is off.
 * The server is asked when the editor opens, and again when another photo
 * came first or the first one was decided on: either may have cost the
 * badge, and no event tells of it. Where the answer and the account
 * disagree about the badge, [onStale] has the account read again.
 */
@Composable
internal fun rememberFaceCard(profile: OwnProfile?, onStale: () -> Unit): FaceCheckUi? {
    if (profile == null || !LocalVerifiedBadges.current) return null
    val own = LocalAppGraph.current.faceCheck
    val said by own.said.collectAsStateWithLifecycle()
    val kept by own.kept.collectAsStateWithLifecycle()
    val now = LocalAppGraph.current.clock.nowMillis()
    val first = profile.orderedPhotos.firstOrNull()
    val worn by rememberUpdatedState(profile.verified)
    val stale by rememberUpdatedState(onStale)
    LaunchedEffect(own, first?.id, first?.status) {
        val answer = runCatchingUnlessCancelled { own.read() }.getOrNull()
        if (answer != null && (answer.state == VerificationStatus.Verified) != worn) stale()
    }
    // Until the server answered, what the account and this phone know.
    val known = when {
        profile.verified -> VerificationStatus.Verified
        kept?.waits(now) == true -> VerificationStatus.Pending
        else -> VerificationStatus.None
    }
    return FaceCheckUi(said = said ?: Verification(known), photo = first, mainPhoto = profile.faceCheckPhoto)
}

/**
 * How the face check stands ([FaceCheckUi.page] at [now], so that this card
 * and the page never disagree), under the photos it is compared with: one's
 * own main photo with the badge or its empty place on the edge, what there
 * is to know, and what a tap leads to.
 */
@Composable
internal fun FaceCard(ui: FaceCheckUi, now: Instant, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val page = ui.page(now)
    val words = cardWords(page, now)
    Row(
        modifier
            .fillMaxWidth()
            .then(if (words.leads) Modifier.pressable(onOpen) else Modifier.semantics(mergeDescendants = true) {})
            .tinted(words.tint, RoundedCornerShape(t.radii.xl))
            // The server's answer may need a line more than what this phone knew.
            .animateContentSize(growth())
            .padding(EditorLayout.pad),
        horizontalArrangement = Arrangement.spacedBy(EditorLayout.pad),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CardFace(ui.photo, words.tint) { CardSign(page, words.tint, it) }
        Column(Modifier.weight(1f)) {
            Text(words.title, style = t.type.h3.evenLines(), color = t.colors.text)
            Text(words.line, style = t.type.bodySm.evenLines(), color = words.tint.ink, modifier = Modifier.padding(top = EditorLayout.lineGap))
            if (words.next != null) Text(words.next, style = t.type.bodyStrong.evenLines(), color = if (words.leads) t.colors.primary else t.colors.text, modifier = Modifier.padding(top = Space.sm))
        }
        if (words.leads) Icon(AppIcons.ChevronEnd, contentDescription = null, tint = words.tint.ink, modifier = Modifier.size(EditorLayout.chevron))
    }
}

/** The card's words; [next] is what a tap does, or from when on it can be done. [leads]: a tap opens the page. */
private class CardWords(val tint: Tint, val title: String, val line: String, val next: String? = null, val leads: Boolean = true)

@Composable
private fun cardWords(page: FacePage, now: Instant): CardWords {
    val tints = AppTheme.template.tints
    @Composable
    fun offer(title: Int, line: String, go: Int, until: Instant? = null, tint: Tint = tints.sky) =
        CardWords(tint, brandString(title), line, if (until == null) brandString(go) else opensText(until, now), leads = until == null)
    return when (page) {
        is FacePage.Why -> offer(R.string.verify_title, brandString(if (page.superLike) R.string.verify_card_gift else R.string.verify_card_line), R.string.verify_start)
        FacePage.Half -> offer(R.string.verify_half_title, brandString(R.string.verify_half_line), R.string.verify_half_go)
        is FacePage.Unseen -> offer(R.string.verify_unseen_title, brandString(R.string.verify_unseen_line), R.string.verify_retake, page.until)
        is FacePage.Lapsed -> offer(R.string.verify_lapsed_title, brandString(R.string.verify_lapsed_line), R.string.verify_start, page.until)
        is FacePage.TooMany -> offer(R.string.verify_title, brandString(R.string.verify_card_line), R.string.verify_start, page.until)
        is FacePage.No -> offer(R.string.verify_no_title, page.text ?: brandString(R.string.verify_no_line), R.string.verify_retake, page.until, tints.rose)
        is FacePage.Waiting -> CardWords(tints.sand, brandString(R.string.verify_waits_title), brandString(R.string.verify_waits_line))
        is FacePage.Yes -> CardWords(tints.mint, brandString(R.string.verify_badge_title), brandString(R.string.verify_badge_line))
        is FacePage.NoPhoto -> CardWords(tints.sky, brandString(R.string.verify_title), brandString(if (page.waiting) R.string.verify_photo_waits_line else R.string.verify_no_photo_line), leads = false)
        is FacePage.Other -> CardWords(tints.sky, brandString(R.string.verify_title), page.text ?: brandString(R.string.verify_other_line), leads = false)
        FacePage.Reading, is FacePage.Unread -> CardWords(tints.sky, brandString(R.string.verify_title), brandString(R.string.verify_card_line))
    }
}

/** One's own main photo with a [sign] on its edge. The words say it too. */
@Composable
private fun CardFace(photo: OwnPhoto?, tint: Tint, sign: @Composable (Dp) -> Unit) {
    Box(Modifier.size(CardLayout.face).clearAndSetSemantics {}) {
        Box(Modifier.fillMaxSize().clip(CircleShape).background(tint.ink), contentAlignment = Alignment.Center) {
            if (photo != null) OwnPhotoImage(photo, Modifier.fillMaxSize(), alignment = AvatarFocus) else Icon(AppIcons.Person, contentDescription = null, tint = tint.fill, modifier = Modifier.size(CardLayout.person))
        }
        Box(Modifier.align(Alignment.BottomEnd).offset(CardLayout.over, CardLayout.over)) { sign(CardLayout.sign) }
    }
}

@Composable
private fun CardSign(page: FacePage, tint: Tint, size: Dp) = when (page) {
    is FacePage.Yes -> LargeBadge(size)
    // On a white edge, as the badge that may come of it.
    is FacePage.Waiting -> Box(Modifier.size(size).background(Color.White, CircleShape).padding(CardLayout.edge).background(tint.ink, CircleShape), contentAlignment = Alignment.Center) {
        Icon(AppIcons.Clock, contentDescription = null, tint = tint.fill, modifier = Modifier.size(CardLayout.clock))
    }
    else -> HollowBadge(size)
}

private object CardLayout {
    val face = 60.dp
    val person = 28.dp
    val sign = 26.dp
    val edge = 2.dp
    val clock = 16.dp

    /** How far the sign stands out of the photo's square, so that it sits on the circle's edge. */
    val over = 3.dp
}
