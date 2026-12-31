package app.core.feature.deck

import androidx.annotation.DrawableRes
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.card.LocalDistanceUnit
import app.core.feature.card.widenDistanceLabel
import app.core.feature.profile.line
import app.core.feature.match.MatchPhoto
import app.core.feature.onboarding.LocalPreview
import app.core.feature.referral.InviteLine
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.model.DeckSuggestion
import app.core.sync.DeckBlock
import app.core.sync.DeckStatus
import app.core.ui.components.PagePhoto
import app.core.ui.components.PagePhotoLead
import app.core.ui.components.PagePhotoWords
import app.core.ui.components.PersonSilhouette
import app.core.ui.components.PrimaryButton
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlinx.coroutines.delay
import java.time.Duration
import java.time.Instant

/**
 * What stands in the deck's place when there is no card: the end of the
 * deck, offline, a failure, or why the deck is not shown. A photograph over
 * the whole page, and low on it one line, at most one more, and one button,
 * which is busy while the page waits for what was asked for ([asking]).
 */
@Composable
internal fun DeckPane(state: DeckUiState, asking: Boolean, number: (Int) -> String, actions: DeckActions, modifier: Modifier, onInvite: (() -> Unit)? = null) {
    val again = brandString(R.string.action_try_again)
    when (val status = state.deck.status) {
        DeckStatus.Exhausted -> OutOfCards(state, asking, number, actions, modifier, onInvite)
        DeckStatus.Offline -> Pane(brandString(R.string.error_offline), null, again, actions::retry, R.drawable.empty_calm, modifier, asking)
        is DeckStatus.Blocked -> when (status.reason) {
            DeckBlock.OnboardingIncomplete ->
                Pane(brandString(R.string.deck_onboarding_title), null, brandString(R.string.deck_onboarding_action), actions::openProfile, R.drawable.empty_deck, modifier, asking)
            DeckBlock.Snoozed ->
                Pane(brandString(R.string.deck_snoozed_title), brandString(R.string.deck_snoozed_body), brandString(R.string.deck_snoozed_action), actions::wakeUp, R.drawable.empty_calm, modifier, asking)
            DeckBlock.LocationRequired ->
                Pane(brandString(R.string.deck_location_title), brandString(R.string.deck_location_body), again, actions::retry, R.drawable.empty_social, modifier, asking)
        }
        else -> Pane(brandString(R.string.deck_failed), null, again, actions::retry, R.drawable.empty_calm, modifier, asking)
    }
}

/**
 * The end of the deck: «فعلاً همه رو دیدی» under the reader's own face in a
 * ring that breathes (the search goes on), and one fix, the first that
 * still widens something: the distance («تا ۱۰۰ کیلومتر بگرد», then the
 * whole country), the ages, a boost when the server suggests one, else
 * checking again. Under it in one row of quiet buttons, the other ways:
 * checking again and the boost the server suggests (its minutes left while
 * one runs) when the fix is something else, then Explore, whose lists do
 * not end with the deck; last, while invites are on ([onInvite]), one line
 * that leads to them. The filters themselves are the button in the corner.
 * While the page waits for what was asked for ([asking]) it shows on the
 * button that asked.
 */
@Composable
private fun OutOfCards(state: DeckUiState, asking: Boolean, number: (Int) -> String, actions: DeckActions, modifier: Modifier, onInvite: (() -> Unit)?) {
    val fix = outOfCardsFix(state)
    val prefs = state.preferences
    val running = boostMinutesLeft(state.entitlements?.boostEndsAt)?.let { boostRunning(state.entitlements?.boostKind, number(it)) }
    val (label, onClick) = when (fix) {
        OutOfCardsFix.Active -> brandString(R.string.deck_widen_active) to actions::widenActive
        OutOfCardsFix.Distance -> when {
            prefs == null -> brandString(R.string.deck_widen_distance_generic)
            Widening.widensToCountry(prefs) -> brandString(R.string.deck_widen_country)
            else -> widenDistanceLabel(Widening.nextDistance(prefs.maxDistanceKm), LocalDistanceUnit.current, number)
        } to actions::widenDistance
        OutOfCardsFix.Age -> (
            prefs?.let {
                val (min, max) = Widening.nextAges(it)
                brandString(R.string.deck_widen_age, number(min), number(max))
            } ?: brandString(R.string.deck_widen_age_generic)
            ) to actions::widenAge
        OutOfCardsFix.Boost -> (running ?: brandString(R.string.deck_boost)) to actions::boost
        OutOfCardsFix.CheckAgain -> brandString(R.string.deck_check_again) to actions::retry
    }
    var checking by remember { mutableStateOf(false) }
    LaunchedEffect(asking) { if (!asking) checking = false }
    val busy = state.saving || asking
    Pane(
        title = brandString(R.string.deck_exhausted_title),
        body = brandString(state.photoWait?.line() ?: R.string.deck_exhausted_body),
        action = label,
        onAction = onClick,
        photo = R.drawable.empty_deck,
        modifier = modifier,
        busy = busy && !checking,
        lead = { SearchingFace(state.myPhoto, asking = busy) },
    ) {
        FlowRow(
            Modifier.padding(top = PaneLayout.waysAbove),
            horizontalArrangement = Arrangement.spacedBy(PaneLayout.waysGap, Alignment.CenterHorizontally),
        ) {
            if (fix != OutOfCardsFix.CheckAgain) {
                Way(AppIcons.Rotate, brandString(R.string.deck_check_again), { checking = true; actions.retry() }, enabled = !busy, asking = checking)
            }
            if (state.photoWait == null && DeckSuggestion.Boost in state.deck.suggestions && fix != OutOfCardsFix.Boost) Way(AppIcons.Bolt, running ?: brandString(R.string.deck_boost_choice_boost), actions::boost)
            Way(AppIcons.Compass, brandString(R.string.deck_explore), actions::openExplore)
        }
        InviteLine(onInvite)
    }
}

