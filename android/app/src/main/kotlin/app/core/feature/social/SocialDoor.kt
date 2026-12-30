package app.core.feature.social

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.exclude
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.auth.TeamNote
import app.core.feature.likes.InkOnWhite
import app.core.feature.paywall.SHADE
import app.core.feature.paywall.SHADE_ALPHA
import app.core.feature.paywall.wordsShade
import app.core.i18n.brandString
import app.core.model.SocialConfig
import app.core.model.SocialLimits
import app.core.model.SocialProfile
import app.core.model.SocialPurpose
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppSnackbar
import app.core.ui.components.AppTextField
import app.core.ui.components.IconButtonKind
import app.core.ui.components.LightAction
import app.core.ui.components.LightButton
import app.core.ui.components.RowEnd
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SettingsRow
import app.core.ui.components.Unfolding
import app.core.ui.components.aurora
import app.core.ui.components.auroraColors
import app.core.ui.components.evenLines
import app.core.ui.components.pressScale
import app.core.ui.components.slowDrift
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.BarIcons
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.SystemBarsOverride
import app.core.ui.theme.Templates
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The way into the mode, and its settings once it is on ([editing]): what
 * somebody is up for as tiles, a line in their own words, and whether the
 * map counts them, on the brand's lights under a picture that melts into
 * them. One button lets them in. In the settings a capsule saves as soon as
 * there is something to save, and the way out is at the foot. A line the
 * team took down is said where another one is written, and so is one the
 * server would not have ([refused]).
 */
@Composable
internal fun SocialDoor(
    profile: SocialProfile,
    social: SocialConfig,
    saving: Boolean,
    editing: Boolean,
    refused: SocialNotice?,
    onRefusalSeen: () -> Unit,
    onSave: (purposes: List<Int>, line: String, onMap: Boolean) -> Unit,
    onTurnOff: () -> Unit,
    onBack: () -> Unit,
    /** What the page says meanwhile (nothing was saved: no connection), over its button. */
    said: SnackbarHostState,
) {
    val focus = LocalFocusManager.current
    val hasMap = social.map?.usable == true
    val kept = remember(profile, social.purposes) { profile.purposes.filter { id -> social.purposes.any { it.id == id } } }
    var purposes by rememberSaveable { mutableStateOf(kept) }
    var line by rememberSaveable { mutableStateOf(profile.line.orEmpty()) }
    var onMap by rememberSaveable { mutableStateOf(profile.onMap) }
    var wrong by rememberSaveable { mutableStateOf<SocialNotice?>(null) }
    LaunchedEffect(refused) {
        if (refused == null) return@LaunchedEffect
        wrong = refused
        onRefusalSeen()
    }
    val changed = purposes.toSet() != kept.toSet() || line.trim() != profile.line.orEmpty() || onMap != profile.onMap
    SystemBarsOverride(BarIcons(lightStatus = true, lightNavigation = true))
    BoxWithConstraints(Modifier.fillMaxSize().aurora().wordsShade()) {
        // Of the whole page: it stays as high while the keyboard is up. On a low window it leaves room to see that there are more tiles than a row.
        val picture = (if (editing) maxHeight * DoorLayout.EDIT_SHARE else minOf(maxHeight * DoorLayout.SHARE, maxHeight - DoorLayout.underPicture))
            .coerceIn(DoorLayout.pictureLeast, DoorLayout.pictureMost)
        val columns = purposeColumns(maxWidth)
        val scroll = rememberScrollState()
        Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.ime)) {
            DoorScroll(scroll) {
                // In the settings the title stands right under her face: there the two go together.
                DoorPicture(picture, scroll, lags = if (editing) 0f else DoorLayout.LAGS)
                Column(Modifier.padding(start = Space.gutter, end = Space.gutter, top = picture - DoorLayout.intoPicture), horizontalAlignment = Alignment.CenterHorizontally) {
                    Welcome(editing)
                    Purposes(social.purposes, purposes, columns) { id ->
                        val room = purposes.size < SocialLimits.PURPOSES_MAX
                        if (id in purposes) purposes = purposes - id else if (room) purposes = purposes + id else return@Purposes false
                        true
                    }
                    SettingsGroup(Modifier.padding(top = DoorLayout.part)) {
                        Line(
                            line,
                            onLine = {
                                line = it.replace('\n', ' ')
                                wrong = null
                            },
                            removed = profile.lineRejectReason,
                            wrong = wrong,
                            onDone = focus::clearFocus,
                        )
                        if (hasMap) {
                            SettingsRow(brandString(R.string.social_on_map), subtitle = brandString(R.string.social_on_map_hint), end = RowEnd.Switch(onMap) { onMap = it }, divider = true)
                        }
                    }
                    if (editing) WayOut(onTurnOff)
                    Spacer(Modifier.navigationBarsPadding().height(DoorLayout.footRoom))
                }
            }
            DoorFoot(
                shown = !editing || changed,
                text = brandString(if (editing) R.string.social_save else R.string.social_start),
                ready = purposes.isNotEmpty(),
                saving = saving,
            ) {
                focus.clearFocus()
                onSave(purposes, line, onMap)
            }
            SnackbarHost(said, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(start = Space.gutter, end = Space.gutter, bottom = DoorLayout.footRoom)) {
                AppSnackbar(it.visuals.message)
            }
        }
        DoorHead(scroll, wordsAt = picture - DoorLayout.intoPicture)
        Row(Modifier.statusBarsPadding().padding(start = Space.sm, top = Space.xs)) {
            AppIconButton(AppIcons.Back, brandString(R.string.action_back), onBack, kind = IconButtonKind.Glass)
        }
    }
}

