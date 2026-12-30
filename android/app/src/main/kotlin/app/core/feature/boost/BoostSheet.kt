package app.core.feature.boost

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.auth.screenLanguage
import app.core.feature.card.rememberTimeOfDay
import app.core.feature.paywall.AuroraLine
import app.core.feature.paywall.AuroraTitle
import app.core.feature.paywall.LeftPill
import app.core.feature.paywall.OfferLook
import app.core.feature.paywall.Rings
import app.core.feature.paywall.TurningMedal
import app.core.feature.paywall.look
import app.core.feature.paywall.rememberDrift
import app.core.feature.paywall.wordsShade
import app.core.i18n.Digits
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.model.BoostKind
import app.core.model.Entitlements
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PrimaryButton
import app.core.ui.components.RollingPrice
import app.core.ui.components.SecondaryButton
import app.core.ui.components.ToneTab
import app.core.ui.components.ToneTabs
import app.core.ui.components.aurora
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.delay

/** How long a boost or a spotlight lasts, as the server starts them. */
internal const val BOOST_MINUTES = 30

/** The boost's sheet on the design's phone (dp). */
private object BoostLayout {
    val bottom = 22.dp
    val headSide = 12.dp
    val headPadding = 18.dp

    /** The medal's place, and the clock's after it has gone up. */
    val stage = 150.dp
    val medal = 96.dp
    val ring = 134.dp
    val ringWidth = 6.dp
    val ringClear = 10.dp
    val ringIcon = 18.dp
    val digits = 36.dp
    val underStage = 10.dp
    val underTitle = 2.dp
    val leftTop = 12.dp
    val underHead = 14.dp
    val aboveButton = 16.dp

    /** How far the medal goes up, and how far the rings go out. */
    val flight = 210.dp
    val wave = 240.dp
}

/**
 * A boost from its question to its last minute, in one sheet: what it does
 * and for how long, the choice of the two where the wallet has spotlights
 * too, and one button. Started, the medal goes up in rings that run over
 * the whole head and the time left stands in its place as a ring that
 * empties; a boost that already runs shows that clock at once. When there
 * is nothing more to say it goes down with its own motion.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BoostSheet(state: BoostUiState, entitlements: Entitlements?, onStart: (BoostKind) -> Unit, onDismiss: () -> Unit) {
    // What it last had to say stays on it while it goes down.
    val last = remember { arrayOf(state) }
    if (state.sheet) last[0] = state
    val shown = last[0]
    AppBottomSheet(onDismissRequest = onDismiss, dismissible = shown.starting == null || !state.sheet) {
        val leave = LocalSheetClose.current
        LaunchedEffect(state.sheet) { if (!state.sheet) leave {} }
        BoostContent(shown, entitlements, onStart, onClose = { leave {} })
    }
}

@Composable
internal fun BoostContent(state: BoostUiState, entitlements: Entitlements?, onStart: (BoostKind) -> Unit, onClose: () -> Unit) {
    val running = state.news as? BoostNews.Started
    val kinds = if (state.ask == BoostAsk.Choice) listOf(BoostKind.Boost, BoostKind.Spotlight) else listOf(BoostKind.Boost)
    // Out of boosts but with a spotlight in the wallet, that is the one offered first.
    var chosen by rememberSaveable { mutableStateOf(if (kinds.size > 1 && entitlements?.boostsLeft() == 0) BoostKind.Spotlight else BoostKind.Boost) }
    val kind = running?.kind ?: state.starting ?: chosen.takeIf { it in kinds } ?: kinds.first()
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = BoostLayout.bottom)) {
        val left = (if (kind == BoostKind.Spotlight) entitlements?.wallet?.spotlight else entitlements?.boostsLeft())?.takeIf { it > 0 }
        Head(kind, running, state.launched, left, onOver = onClose)
        Column(Modifier.padding(horizontal = Space.gutter)) {
            if (running == null && kinds.size > 1) {
                val tints = AppTheme.template.tints
                Spacer(Modifier.height(BoostLayout.underHead))
                ToneTabs(
                    listOf(
                        ToneTab(brandString(R.string.boost_kind_boost), OfferLook.Boost.icon, OfferLook.Boost.tone(tints)),
                        ToneTab(brandString(R.string.boost_kind_spotlight), OfferLook.Spotlight.icon, OfferLook.Spotlight.tone(tints)),
                    ),
                    kinds.indexOf(kind),
                    { chosen = kinds[it] },
                    enabled = state.starting == null,
                )
            }
            Spacer(Modifier.height(BoostLayout.aboveButton))
            if (running == null) {
                PrimaryButton(brandString(R.string.boost_start), { onStart(kind) }, loading = state.starting != null, icon = kind.look.icon)
            } else {
                SecondaryButton(brandString(R.string.action_ok), onClose)
            }
        }
    }
}

/** The festive head: the medal or the clock, what it does or that it runs, and how many are [left] to start (none and no limit say nothing). */
@Composable
private fun Head(kind: BoostKind, running: BoostNews.Started?, launched: Boolean, left: Int?, onOver: () -> Unit) {
    val t = AppTheme.template
    val language = screenLanguage()
    val time = rememberTimeOfDay()
    val minutes = Numerals.format(BOOST_MINUTES, language)
    Column(
        Modifier.padding(horizontal = BoostLayout.headSide).fillMaxWidth().clip(RoundedCornerShape(t.radii.xl)).aurora().wordsShade().padding(BoostLayout.headPadding),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Stage(kind.look, running, launched, onOver)
        Spacer(Modifier.height(BoostLayout.underStage))
        val fade = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.MEDIUM_MS
        AnimatedContent(
            targetState = Words(running, kind, left),
            // Another count, or the same one ticking on, only changes the words in place.
            contentKey = { (it.running != null) to it.kind },
            transitionSpec = {
                (fadeIn(tween(fade, delayMillis = if (targetState.running != null) fade else 0)) + slideInVertically(tween(fade, easing = Motion.EmphasizedDecelerate)) { it / 8 }) togetherWith fadeOut(tween(Motion.SHORT_MS)) using SizeTransform(clip = false)
            },
            contentAlignment = Alignment.TopCenter,
            label = "words",
        ) { words ->
            val spotlight = words.kind == BoostKind.Spotlight
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                AuroraTitle(
                    brandString(if (words.running == null) R.string.boost_title else if (spotlight) R.string.boost_running_spotlight else R.string.boost_running),
                    t.type.h1,
                    TextAlign.Center,
                    Modifier.semantics {
                        heading()
                        if (words.running != null) liveRegion = LiveRegionMode.Polite
                    },
                )
                AuroraLine(
                    when {
                        words.running != null -> brandString(R.string.boost_until, Digits.localize(time(words.running.at), language))
                        else -> brandString(if (spotlight) R.string.boost_spotlight_line else R.string.boost_line, minutes)
                    },
                    t.type.link,
                    TextAlign.Center,
                    Modifier.padding(top = BoostLayout.underTitle),
                )
                if (words.left != null) LeftPill(words.left, Modifier.padding(top = BoostLayout.leftTop))
            }
        }
    }
}

