package app.core.feature.paywall

import androidx.annotation.StringRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.billing.PlanGroup
import app.core.billing.PurchaseStep
import app.core.feature.auth.AuthInsets
import app.core.feature.auth.authSideInsets
import app.core.feature.auth.screenLanguage
import app.core.feature.card.messagesOffered
import app.core.i18n.brandString
import app.core.model.PlanKey
import app.core.ui.components.Celebration
import app.core.ui.components.CelebrationKind
import app.core.ui.components.aurora
import app.core.ui.components.auroraColors
import app.core.ui.components.buttonShape
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.outerShadow
import app.core.ui.theme.rememberHaptics
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A tab the thanks page's button opens, once it has closed the paywall. */
enum class PaywallGoal { Likes, Discover }

/** The one button of the thanks page: its words, and the tab it opens; without one, closing leads back to where the plan is used. */
internal class DoneUse(@param:StringRes val label: Int, val goal: PaywallGoal? = null)

/**
 * What the person does first with [plan]: what they came for ([entry]), when
 * the plan they chose gives it; else the people who like them, where it
 * shows those, else the people they have not seen yet.
 */
internal fun doneUse(entry: PaywallEntry, plan: PlanGroup?): DoneUse {
    val asked = entry.takeIf { plan == null || it.need?.givenBy(plan) != false } ?: PaywallEntry.GENERAL
    return when (asked) {
        PaywallEntry.SEE_LIKES -> DoneUse(R.string.paywall_benefit_see_likes, PaywallGoal.Likes)
        PaywallEntry.GENERAL -> if (plan?.features?.seeLikes == true) DoneUse(R.string.paywall_benefit_see_likes, PaywallGoal.Likes) else DoneUse(R.string.paywall_use_discover, PaywallGoal.Discover)
        PaywallEntry.OUT_OF_LIKES, PaywallEntry.OUT_OF_SUPERLIKES, PaywallEntry.REWIND, PaywallEntry.ADVANCED_FILTERS -> DoneUse(R.string.paywall_use_discover, PaywallGoal.Discover)
        PaywallEntry.READ_RECEIPTS, PaywallEntry.CHAT_PHOTOS, PaywallEntry.CHAT_VOICE, PaywallEntry.CHAT_GIFS -> DoneUse(R.string.paywall_use_chat)
        PaywallEntry.INCOGNITO, PaywallEntry.TRAVEL -> DoneUse(R.string.paywall_use_switch)
        PaywallEntry.PROFILE_VIEWS -> DoneUse(R.string.paywall_benefit_profile_views)
        PaywallEntry.SECOND_LOOK -> DoneUse(R.string.paywall_use_second_look)
        PaywallEntry.BOOSTS, PaywallEntry.MESSAGES -> DoneUse(R.string.paywall_use_start)
    }
}

/** The thanks page on the design's phone (dp). */
private object DoneLayout {
    val medal = 148.dp

    /** How far the light behind the medal reaches. */
    val rays = 196.dp

    /** What is said stands a little over the middle of the room it has. */
    const val above = 0.46f
    val leastTop = 24.dp
    val underMedal = 30.dp
    val underTitle = 24.dp
    val panelSide = 18.dp
    val panelEdge = 8.dp
    val line = 48.dp
    val tick = 24.dp
    val tickIcon = 14.dp
    val tickGap = 12.dp
    val content = 460.dp
    val button = 56.dp
    val aboveButton = 24.dp
    val bottom = 14.dp
}

/**
 * A plan paid for: its medal springs in before a slow light, with hearts
 * and paper around it, «پریمیوم فعال شد» large, up to three things that are
 * open now ticked one after another, and one button that uses the plan
 * ([doneUse]). «بعداً» stands under it only where the button would lead away
 * from here. One strong tick in the hand, once.
 */
