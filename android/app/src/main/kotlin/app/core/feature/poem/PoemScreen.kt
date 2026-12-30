package app.core.feature.poem

import android.view.accessibility.AccessibilityManager
import android.widget.Toast
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.i18n.AppLanguage
import app.core.i18n.LocalAppName
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.components.AppIconButton
import app.core.ui.components.Celebration
import app.core.ui.components.CelebrationKind
import app.core.ui.components.IconButtonKind
import app.core.ui.components.LightButton
import app.core.ui.components.aurora
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.BarIcons
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.SystemBarsOverride
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * «فال حافظ»: a wish made with a finger on the gilt sun, then the day's
 * ghazal on a page of an old book, and any couplet of it to send as a
 * picture. Always free, and all of it on the phone.
 */
@Composable
fun PoemRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val poem = graph.dailyPoem
    val today by poem.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val failed = brandString(R.string.poem_share_failed)
    val sign = LocalAppName.current
    val chooser = brandString(R.string.poem_share)
    var sending by remember { mutableStateOf(false) }
    // The day may have turned while the app was away.
    LifecycleResumeEffect(poem) {
        val reading = scope.launch { poem.refresh() }
        onPauseOrDispose { reading.cancel() }
    }
    SystemBarsOverride(BarIcons(lightStatus = true, lightNavigation = true))
    PoemScreen(
        today = today,
        onBack = onBack,
        onOpen = { graph.appScope.launch { poem.open() } },
        onSend = { couplet, from ->
            if (sending) return@PoemScreen
            sending = true
            scope.launch {
                val sent = PoemPicture.send(context, couplet, from, sign, chooser)
                if (!sent) Toast.makeText(context, failed, Toast.LENGTH_SHORT).show()
                sending = false
            }
        },
    )
}

/** [onSend] gets the chosen couplet and the line that says whose and which it is («حافظ، غزل ۱۸۴»). */
@Composable
fun PoemScreen(today: DailyPoem.Today?, onBack: () -> Unit, onOpen: () -> Unit, onSend: (Couplet, String) -> Unit) {
    // Opened while on screen: the page unrolls. Opened before: it lies there.
    val unrolled = remember { Animatable(if (today?.opened == true) 1f else 0f) }
    val still = LocalReducedMotion.current
    val haptics = rememberHaptics()
    LaunchedEffect(today?.day, today?.opened) {
        when {
            today == null -> Unit
            !today.opened -> unrolled.snapTo(0f)
            unrolled.value < 1f -> unrolled.animateTo(1f, tween(if (still) Motion.REDUCED_MS else UNROLL_MS, easing = if (still) LinearEasing else Motion.EmphasizedDecelerate))
        }
    }
    Box(Modifier.fillMaxSize().aurora()) {
        when {
            today == null -> Unit
            !today.opened -> Wish(
                onOpen = {
                    haptics(Touch.Success)
                    onOpen()
                },
            )
            else -> Page(today.ghazal, { unrolled.value }, onSend)
        }
        if (today?.opened == true && unrolled.value < 1f) {
            Celebration(CelebrationKind.Burst(0.5f, 0.42f), Modifier.fillMaxSize(), hearts = false, colors = GOLD_DUST)
        }
        Row(Modifier.statusBarsPadding().padding(start = Space.sm, top = Space.xs)) {
            AppIconButton(AppIcons.Back, brandString(R.string.action_back), onBack, kind = IconButtonKind.Glass)
        }
    }
}

// ─── The wish ───────────────────────────────────────────────────────────────

/** «نیت کن»: the words, and the sun to hold a finger on until all of it is lit. */
@Composable
private fun Wish(onOpen: () -> Unit) {
    val t = AppTheme.template
    val byHand = !LocalReducedMotion.current && !readAloud()
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val sun = minOf(maxWidth - Space.xl * 2, maxHeight * SUN_SHARE, PoemLayout.sun)
        // It scrolls only where large words leave no room, so a finger held on the sun moves nothing.
        val scroll = rememberScrollState()
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(scroll, enabled = scroll.maxValue > 0)
                .heightIn(min = maxHeight)
                .statusBarsPadding()
                .padding(start = Space.xl, end = Space.xl, top = PoemLayout.wishTop, bottom = bottomRoom() + Space.xl),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(Modifier.padding(bottom = Space.lg), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(Space.sm)) {
                Text(
                    brandString(R.string.poem_wish_title),
                    style = t.type.display,
                    color = Color.White,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.semantics { heading() },
                )
                Text(brandString(R.string.poem_wish_body), style = t.type.bodyLg, color = Color.White.copy(alpha = 0.88f), textAlign = TextAlign.Center)
            }
            WishSun(sun, byHand, onOpen)
            if (byHand) {
                Text(
                    brandString(R.string.poem_hold),
                    style = t.type.body,
                    color = Color.White.copy(alpha = 0.8f),
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(top = Space.xl),
                )
            } else {
                LightButton(brandString(R.string.poem_open), onOpen, Modifier.padding(top = Space.xl))
            }
        }
    }
}