/** What stands under the medal or the clock. */
private data class Words(val running: BoostNews.Started?, val kind: BoostKind, val left: Int?)

/** The medal with its rings; once it is started, the medal goes up and the clock takes its place. */
@Composable
private fun Stage(look: OfferLook, running: BoostNews.Started?, launched: Boolean, onOver: () -> Unit) {
    val reduced = LocalReducedMotion.current
    val haptics = rememberHaptics()
    val drift = rememberDrift()
    // 0: the medal waits; 1: the clock runs.
    val launch = remember { Animatable(if (running != null && !launched) 1f else 0f) }
    LaunchedEffect(running != null) {
        if (running == null || launch.value >= 1f) return@LaunchedEffect
        haptics(Touch.Success)
        if (reduced) launch.snapTo(1f) else launch.animateTo(1f, tween(LAUNCH_MS, easing = LinearEasing))
    }
    val gone by remember { derivedStateOf { launch.value >= FLOWN } }
    Box(Modifier.size(BoostLayout.stage), contentAlignment = Alignment.Center) {
        // Round the clock they start outside its own ring.
        Rings(drift, Modifier.matchParentSize(), from = if (running == null) BoostLayout.medal / 2 else BoostLayout.ring / 2 + BoostLayout.ringClear, to = BoostLayout.stage * 0.9f)
        Waves(launch.asState(), Modifier.matchParentSize())
        if (running != null) Clock(running.at, look, launch.asState(), onOver)
        if (!gone) {
            TurningMedal(
                look.metal,
                look.icon,
                BoostLayout.medal,
                Modifier.graphicsLayer {
                    val at = launch.value
                    // It ducks, then goes.
                    val duck = Motion.Standard.transform((at / DUCKED).coerceIn(0f, 1f))
                    val fly = Motion.EmphasizedAccelerate.transform(((at - DUCKED) / (FLOWN - DUCKED)).coerceIn(0f, 1f))
                    translationY = 8.dp.toPx() * duck - BoostLayout.flight.toPx() * fly
                    val scale = lerp(lerp(1f, 0.88f, duck), 0.62f, fly)
                    scaleX = scale
                    scaleY = scale * lerp(1f, 1.12f, fly)
                    alpha = 1f - ((fly - 0.7f) / 0.3f).coerceIn(0f, 1f)
                },
            )
        }
    }
}