@Composable
internal fun PaywallDone(
    state: StoreUiState,
    step: PurchaseStep.Done,
    entry: PaywallEntry,
    planNames: Map<String, String>,
    actions: StoreActions,
    go: (PaywallGoal) -> Unit,
    modifier: Modifier = Modifier,
) {
    val t = AppTheme.template
    val language = screenLanguage()
    val catalogue = state.catalogue
    // The plan of the period just bought; the entitlements' only when they name a paid one.
    val plan = catalogue?.option(step.target)?.plan
        ?: state.entitlements?.plan?.takeIf(PlanKey::isPaid)
        ?: state.plan.orEmpty()
    val group = catalogue?.plan(plan)
    val look = catalogue?.plans?.let(::planLooks)?.get(plan) ?: OfferLook.Crown
    val use = doneUse(entry, group)
    val label = brandString(use.label)
    // What the button says is not ticked too.
    val open = if (group == null) emptyList() else benefitLines(group, catalogue.plans, planNames, language, entry.need, MAX_BENEFITS, messagesOffered(state.entitlements)).filterNot { it.text == label }.take(DONE_LINES)
    BarIcons(statusOnDark = true, navigationOnDark = true)
    val haptics = rememberHaptics()
    var felt by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        if (!felt) haptics(Touch.Success)
        felt = true
    }
    fun leave(goal: PaywallGoal?) {
        actions.stepShown()
        actions.close()
        goal?.let(go)
    }
    BoxWithConstraints(modifier.fillMaxSize().aurora().pageShade()) {
        val height = constraints.maxHeight.toFloat()
        // Where the medal came to stand, as a share of the page: the hearts fly out from there.
        var burst by remember { mutableStateOf<Float?>(null) }
        Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(
                Modifier
                    .weight(1f)
                    .widthIn(max = DoneLayout.content)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .authSideInsets()
                    .windowInsetsPadding(WindowInsets.statusBars.union(WindowInsets(top = AuthInsets.statusBar)).only(WindowInsetsSides.Top))
                    .padding(start = Space.gutter, end = Space.gutter, top = DoneLayout.leastTop),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Spacer(Modifier.weight(DoneLayout.above))
                ArrivingMedal(look, Modifier.onPlaced { if (burst == null) burst = (it.positionInRoot().y + it.size.height / 2f) / height })
                Spacer(Modifier.height(DoneLayout.underMedal))
                AuroraTitle(
                    brandString(R.string.paywall_done_plan, planName(plan, planNames, group?.name)),
                    t.type.display,
                    TextAlign.Center,
                    Modifier.rises(TITLE_AFTER_MS).semantics {
                        heading()
                        liveRegion = LiveRegionMode.Polite
                    },
                )
                if (open.isNotEmpty()) {
                    Spacer(Modifier.height(DoneLayout.underTitle))
                    OpenNow(open.map { it.text })
                }
                Spacer(Modifier.weight(1f - DoneLayout.above))
            }
            Column(
                Modifier
                    .widthIn(max = DoneLayout.content)
                    .fillMaxWidth()
                    .rises(TITLE_AFTER_MS + LINE_EACH_MS * (open.size + 2))
                    .authSideInsets()
                    .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets(bottom = DoneLayout.bottom)).only(WindowInsetsSides.Bottom))
                    .padding(start = Space.gutter, end = Space.gutter, top = DoneLayout.aboveButton),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                LightButton(label, { leave(use.goal) })
                if (use.goal != null) {
                    LightAction(brandString(R.string.paywall_later), { leave(null) })
                }
            }
        }
        burst?.let { Celebration(CelebrationKind.Burst(0.5f, it), Modifier.fillMaxSize()) }
    }
}

/** The medal coming in with a turn before a light that opens behind it, and the ring it throws as it lands. */
@Composable
private fun ArrivingMedal(look: OfferLook, modifier: Modifier = Modifier) {
    val reduced = LocalReducedMotion.current
    val at = remember { Animatable(if (reduced) 1f else 0f) }
    val ring = remember { Animatable(if (reduced) 1f else 0f) }
    LaunchedEffect(Unit) {
        launch { at.animateTo(1f, spring(dampingRatio = 0.48f, stiffness = 190f)) }
        delay(RING_AFTER_MS)
        ring.animateTo(1f, tween(RING_MS, easing = Motion.EmphasizedDecelerate))
    }
    Box(modifier, contentAlignment = Alignment.Center) {
        Rays(at.asState(), Modifier.size(DoneLayout.medal))
        Canvas(Modifier.size(DoneLayout.medal).clearAndSetSemantics { }) {
            val out = ring.value
            if (out > 0f && out < 1f) {
                drawCircle(Color.White.copy(alpha = 0.5f * (1f - out)), size.width * (0.5f + 0.75f * out), style = Stroke(6.dp.toPx() * (1f - out) + 0.5f))
            }
        }
        Medal(
            look.metal,
            look.icon,
            DoneLayout.medal,
            Modifier.graphicsLayer {
                val shown = at.value
                scaleX = shown
                scaleY = shown
                rotationZ = -40f * (1f - shown)
                alpha = (shown * 3f).coerceIn(0f, 1f)
            },
        )
    }
}

