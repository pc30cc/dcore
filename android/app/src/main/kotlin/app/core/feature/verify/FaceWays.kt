package app.core.feature.verify

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.home.StepSign
import app.core.feature.home.StepStrip
import app.core.i18n.brandString
import app.core.model.OwnProfile
import app.core.model.Verification
import app.core.model.VerificationStatus
import app.core.ui.components.AppIconButton
import app.core.ui.components.LocalVerifiedBadges
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.launch
import java.time.Instant

/** Opens the face check's page, from wherever somebody meets a badge. */
val LocalFaceCheckWay = staticCompositionLocalOf<() -> Unit> { {} }

/** What Home says about the face check. */
enum class FaceOffer {
    /** It is there to be done. */
    Try,

    /** The yes came, and they have not seen it. */
    Yes,

    /** Not known yet: this phone's own marks are being read. Its place is kept, so what it says does not push the page down. */
    Soon,
}

/**
 * What Home may say now, or null for nothing. It offers only what can be
 * done at once: with an approved main photo, no film on its way, starts
 * left, and not within [days] of a «later». A yes nobody has seen comes
 * before all of that. [kept] is null while it is being read.
 */
internal fun faceOffer(profile: OwnProfile, said: Verification?, kept: OwnFaceCheck.Kept?, now: Instant, days: Int): FaceOffer? {
    val at = now.toEpochMilli()
    return when {
        kept?.news == true -> FaceOffer.Yes
        profile.verified || said?.state == VerificationStatus.Verified -> null
        profile.faceCheckPhoto != MainPhoto.Approved -> null
        said?.state == VerificationStatus.Unknown || said?.nextStartAt?.isAfter(now) == true -> null
        kept == null -> FaceOffer.Soon
        kept.waits(at) || kept.putOff(at, days) -> null
        else -> FaceOffer.Try
    }
}

/**
 * [faceOffer] for Home, while the face check is on and the panel has it
 * stand there. Coming into view it reads what this phone knows, together
 * with the page and not only once the [profile] is there, and asks about a
 * film that waits.
 */
@Composable
internal fun rememberFaceOffer(profile: OwnProfile?): FaceOffer? {
    if (!LocalVerifiedBadges.current || !rememberControl(AppControls.FaceHome)) return null
    val graph = LocalAppGraph.current
    val own = graph.faceCheck
    val scope = rememberCoroutineScope()
    LifecycleStartEffect(own) {
        scope.launch { own.wonder() }
        onStopOrDispose { }
    }
    val said by own.said.collectAsStateWithLifecycle()
    val kept by own.kept.collectAsStateWithLifecycle()
    val days = rememberControl(AppControls.FaceHomeDays)
    return profile?.let { faceOffer(it, said, kept, graph.clock.now(), days) }
}

/** The face check as Home's next step: a tap opens its page, and the cross sends it away for a while. A yes that came has the badge itself, and no cross. */
@Composable
internal fun FaceStrip(offer: FaceOffer, onOpen: () -> Unit, onLater: () -> Unit, modifier: Modifier = Modifier) = when (offer) {
    FaceOffer.Yes -> StepStrip(brandString(R.string.verify_yes_title), brandString(R.string.verify_home_yes), onOpen, modifier, lead = { VerifiedBadge(WayLayout.badge) })
    FaceOffer.Try -> StepStrip(
        brandString(R.string.verify_title),
        brandString(R.string.verify_home_line),
        onOpen,
        modifier,
        lead = { StepSign(FaceIcons.Seal) },
        end = {
            // The cross stands where the other strips have their arrow; its target reaches to the strip's edge.
            AppIconButton(
                AppIcons.Close,
                brandString(R.string.verify_home_later),
                onLater,
                Modifier.offset(x = WayLayout.crossOut),
                iconSize = WayLayout.cross,
                tint = AppTheme.template.tints.violet.ink,
            )
        },
    )
    FaceOffer.Soon -> Unit
}

/** Where the badge will stand after one's own name on a photo: its empty outline in the badge's own place, so nothing moves when it comes. A tap leads to it. */
@Composable
internal fun MissingBadge(onClick: () -> Unit, modifier: Modifier = Modifier) =
    SignButton(WayLayout.nameBadge, brandString(R.string.verify_badge_get), onClick, modifier.padding(start = WayLayout.nameGap)) { HollowBadge(WayLayout.hollow) }

/**
 * A sign after a name as a button: it takes its own [size] in the line and
 * its 48 dp target reaches over what is around it. [label] is all TalkBack
 * hears of it.
 */
@Composable
internal fun SignButton(size: Dp, label: String, onClick: () -> Unit, modifier: Modifier = Modifier, sign: @Composable () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed, WayLayout.PRESSED)
    Box(
        modifier
            .layout { measurable, _ ->
                val own = size.roundToPx()
                val target = maxOf(own, Space.minTouch.roundToPx())
                val placeable = measurable.measure(Constraints.fixed(target, target))
                layout(own, own) { placeable.place((own - target) / 2, (own - target) / 2) }
            }
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .clearAndSetSemantics {
                contentDescription = label
                role = Role.Button
                onClick {
                    onClick()
                    true
                }
            }
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            },
        contentAlignment = Alignment.Center,
    ) { sign() }
}

private object WayLayout {
    const val PRESSED = 0.88f
    val badge: Dp = 44.dp

    /** The badge after a name on a photo and the gap before it, as `NameLine` has them; an outline is as large as its line is thick on top. */
    val nameBadge: Dp = 28.dp
    val nameGap: Dp = 10.dp
    val hollow: Dp = 26.dp
    val cross: Dp = 18.dp
    val crossOut: Dp = 14.dp
}