/** The rings a start throws over the whole head, one after another. */
@Composable
private fun Waves(launch: State<Float>, modifier: Modifier) {
    Canvas(modifier.clearAndSetSemantics { }) {
        val at = launch.value
        if (at <= 0f || at >= 1f) return@Canvas
        repeat(WAVES) { i ->
            val out = ((at - DUCKED - i * WAVE_AFTER) / WAVE_SHARE).coerceIn(0f, 1f)
            if (out <= 0f || out >= 1f) return@repeat
            val radius = lerp(BoostLayout.medal.toPx() * 0.4f, BoostLayout.wave.toPx(), Motion.EmphasizedDecelerate.transform(out))
            drawCircle(Color.White.copy(alpha = 0.16f * (1f - out)), radius)
            drawCircle(Color.White.copy(alpha = 0.8f * (1f - out)), radius, style = Stroke(lerp(5.dp.toPx(), 1.dp.toPx(), out)))
        }
    }
}

/** The time left: a ring that empties the way a clock goes, and its minutes and seconds in it. */
@Composable
private fun Clock(end: Instant, look: OfferLook, launch: State<Float>, onOver: () -> Unit) {
    val t = AppTheme.template
    val language = screenLanguage()
    val left by rememberSecondsLeft(end)
    LaunchedEffect(left == 0) { if (left == 0) onOver() }
    val clock = Numerals.format(left / 60, language) + ":" + Numerals.format(left % 60, language).padStart(2, Numerals.format(0, language).first())
    val spoken = brandString(R.string.boost_left, clock)
    // It comes as the medal leaves.
    val comes = { Motion.EmphasizedDecelerate.transform(((launch.value - CLOCK_FROM) / (1f - CLOCK_FROM)).coerceIn(0f, 1f)) }
    Box(Modifier.size(BoostLayout.ring), contentAlignment = Alignment.Center) {
        Canvas(Modifier.matchParentSize().clearAndSetSemantics { }) {
            val shown = comes()
            val width = BoostLayout.ringWidth.toPx()
            val inset = width / 2
            val room = Size(size.width - width, size.height - width)
            drawArc(Color.White.copy(alpha = 0.22f * shown), 0f, 360f, false, Offset(inset, inset), room, style = Stroke(width))
            val share = left / (BOOST_MINUTES * 60f) * shown
            if (share > 0f) drawArc(Color.White, TOP + 360f * (1f - share), 360f * share, false, Offset(inset, inset), room, style = Stroke(width, cap = StrokeCap.Round))
        }
        Column(
            Modifier
                .graphicsLayer {
                    val shown = comes()
                    alpha = shown
                    translationY = 14.dp.toPx() * (1f - shown)
                }
                .clearAndSetSemantics { text = AnnotatedString(spoken) },
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Icon(look.icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(BoostLayout.ringIcon))
            // No larger than the ring has room for, whatever the text size.
            val size = with(LocalDensity.current) { minOf(DIGITS_SP, BoostLayout.digits.toSp().value).sp }
            RollingPrice(clock, t.type.number.copy(fontSize = size, lineHeight = size * DIGITS_LINE), Color.White)
        }
    }
}

/** Seconds until [end], ticking on the second; never more than a whole boost, as the phone's clock may be behind the server's. */
@Composable
private fun rememberSecondsLeft(end: Instant): State<Int> = produceState(secondsLeft(end, Instant.now()), end) {
    while (value > 0) {
        val ahead = Duration.between(Instant.now(), end).toMillis()
        delay((ahead - 1).mod(SECOND_MS) + 1)
        value = secondsLeft(end, Instant.now())
    }
}

/** Whole seconds from [now] to [end], the one under way counted. */
internal fun secondsLeft(end: Instant, now: Instant): Int =
    Duration.between(now, end).toMillis().let { (it + SECOND_MS - 1) / SECOND_MS }.coerceIn(0L, BOOST_MINUTES * 60L).toInt()

private const val SECOND_MS = 1_000L
private const val TOP = -90f
private const val DIGITS_SP = 30f
private const val DIGITS_LINE = 1.25f
private const val LAUNCH_MS = 1_500

/** Of the launch: the medal has ducked, the clock begins to show, the medal is out of sight. */
private const val DUCKED = 0.12f
private const val CLOCK_FROM = 0.34f
private const val FLOWN = 0.42f
private const val WAVES = 4
private const val WAVE_AFTER = 0.09f
private const val WAVE_SHARE = 0.56f