/**
 * The sun: a finger held on it lights its petals one after another, with a
 * tick for every few of them; let go before the last and they go out again.
 * A screen reader opens it like any button.
 */
@Composable
private fun WishSun(diameter: Dp, byHand: Boolean, onOpen: () -> Unit) {
    val haptics = rememberHaptics()
    val open = rememberUpdatedState(onOpen)
    val lit = remember { Animatable(0f) }
    var held by remember { mutableStateOf(false) }
    LaunchedEffect(held) {
        if (held) {
            lit.animateTo(1f, tween(((1f - lit.value) * HOLD_MS).toInt(), easing = LinearEasing))
            open.value()
        } else if (lit.value > 0f) {
            lit.animateTo(0f, tween((lit.value * GO_OUT_MS).toInt(), easing = Motion.Standard))
        }
    }
    LaunchedEffect(Unit) {
        snapshotFlow { (lit.value * SHAMSEH_PETALS / PETALS_A_TICK).toInt() }.distinctUntilChanged().drop(1).collect { if (held) haptics(Touch.Select) }
    }
    val turning = turning(SUN_TURN_MS)
    val inviting = turning(INVITE_MS)
    val moving = !LocalReducedMotion.current && LocalBlur.current
    val label = brandString(R.string.poem_open)
    val sun = Modifier
        .size(diameter)
        .then(
            if (byHand) {
                Modifier.pointerInput(Unit) {
                    detectTapGestures(
                        onPress = {
                            held = true
                            tryAwaitRelease()
                            held = false
                        },
                    )
                }
            } else {
                Modifier
            },
        )
        .semantics {
            role = Role.Button
            onClick(label) {
                open.value()
                true
            }
        }
        .testTag(SUN_TAG)
        .drawWithCache {
            val radius = size.minDimension / 2f
            val gold = LampInk.gold
            val shamseh = Shamseh(radius, gold, SUN_DEEP)
            val glow = Brush.radialGradient(listOf(gold.light.copy(alpha = 0.62f), gold.mid.copy(alpha = 0.2f), Color.Transparent), radius = radius * GLOW_REACH)
            onDrawBehind {
                val center = Offset(size.width / 2f, size.height / 2f)
                drawCircle(glow, radius * GLOW_REACH, center, alpha = 0.34f + 0.66f * lit.value)
                shamseh.draw(this, center, lit.value, turning.value * 360f, if (moving) inviting.value else null)
            }
        }
    Box(sun, contentAlignment = Alignment.Center) {
        // The letters hang below the middle of their line.
        val word = diameter * SHAMSEH_MIDDLE * WORD_SHARE
        Text(
            brandString(R.string.poem_wish_word),
            style = nastaliq(with(LocalDensity.current) { word.toSp() }, LampInk.gold.light),
            modifier = Modifier.offset(y = -word * WORD_RISE).clearAndSetSemantics {},
        )
    }
}

/** Whether a screen reader is exploring by touch: then a finger held down means something else. */
@Composable
private fun readAloud(): Boolean {
    val context = LocalContext.current
    return remember(context) { context.getSystemService(AccessibilityManager::class.java)?.isTouchExplorationEnabled == true }
}

/** 0 to 1 and round again every [everyMs]; still with reduced motion and on a weak phone. */
@Composable
internal fun turning(everyMs: Int): State<Float> =
    if (LocalReducedMotion.current || !LocalBlur.current) {
        remember { mutableFloatStateOf(0f) }
    } else {
        rememberInfiniteTransition(label = "sun").animateFloat(0f, 1f, infiniteRepeatable(tween(everyMs, easing = LinearEasing), RepeatMode.Restart), label = "turn")
    }

// ─── The page ───────────────────────────────────────────────────────────────