/** One photograph, one title, at most one line under it and one button: right under the photograph, or low on the page under a [lead]; taller than the page it scrolls. */
@Composable
private fun Pane(
    title: String,
    body: String?,
    action: String,
    onAction: () -> Unit,
    @DrawableRes photo: Int,
    modifier: Modifier,
    busy: Boolean = false,
    lead: (@Composable () -> Unit)? = null,
    more: @Composable ColumnScope.() -> Unit = {},
) {
    val t = AppTheme.template
    PagePhoto(photo)
    BoxWithConstraints(modifier) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .then(if (lead == null) Modifier else Modifier.heightIn(min = maxHeight))
                .padding(horizontal = Space.gutter, vertical = PaneLayout.edge),
            verticalArrangement = Arrangement.Bottom,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (lead == null) {
                PagePhotoLead()
            } else {
                lead()
                PagePhotoWords()
            }
            Text(title, style = t.type.h2, color = t.colors.text, textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = PaneLayout.widest).semantics { heading() })
            if (body != null) {
                Text(body, style = t.type.bodySm, color = t.colors.text2, textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = PaneLayout.widest).padding(top = PaneLayout.bodyAbove))
            }
            Spacer(Modifier.height(PaneLayout.actionAbove))
            PrimaryButton(action, onAction, loading = busy, fullWidth = false, medium = true)
            more()
        }
    }
}

/** Another way out of the page, quieter than its button. While it is [asking] its icon turns. */
@Composable
private fun Way(icon: ImageVector, label: String, onClick: () -> Unit, enabled: Boolean = true, asking: Boolean = false) {
    val t = AppTheme.template
    val loading = brandString(R.string.ui_loading)
    val turn = if (asking && !LocalReducedMotion.current) {
        rememberInfiniteTransition(label = "asking").animateFloat(0f, -360f, infiniteRepeatable(tween(PaneLayout.TURN_MS, easing = LinearEasing)), label = "turn")
    } else {
        null
    }
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val press by pressScale(pressed && enabled)
    Box(
        Modifier
            .heightIn(min = 48.dp)
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            .then(if (asking) Modifier.semantics { stateDescription = loading } else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier
                .graphicsLayer {
                    scaleX = press
                    scaleY = press
                }
                .heightIn(min = PaneLayout.way)
                .background(t.tints.violet.fill, CircleShape)
                .padding(horizontal = PaneLayout.waySide)
                .alpha(if (enabled || asking) 1f else 0.5f),
            horizontalArrangement = Arrangement.spacedBy(PaneLayout.wayIconGap),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(icon, contentDescription = null, tint = t.tints.violet.ink, modifier = Modifier.size(PaneLayout.wayIcon).graphicsLayer { rotationZ = turn?.value ?: 0f })
            Text(label, style = t.type.labelSm, color = t.tints.violet.ink)
        }
    }
}

/**
 * The reader's own face with rings of light going out from it, slowly: the
 * search goes on while the page is open. They rest after a while (nothing
 * on the page changes any more), go faster while a wider search is being
 * asked for ([asking]), and stand still with reduced motion.
 */