/**
 * The page between what it keeps at its top and the button over its end:
 * what asks to be seen (the line being written, what is wrong with it) comes
 * out between the two.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DoorScroll(scroll: ScrollState, content: @Composable BoxScope.() -> Unit) {
    val above = WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + DoorLayout.headRoom
    val below = WindowInsets.navigationBars.exclude(WindowInsets.ime).asPaddingValues().calculateBottomPadding() + DoorLayout.footRoom
    val density = LocalDensity.current
    val inside = LocalBringIntoViewSpec.current
    val between = remember(above, below, density) { with(density) { InBetween(above.toPx(), below.toPx()) } }
    CompositionLocalProvider(LocalBringIntoViewSpec provides between) {
        Box(Modifier.fillMaxSize().verticalScroll(scroll)) {
            // A field moves its own lines as it always does.
            CompositionLocalProvider(LocalBringIntoViewSpec provides inside) { content() }
        }
    }
}

/** Keeps [above] and [below] (px) of the page clear of what is brought into view; of something higher than what is left, its end is seen. */
@OptIn(ExperimentalFoundationApi::class)
private class InBetween(private val above: Float, private val below: Float) : BringIntoViewSpec {
    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float {
        val under = offset + size + below - containerSize
        val over = above - offset
        return if (under > 0f) under else if (over > 0f) maxOf(-over, under) else 0f
    }
}

/** Three tiles beside each other; two where large letters or a narrow phone would break a word. */
@Composable
private fun purposeColumns(width: Dp): Int {
    val least = DoorLayout.tileLeast * LocalDensity.current.fontScale.coerceAtLeast(1f)
    return ((width - Space.gutter * 2 + DoorLayout.gap) / (least + DoorLayout.gap)).toInt().coerceIn(2, DoorLayout.COLUMNS)
}

/** The picture at the page's top, gone before the words begin: the lights behind it come through. It falls behind the page by [lags] of what is scrolled. */
@Composable
private fun DoorPicture(height: Dp, scroll: ScrollState, lags: Float) {
    val drift = slowDrift()
    Box(
        Modifier
            .fillMaxWidth()
            .height(height)
            .graphicsLayer {
                compositingStrategy = CompositingStrategy.Offscreen
                translationY = scroll.value * lags
            }
            .clipToBounds()
            .drawWithCache {
                val wash = Brush.verticalGradient(0f to SHADE.copy(alpha = 0.46f), 0.4f to SHADE.copy(alpha = 0.24f), 0.75f to SHADE.copy(alpha = 0.06f), 1f to SHADE.copy(alpha = 0f), endY = DoorLayout.wash.toPx())
                val melt = Brush.verticalGradient(*MELT.map { (at, stays) -> at to Color.Black.copy(alpha = stays) }.toTypedArray(), endY = size.height)
                onDrawWithContent {
                    drawContent()
                    drawRect(wash)
                    drawRect(melt, blendMode = BlendMode.DstIn)
                }
            },
    ) {
        Image(
            painterResource(R.drawable.empty_social),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            alignment = DoorLayout.face,
            modifier = Modifier.matchParentSize().graphicsLayer {
                val s = 1f + DoorLayout.NEARS * drift.value
                scaleX = s
                scaleY = s
            },
        )
    }
}