/** Light going out from behind the medal as far as [DoneLayout.rays], opening as it lands ([shown]) and turning slowly after it. */
@Composable
private fun Rays(shown: State<Float>, modifier: Modifier) {
    val drift = rememberDrift()
    Box(
        modifier
            .graphicsLayer {
                val open = shown.value.coerceIn(0f, 1f)
                alpha = open
                // The light reaches far out of its box, where a layer of its own would cut it.
                compositingStrategy = CompositingStrategy.ModulateAlpha
                scaleX = 0.5f + 0.5f * open
                scaleY = scaleX
                // As far as from one ray to the next, so a round ends as it began.
                rotationZ = 360f / RAYS * drift.value
            }
            .drawWithCache {
                val reach = DoneLayout.rays.toPx()
                val light = Brush.radialGradient(0.3f to Color.White.copy(alpha = 0.2f), 1f to Color.White.copy(alpha = 0f), radius = reach)
                val rays = Path().apply {
                    repeat(RAYS) { i ->
                        moveTo(size.width / 2, size.height / 2)
                        for (edge in listOf(i - RAY_HALF, i + RAY_HALF)) {
                            val angle = 2f * PI.toFloat() * edge / RAYS
                            lineTo(size.width / 2 + reach * cos(angle), size.height / 2 + reach * sin(angle))
                        }
                        close()
                    }
                }
                onDrawBehind { drawPath(rays, light) }
            },
    )
}

/** What is open now, ticked one after another. */
@Composable
private fun OpenNow(lines: List<String>) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.xl)
    val ink = auroraColors(t).ground
    Column(
        Modifier
            .rises(TITLE_AFTER_MS + LINE_EACH_MS)
            .background(SHADE.copy(alpha = PANEL_ALPHA), shape)
            .border(1.dp, Color.White.copy(alpha = 0.22f), shape)
            .padding(horizontal = DoneLayout.panelSide, vertical = DoneLayout.panelEdge)
            .fillMaxWidth(),
    ) {
        lines.forEachIndexed { i, line ->
            Row(
                Modifier.fillMaxWidth().heightIn(min = DoneLayout.line).rises(TITLE_AFTER_MS + LINE_EACH_MS * (i + 2)),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(DoneLayout.tickGap),
            ) {
                Box(Modifier.size(DoneLayout.tick).background(Color.White, CircleShape), contentAlignment = Alignment.Center) {
                    Icon(AppIcons.CheckHeavy, contentDescription = null, tint = ink, modifier = Modifier.size(DoneLayout.tickIcon))
                }
                Text(line, style = t.type.bodyStrong, color = Color.White, modifier = Modifier.weight(1f))
            }
        }
    }
}

/** The one button on the aurora: white, its words in the aurora's own dark. */
@Composable
internal fun LightButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val shape = buttonShape()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed)
    Box(
        modifier
            .fillMaxWidth()
            .heightIn(min = DoneLayout.button)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .outerShadow(shape, LIGHT_SHADOW)
            .clip(shape)
            .background(if (pressed) Color.White.copy(alpha = 0.9f) else Color.White)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .padding(horizontal = Space.xl, vertical = Space.sm),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = t.type.label, color = auroraColors(t).ground, textAlign = TextAlign.Center)
    }
}

/** A quiet way on, in white on the aurora: 48 dp. */
@Composable
internal fun LightAction(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Box(
        modifier.heightIn(min = Space.minTouch).widthIn(min = 96.dp).clip(buttonShape()).clickable(role = Role.Button, onClick = onClick).padding(horizontal = Space.lg),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = AppTheme.template.type.link, color = Color.White.copy(alpha = LINE_ALPHA), textAlign = TextAlign.Center)
    }
}

/** Comes up into its place [afterMillis] after the page. */
@Composable
internal fun Modifier.rises(afterMillis: Int, from: Dp = 14.dp): Modifier {
    val reduced = LocalReducedMotion.current
    val at = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        if (!reduced) delay(afterMillis.toLong())
        at.animateTo(1f, tween(if (reduced) Motion.REDUCED_MS else Motion.LONG_MS, easing = Motion.EmphasizedDecelerate))
    }
    return graphicsLayer {
        alpha = at.value
        translationY = if (reduced) 0f else from.toPx() * (1f - at.value)
    }
}

/** The lower part of the page a little darker, where the aurora is at its brightest under white words. */
private fun Modifier.pageShade(): Modifier = drawWithCache {
    val shade = Brush.verticalGradient(0.3f to SHADE.copy(alpha = 0f), 0.62f to SHADE.copy(alpha = PAGE_SHADE), 1f to SHADE.copy(alpha = PAGE_SHADE))
    onDrawBehind { drawRect(shade) }
}

/** How dark the page is behind «بعداً», and how dark the ticked lines' panel. */
internal const val PAGE_SHADE = 0.34f
internal const val PANEL_ALPHA = 0.3f
private val LIGHT_SHADOW = listOf(ShadowLayer(0.dp, 10.dp, 24.dp, (-6).dp, Color(0xFF14062E).copy(alpha = 0.5f)))
private const val DONE_LINES = 3
private const val TITLE_AFTER_MS = 220
private const val LINE_EACH_MS = 90
private const val RING_AFTER_MS = 140L
private const val RING_MS = 700
private const val RAYS = 14

/** Half a ray's width, as a share of the way to the next one. */
private const val RAY_HALF = 0.24f