@Composable
private fun SearchingFace(photo: MatchPhoto?, asking: Boolean) {
    val t = AppTheme.template
    val still = LocalReducedMotion.current
    var searching by remember(asking) { mutableStateOf(true) }
    LaunchedEffect(asking) {
        delay(PaneLayout.SEARCH_MS)
        searching = asking
    }
    val strength by animateFloatAsState(if (searching && !still) 1f else 0f, tween(PaneLayout.REST_MS), label = "search")
    val breath = if (strength > 0f) {
        rememberInfiniteTransition(label = "search").animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(if (asking) PaneLayout.FAST_MS else PaneLayout.BREATH_MS, easing = LinearEasing), RepeatMode.Restart),
            label = "breath",
        )
    } else {
        null
    }
    val ring = t.paints.likeFill
    val glow = t.colors.iconGrad1
    Box(Modifier.size(PaneLayout.rings).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val from = PaneLayout.face.toPx() / 2f + PaneLayout.ringGap.toPx()
            val to = size.minDimension / 2f
            drawCircle(Brush.radialGradient(0f to glow.copy(alpha = 0.42f), 0.5f to glow.copy(alpha = 0.22f), 1f to Color.Transparent, center = center, radius = to), to)
            val at = breath?.value
            if (at != null) {
                repeat(PaneLayout.RINGS) { i ->
                    val way = (at + i / PaneLayout.RINGS.toFloat()) % 1f
                    val fade = (1f - way) * minOf(1f, way * 6f)
                    drawCircle(ring, lerp(from, to, Motion.Standard.transform(way) * 0.5f + way * 0.5f), alpha = fade * 0.75f * strength, style = Stroke(PaneLayout.wave.toPx()))
                }
            }
            drawCircle(ring, from, style = Stroke(PaneLayout.ring.toPx()))
        }
        Box(Modifier.size(PaneLayout.face).clip(CircleShape).background(t.colors.photoPlaceholder), contentAlignment = Alignment.Center) { OwnFace(photo) }
    }
}

/** The account's own photo, the server's copy or the one this phone still holds; the silhouette without one. */
@Composable
private fun BoxScope.OwnFace(photo: MatchPhoto?) {
    val empty: @Composable BoxScope.() -> Unit = { PersonSilhouette(PaneLayout.face, Modifier.align(Alignment.Center)) }
    when (photo) {
        is MatchPhoto.PhoneCopy -> LocalPreview(photo.file, Modifier.fillMaxSize(), placeholder = empty)
        is MatchPhoto.Remote -> PhotoImage(photo.photo, contentDescription = null, modifier = Modifier.fillMaxSize(), use = PhotoUse.Face, placeholder = empty)
        null -> empty()
    }
}

/** A running boost's minutes left (rounded up, at most 30), ticking; null when none runs. */
@Composable
internal fun boostMinutesLeft(endsAt: Instant?): Int? {
    val now by produceState(Instant.now(), endsAt) {
        while (endsAt != null && endsAt.isAfter(value)) {
            delay(BOOST_TICK_MS)
            value = Instant.now()
        }
    }
    return endsAt?.takeIf { it.isAfter(now) }?.let { Duration.between(now, it).toMinutes().plus(1).coerceAtMost(30).toInt() }
}

private const val BOOST_TICK_MS = 15_000L

/** The one fix the end of the deck offers. */
enum class OutOfCardsFix { Active, Distance, Age, Boost, CheckAgain }

/**
 * Lifting the "active recently" filter while one is set (the person chose
 * it, so it is the first thing to undo), else the first of the server's
 * suggestions (or distance, then ages) that still widens something; else
 * checking again.
 */
fun outOfCardsFix(state: DeckUiState): OutOfCardsFix {
    val prefs = state.preferences
    if ((prefs?.activeWithinDays ?: 0) != 0) return OutOfCardsFix.Active
    val suggestions = state.deck.suggestions.ifEmpty { listOf(DeckSuggestion.WidenDistance, DeckSuggestion.WidenAge) }
    for (suggestion in suggestions) {
        when (suggestion) {
            DeckSuggestion.WidenActive -> Unit
            DeckSuggestion.WidenDistance -> if (prefs?.wholeCountry != true) return OutOfCardsFix.Distance
            DeckSuggestion.WidenAge -> if (prefs == null || !Widening.ageIsWidest(prefs)) return OutOfCardsFix.Age
            // Nobody would meet somebody whose photos are not approved yet.
            DeckSuggestion.Boost -> if (state.photoWait == null) return OutOfCardsFix.Boost
            DeckSuggestion.Unknown -> Unit
        }
    }
    return OutOfCardsFix.CheckAgain
}

private object PaneLayout {
    val widest = 360.dp
    val edge = 24.dp
    val bodyAbove = 6.dp
    val actionAbove = 20.dp

    /** The other ways: a capsule of 40 dp in the 48 dp a finger needs. */
    val way = 40.dp
    val waySide = 12.dp
    val wayIcon = 18.dp
    val wayIconGap = 5.dp
    val waysAbove = 10.dp
    val waysGap = 6.dp

    /** One turn of the icon of a way that is being asked. */
    const val TURN_MS = 900

    /** The face, its ring and how far the light goes. */
    val face = 60.dp
    val ringGap = 4.dp
    val ring = 2.dp
    val wave = 1.5.dp
    val rings = 148.dp
    const val RINGS = 3
    const val BREATH_MS = 5_400
    const val FAST_MS = 1_900
    const val SEARCH_MS = 12_000L
    const val REST_MS = 900
}