@Composable
private fun Welcome(editing: Boolean) {
    val t = AppTheme.template
    Text(
        brandString(if (editing) R.string.social_edit else R.string.social_setup_title),
        style = if (editing) t.type.h1 else t.type.display,
        color = Color.White,
        textAlign = TextAlign.Center,
        modifier = Modifier.semantics { heading() },
    )
    if (!editing) {
        Text(
            brandString(R.string.social_setup_body),
            style = t.type.bodyLg.evenLines(),
            color = Color.White.copy(alpha = 0.9f),
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = Space.sm),
        )
    }
}

/** «پایه‌ی چی هستی؟»: what the panel offers as tiles. A fourth is refused ([onToggle] says no), and «تا سه‌تا» shakes its head. */
@Composable
private fun Purposes(offered: List<SocialPurpose>, chosen: List<Int>, columns: Int, onToggle: (Int) -> Boolean) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val still = LocalReducedMotion.current
    val scope = rememberCoroutineScope()
    val shake = remember { Animatable(0f) }
    val room = chosen.size < SocialLimits.PURPOSES_MAX
    Row(
        Modifier.fillMaxWidth().padding(top = DoorLayout.part, bottom = DoorLayout.gap).semantics(mergeDescendants = true) { heading() },
        horizontalArrangement = Arrangement.spacedBy(Space.sm, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(brandString(R.string.social_purposes_label), style = t.type.h3, color = Color.White, modifier = Modifier.weight(1f, fill = false))
        Text(
            brandString(R.string.social_purposes_most),
            style = t.type.captionStrong,
            color = Color.White,
            modifier = Modifier
                .graphicsLayer { translationX = shake.value * DoorLayout.shake.toPx() }
                .background(Color.White.copy(alpha = 0.2f), CircleShape)
                .padding(horizontal = DoorLayout.mostH, vertical = Space.xxs),
        )
    }
    fun toggle(id: Int) {
        val taken = onToggle(id)
        haptics(if (taken) Touch.Select else Touch.Refuse)
        if (!taken && !still) scope.launch { SHAKES.forEach { (to, ms) -> shake.animateTo(to, tween(ms)) } }
    }
    Column(verticalArrangement = Arrangement.spacedBy(DoorLayout.gap)) {
        offered.chunked(columns).forEach { row ->
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(DoorLayout.gap)) {
                row.forEach { purpose -> PurposeTile(purpose, purpose.id in chosen, room, { toggle(purpose.id) }, Modifier.weight(1f).fillMaxHeight()) }
                repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

/** One thing to be up for: clear over the lights, and white with a check once it is chosen. */
@Composable
private fun PurposeTile(purpose: SocialPurpose, chosen: Boolean, room: Boolean, onToggle: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    // A chosen tile is white in both templates, and its glyph as the light one has it.
    val tint = remember(purpose.id) { Templates.of(Templates.WHITE).purposeTint(purpose.id) }
    val shape = RoundedCornerShape(t.radii.tile)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    val ms = if (LocalReducedMotion.current) 0 else Motion.SHORT_MS
    val on = animateFloatAsState(if (chosen) 1f else 0f, tween(ms, easing = Motion.Standard), label = "chosen")
    val ink by animateColorAsState(if (chosen) InkOnWhite else Color.White, tween(ms), label = "ink")
    val glyph by animateColorAsState(if (chosen) tint.ink else Color.White, tween(ms), label = "glyph")
    Box(
        modifier
            .heightIn(min = DoorLayout.tile)
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
                alpha = if (chosen || room) 1f else DoorLayout.NO_ROOM
            }
            .clip(shape)
            .drawBehind { drawRect(Color.White, alpha = lerp(DoorLayout.CLEAR, 1f, on.value)) }
            .border(1.dp, Color.White.copy(alpha = 0.3f), shape)
            .toggleable(chosen, interactionSource = interaction, indication = null, role = Role.Checkbox) { onToggle() }
            .semantics { if (!chosen && !room) disabled() },
    ) {
        Column(
            Modifier.align(Alignment.Center).padding(horizontal = Space.xs, vertical = DoorLayout.tileV),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(Modifier.size(DoorLayout.round).drawBehind { drawCircle(tint.fill, alpha = on.value) }, contentAlignment = Alignment.Center) {
                Icon(purposeIcon(purpose.id), contentDescription = null, tint = glyph, modifier = Modifier.size(DoorLayout.glyph))
            }
            Text(
                purpose.label,
                style = t.type.chipStrong.evenLines(),
                color = ink,
                textAlign = TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = DoorLayout.underGlyph),
            )
        }
        AnimatedVisibility(
            chosen,
            Modifier.align(Alignment.TopEnd).padding(DoorLayout.checkIn),
            enter = if (ms == 0) fadeIn(tween(0)) else scaleIn(Motion.badgePop()) + fadeIn(tween(ms)),
            exit = if (ms == 0) fadeOut(tween(0)) else scaleOut(tween(ms)) + fadeOut(tween(ms)),
        ) {
            Box(Modifier.size(DoorLayout.check).background(InkOnWhite, CircleShape), contentAlignment = Alignment.Center) {
                Icon(AppIcons.CheckHeavy, contentDescription = null, tint = Color.White, modifier = Modifier.size(DoorLayout.checkGlyph))
            }
        }
    }
}

/** The person's own words; what the team took down, and why, stands there until another one is begun. */
@Composable
private fun Line(line: String, onLine: (String) -> Unit, removed: String?, wrong: SocialNotice?, onDone: () -> Unit) {
    val t = AppTheme.template
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    val here = remember { BringIntoViewRequester() }
    LaunchedEffect(wrong) {
        if (wrong == null) return@LaunchedEffect
        // Once the words under the field have their place.
        withFrameNanos {}
        here.bringIntoView()
    }
    Unfolding(removed != null && line.isEmpty()) {
        TeamNote(brandString(R.string.social_line_removed), removed.orEmpty(), AppIcons.Pencil, t.tints.sand, Modifier.padding(top = Space.lg).testTag(LINE_REMOVED_TAG))
    }
    AppTextField(
        value = line,
        onValueChange = onLine,
        label = brandString(R.string.social_line_label),
        placeholder = writtenExample(writes = line.isEmpty() && !focused),
        error = when (wrong) {
            SocialNotice.LineContact -> brandString(R.string.onboarding_error_text_contact)
            SocialNotice.LineRejected -> brandString(R.string.social_line_rejected)
            else -> null
        },
        maxLength = SocialLimits.LINE_MAX,
        singleLine = false,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { onDone() }),
        interactionSource = interaction,
        modifier = Modifier.bringIntoViewRequester(here).padding(vertical = Space.lg).testTag(LINE_TAG),
    )
}