/** The ghazal on its page, [at] of it unrolled, and the button that sends the couplet touched last. */
@Composable
private fun Page(ghazal: Ghazal, at: () -> Float, onSend: (Couplet, String) -> Unit) {
    val t = AppTheme.template
    val number = Numerals.format(ghazal.number, screenLanguage())
    val from = brandString(R.string.poem_signature, HAFEZ, Numerals.format(ghazal.number, AppLanguage.FA))
    var chosen by rememberSaveable(ghazal.number) { mutableIntStateOf(0) }
    Column(Modifier.fillMaxSize()) {
        Column(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                .fadedEdges()
                .verticalScroll(rememberScrollState())
                .statusBarsPadding()
                .padding(start = Space.lg, end = Space.lg, top = PoemLayout.pageTop, bottom = Space.xl),
        ) {
            GhazalPage(ghazal, brandString(R.string.poem_number, number), chosen, { chosen = it }, at)
            Text(
                brandString(R.string.poem_honest),
                style = t.type.bodySm,
                color = Color.White.copy(alpha = 0.8f),
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(top = Space.lgx).graphicsLayer { alpha = at() },
            )
        }
        Column(
            Modifier.fillMaxWidth().graphicsLayer { alpha = at() }.padding(start = Space.gutter, end = Space.gutter, top = Space.sm, bottom = bottomRoom() + Space.lg),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            LightButton(brandString(R.string.poem_share), { onSend(ghazal.couplets[chosen.coerceIn(ghazal.couplets.indices)], from) })
        }
    }
}

/** The page itself: a small sun, the number, the first couplet in Nastaliq and the others under it; the one at [chosen] is lit. */
@Composable
internal fun GhazalPage(ghazal: Ghazal, title: String, chosen: Int, onChoose: (Int) -> Unit, at: () -> Float = { 1f }) {
    val t = AppTheme.template
    val ink = poemInk()
    val rest = ghazal.couplets.drop(1)
    Column(
        Modifier
            .fillMaxWidth()
            .unrolls(at, ink.gold)
            .poemPaper(ink)
            .padding(start = PoemLayout.paper, end = PoemLayout.paper, top = Space.xl, bottom = Space.xxl)
            .selectableGroup(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        ShamsehMark(PoemLayout.mark)
        Text(title, style = t.type.captionStrong, color = ink.goldWord, modifier = Modifier.padding(top = Space.xs).semantics { heading() })
        RightToLeft {
            CoupletRow(chosen == 0, { onChoose(0) }, Modifier.padding(top = Space.sm).arrives(0, rest.size, at), ink) {
                NastaliqCouplet(ghazal.couplets.first(), ink.ink)
            }
            Spacer(Modifier.fillMaxWidth().height(PoemLayout.divider).poemDivider(ink))
            rest.forEachIndexed { i, couplet ->
                CoupletRow(chosen == i + 1, { onChoose(i + 1) }, Modifier.arrives(i + 1, rest.size, at), ink) {
                    Text(couplet.first, style = halfLine(t.type.bodyLg, ink.ink), textAlign = TextAlign.Center)
                    Text(couplet.second, style = halfLine(t.type.bodyLg, ink.ink), textAlign = TextAlign.Center)
                }
            }
        }
        Text(brandString(R.string.poem_choose), style = t.type.caption, color = ink.quiet, textAlign = TextAlign.Center, modifier = Modifier.padding(top = Space.md))
    }
}

@Composable
private fun CoupletRow(chosen: Boolean, onChoose: () -> Unit, modifier: Modifier, ink: PoemInk, content: @Composable ColumnScope.() -> Unit) {
    val haptics = rememberHaptics()
    val shape = RoundedCornerShape(PoemLayout.couplet)
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .drawBehind { if (chosen) drawRoundRect(ink.gold.mid, alpha = CHOSEN_ALPHA, cornerRadius = CornerRadius(PoemLayout.couplet.toPx())) }
            .selectable(chosen, role = Role.RadioButton) {
                haptics(Touch.Select)
                onChoose()
            }
            .heightIn(min = Space.minTouch)
            .padding(horizontal = Space.sm, vertical = Space.sm),
        horizontalAlignment = Alignment.CenterHorizontally,
        content = content,
    )
}