/**
 * What a line could say: one example after another, each writing itself
 * letter by letter, once round while nobody [writes] there. Where things do
 * not move the first one simply stands there.
 */
@Composable
private fun writtenExample(writes: Boolean): String {
    val examples = EXAMPLES.map { brandString(it) }
    val moves = writes && LocalBlur.current && !LocalReducedMotion.current
    var at by rememberSaveable { mutableIntStateOf(0) }
    var letters by remember { mutableIntStateOf(Int.MAX_VALUE) }
    LaunchedEffect(moves) {
        if (!moves) return@LaunchedEffect
        repeat(examples.size - at) {
            delay(EXAMPLE_STAYS_MS)
            at = (at + 1) % examples.size
            for (letter in 1..examples[at].length) {
                letters = letter
                delay(LETTER_MS)
            }
            letters = Int.MAX_VALUE
        }
    }
    // Somebody begins to write there: the example they were reading stands whole behind it.
    return if (moves) examples[at].take(letters) else examples[at]
}

/** «خاموش کردن دوستی», and that it is only for as long as they want. */
@Composable
private fun WayOut(onTurnOff: () -> Unit) {
    LightAction(brandString(R.string.social_turn_off), onTurnOff, Modifier.padding(top = DoorLayout.part))
    Text(
        brandString(R.string.social_turn_off_hint),
        style = AppTheme.template.type.bodySm.evenLines(),
        color = Color.White.copy(alpha = 0.86f),
        textAlign = TextAlign.Center,
        modifier = Modifier.padding(horizontal = Space.lg),
    )
}

/** The dark both ends of the page dissolve into. */
@Composable
private fun deepGround(): Color = SHADE.copy(alpha = SHADE_ALPHA).compositeOver(auroraColors(AppTheme.template).ground)

/**
 * The dark behind the way back. Over the picture it is only what the phone's
 * own icons need; the words, which begin at [wordsAt], dissolve in all of it
 * before they come to lie there.
 */
@Composable
private fun DoorHead(scroll: ScrollState, wordsAt: Dp) {
    val deep = deepGround()
    Spacer(
        Modifier
            .fillMaxWidth()
            .graphicsLayer {
                val comes = DoorLayout.headComes.toPx()
                val moved = (scroll.value / comes).coerceIn(0f, 1f)
                val near = 1f - ((wordsAt - DoorLayout.headRoom - DoorLayout.headFade).toPx() - scroll.value).coerceIn(0f, comes) / comes
                alpha = moved * lerp(DoorLayout.HEAD_OVER_PICTURE, 1f, near)
            }
            .background(Brush.verticalGradient(0f to deep.copy(alpha = 0.94f), 0.5f to deep.copy(alpha = 0.78f), 1f to deep.copy(alpha = 0f)))
            .statusBarsPadding()
            .height(DoorLayout.headRoom + DoorLayout.headFade),
    )
}

/** The page's one button over its end, whatever is scrolled under it; it comes up when there is something for it to do. */
@Composable
private fun BoxScope.DoorFoot(shown: Boolean, text: String, ready: Boolean, saving: Boolean, onGo: () -> Unit) {
    val still = LocalReducedMotion.current
    val deep = deepGround()
    AnimatedVisibility(
        shown,
        Modifier.align(Alignment.BottomCenter),
        enter = if (still) fadeIn(tween(Motion.REDUCED_MS)) else slideInVertically(tween(Motion.LONG_MS, easing = Motion.EmphasizedDecelerate)) { it } + fadeIn(tween(Motion.SHORT_MS)),
        exit = if (still) fadeOut(tween(Motion.REDUCED_MS)) else slideOutVertically(tween(Motion.MEDIUM_MS, easing = Motion.EmphasizedAccelerate)) { it } + fadeOut(tween(Motion.MEDIUM_MS)),
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                // What is white dissolves too before it comes to the button.
                .drawBehind { drawRect(Brush.verticalGradient(0f to deep.copy(alpha = 0f), 0.4f to deep.copy(alpha = 0.5f), 1f to deep.copy(alpha = 0.97f), endY = DoorLayout.footFade.toPx())) }
                .navigationBarsPadding()
                .padding(start = Space.gutter, end = Space.gutter, top = DoorLayout.footFade, bottom = DoorLayout.footEnd),
        ) {
            // Not ready it is paler, and still covers what is scrolled under it.
            LightButton(text, onGo, Modifier.background(deep, CircleShape).graphicsLayer { alpha = if (ready) 1f else DoorLayout.NO_ROOM }, enabled = ready, loading = saving)
        }
    }
}

private val EXAMPLES = listOf(R.string.social_line_placeholder, R.string.social_line_example_walk, R.string.social_line_example_game, R.string.social_line_example_new)
private const val EXAMPLE_STAYS_MS = 2_600L
private const val LETTER_MS = 38L

/** A small «no»: where to (of [DoorLayout.shake]) and how fast. */
private val SHAKES = listOf(1f to 50, -1f to 80, 0.6f to 70, -0.4f to 60, 0f to 50)

/** The picture's melt: how much of it is left along its height. */
private val MELT = listOf(0f to 1f, 0.5f to 1f, 0.62f to 0.9f, 0.73f to 0.66f, 0.84f to 0.34f, 0.93f to 0.1f, 1f to 0f)

const val LINE_TAG = "social.line"
const val LINE_REMOVED_TAG = "social.line.removed"

/** The door (dp). */
private object DoorLayout {
    /** The picture's height as a share of the page's. */
    const val SHARE = 0.42f
    const val EDIT_SHARE = 0.3f

    /** The words, a row of tiles, the beginning of the next and the button. */
    val underPicture = 402.dp
    val pictureLeast = 200.dp
    val pictureMost = 440.dp

    /** The part of the picture that is kept: her face, over the melt. */
    val face = BiasAlignment(0f, -0.7f)

    /** The dark at the page's top edge, for the phone's own icons. */
    val wash = 132.dp

    /** How far into the melt the words begin. */
    val intoPicture = 48.dp

    /** The picture goes slower than the page. */
    const val LAGS = 0.35f
    const val NEARS = 0.04f
    val part = 28.dp
    val gap = 10.dp

    const val COLUMNS = 3
    val tileLeast = 84.dp
    val tile = 104.dp
    val tileV = 12.dp
    val round = 42.dp
    val glyph = 26.dp
    val underGlyph = 6.dp
    val checkIn = 7.dp
    val check = 20.dp
    val checkGlyph = 11.dp

    /** White over the lights at rest. */
    const val CLEAR = 0.16f

    /** What cannot be pressed now. */
    const val NO_ROOM = 0.5f
    val mostH = 9.dp
    val shake = 5.dp

    /** The button and the soft end of the page over it. */
    val footFade = 44.dp
    val footEnd = 16.dp
    val footRoom = 116.dp

    /** The way back at the top, with a little air under it, and how far the page goes until it dissolves there. */
    val headRoom = 56.dp
    val headFade = 28.dp
    val headComes = 48.dp
    const val HEAD_OVER_PICTURE = 0.45f
}