/** A couplet in Nastaliq, both halves in the largest size, up to [max], that keeps each on one line. */
@Composable
internal fun NastaliqCouplet(couplet: Couplet, color: Color, modifier: Modifier = Modifier, max: Int = NASTALIQ_MAX) {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    BoxWithConstraints(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        val size = remember(couplet, constraints.maxWidth, density, max) { fitted(measurer, couplet, constraints.maxWidth, max) }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(couplet.first, style = nastaliq(size, color))
            Text(couplet.second, style = nastaliq(size, color))
        }
    }
}

/** The largest size, [max] sp at most, in which each half of [couplet] stays on one line of [width]. */
internal fun fitted(measurer: TextMeasurer, couplet: Couplet, width: Int, max: Int = NASTALIQ_MAX): TextUnit {
    for (size in max downTo NASTALIQ_MIN) {
        val style = nastaliq(size.sp, Color.Black)
        if (listOf(couplet.first, couplet.second).all { measurer.measure(it, style, softWrap = false, maxLines = 1).size.width <= width }) return size.sp
    }
    return NASTALIQ_MIN.sp
}

/** The page rolled up from below: [at] of it is open, over a gilt rod that is gone when all of it is. */
private fun Modifier.unrolls(at: () -> Float, gold: GoldLeaf): Modifier = drawWithContent {
    val open = at()
    if (open >= 1f) return@drawWithContent drawContent()
    val edge = size.height * open
    clipRect(bottom = edge) { this@drawWithContent.drawContent() }
    val rod = ROD.toPx()
    val gone = 1f - ((open - 0.86f) / 0.14f).coerceIn(0f, 1f)
    drawRoundRect(
        Brush.verticalGradient(listOf(gold.shade, gold.light, gold.mid, gold.shade), edge - rod / 2f, edge + rod / 2f),
        Offset(-rod / 3f, edge - rod / 2f),
        Size(size.width + rod * 2f / 3f, rod),
        CornerRadius(rod / 2f),
        alpha = gone,
    )
}

/** The [index]th of [of] couplets comes up into its place as the page opens under it. */
private fun Modifier.arrives(index: Int, of: Int, at: () -> Float): Modifier = graphicsLayer {
    val turn = (index + 1f) / (of + 3f)
    val here = ((at() - turn * 0.8f) / 0.2f).coerceIn(0f, 1f)
    alpha = here
    translationY = (1f - here) * ARRIVE.toPx()
}

/** The scrolled page fades out under the back button and over the share button instead of being cut. */
private fun Modifier.fadedEdges(): Modifier = graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
    drawContent()
    val top = FADE_TOP.toPx()
    val bottom = FADE_BOTTOM.toPx()
    drawRect(Brush.verticalGradient(listOf(Color.Transparent, Color.Black), 0f, top), size = Size(size.width, top), blendMode = BlendMode.DstIn)
    drawRect(Brush.verticalGradient(listOf(Color.Black, Color.Transparent), size.height - bottom, size.height), Offset(0f, size.height - bottom), Size(size.width, bottom), blendMode = BlendMode.DstIn)
}

@Composable
private fun bottomRoom(): Dp = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

private object PoemLayout {
    val wishTop = 72.dp
    val sun = 340.dp
    val pageTop = 56.dp
    val paper = 24.dp
    val mark = 64.dp
    val divider = 28.dp
    val couplet = 14.dp
}

internal const val SUN_TAG = "poem.sun"
private const val HAFEZ = "حافظ"

/** Long enough to mean it, short enough not to tire. */
private const val HOLD_MS = 1_500
private const val GO_OUT_MS = 500
private const val PETALS_A_TICK = 2
private const val SUN_TURN_MS = 90_000
private const val INVITE_MS = 4_200
private const val WORD_SHARE = 0.44f
private const val WORD_RISE = 0.24f
private const val GLOW_REACH = 1.24f
private const val SUN_SHARE = 0.44f
private const val UNROLL_MS = 1_400
private const val NASTALIQ_MAX = 28
private const val NASTALIQ_MIN = 12
private const val CHOSEN_ALPHA = 0.16f
private val ROD = 14.dp
private val ARRIVE = 14.dp
private val FADE_TOP = 40.dp
private val FADE_BOTTOM = 28.dp
internal val SUN_DEEP = Color(0xFF2B1450)
private val GOLD_DUST = listOf(Color(0xFFFFF1C4), Color(0xFFEDC064), Color(0xFFF7DA94), Color(0xFFFFFFFF))
