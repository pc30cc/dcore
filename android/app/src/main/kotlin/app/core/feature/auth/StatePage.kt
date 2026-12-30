package app.core.feature.auth

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.profile.OwnPhotoImage
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.OwnPhoto
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppSnackbar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.IconTile
import app.core.ui.components.PersonSilhouette
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SkeletonDisc
import app.core.ui.components.SkeletonLine
import app.core.ui.components.SkeletonTile
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.evenLines
import app.core.ui.components.rowLine
import app.core.ui.components.skeleton
import app.core.ui.components.spotHeight
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Tint

/**
 * The page of an account, or an app, that cannot simply go on: a profile
 * being looked at, a closed account, one on its way out, the service down.
 * A [picture] over a breath of its own colour ([wash]), the title and one
 * line in the middle ([body] null: not known yet, its place shimmers), what
 * there is to know under them, the one way on ([action]) docked at the
 * bottom, and signing out and deleting ([leaving]) quiet under it. While the
 * person writes, [leaving] makes room for the keyboard. A page with little
 * to say stands in the [middle] of its room. A [liveTitle] is a polite live
 * region: a decision that arrives while the page is open is announced.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun StatePage(
    title: String,
    body: String?,
    picture: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    wash: Tint = AppTheme.template.tints.violet,
    middle: Boolean = false,
    liveTitle: Boolean = false,
    onBack: (() -> Unit)? = null,
    snackbar: SnackbarHostState? = null,
    action: (@Composable ColumnScope.() -> Unit)? = null,
    leaving: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit = {},
) {
    val t = AppTheme.template
    val scroll = rememberScrollState()
    val typing = WindowInsets.isImeVisible
    val docked = action != null || (leaving != null && !typing)
    TopForNews(title, scroll)
    Box(
        modifier
            .fillMaxSize()
            .background(t.colors.bg)
            .drawBehind {
                drawRect(Brush.radialGradient(listOf(wash.fill, wash.fill.copy(alpha = 0f)), center = Offset(size.width / 2f, 0f), radius = size.width))
            },
    ) {
        Column(Modifier.fillMaxSize().authTopInsets().authSideInsets()) {
            if (onBack != null) {
                Row(Modifier.fillMaxWidth().height(PageLayout.topRow).padding(start = PageLayout.backInset), verticalAlignment = Alignment.CenterVertically) {
                    AppIconButton(AppIcons.Back, brandString(R.string.ui_back), onBack)
                }
            }
            Box(Modifier.weight(1f).fillMaxWidth().then(if (docked) Modifier else Modifier.authBottomInsets())) {
                Column(
                    Modifier
                        .fillMaxSize()
                        .palingAtTop(scroll)
                        .verticalScroll(scroll)
                        .padding(horizontal = Space.gutter)
                        .padding(top = if (onBack != null) 0.dp else StatePageLayout.top, bottom = PageLayout.contentBottom),
                    verticalArrangement = if (middle) Arrangement.Center else Arrangement.Top,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    picture()
                    Text(
                        title,
                        style = t.type.h1.evenLines(),
                        color = t.colors.text,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(top = StatePageLayout.underPicture).widthIn(max = StatePageLayout.words).semantics {
                            heading()
                            if (liveTitle) liveRegion = LiveRegionMode.Polite
                        },
                    )
                    if (body != null) {
                        Text(
                            body,
                            style = t.type.body.evenLines(),
                            color = t.colors.text2,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(top = StatePageLayout.underTitle).widthIn(max = StatePageLayout.line),
                        )
                    } else {
                        Box(Modifier.padding(top = StatePageLayout.underTitle + StatePageLayout.waitPad).size(StatePageLayout.waitWidth, StatePageLayout.waitHeight).skeleton(CircleShape))
                    }
                    content()
                }
                if (docked && scroll.canScrollForward) {
                    Box(
                        Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            .height(PageLayout.fadeBand)
                            .background(Brush.verticalGradient(listOf(t.colors.bg.copy(alpha = 0f), t.colors.bg))),
                    )
                }
                if (snackbar != null) {
                    SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(horizontal = Space.gutter, vertical = StatePageLayout.overDock)) { data ->
                        // As wide as its words: right over the main button a whole bar would look like a second one.
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { AppSnackbar(data.visuals.message, Modifier.width(IntrinsicSize.Max)) }
                    }
                }
            }
            if (docked) {
                Column(
                    Modifier.fillMaxWidth().padding(horizontal = Space.gutter).authDock(if (leaving != null) StatePageLayout.dockUnderLinks else PageLayout.dockBottom),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    action?.invoke(this)
                    if (leaving != null && !typing) {
                        if (action != null) Gap(StatePageLayout.overLeaving)
                        leaving()
                    }
                }
            }
        }
    }
}

/** Back to the page's top when what it says ([title]) has changed: a decision that arrives is said there. */
@Composable
private fun TopForNews(title: String, scroll: ScrollState) {
    val still = LocalReducedMotion.current
    var said by rememberSaveable { mutableStateOf(title) }
    LaunchedEffect(title) {
        if (title == said) return@LaunchedEffect
        said = title
        if (still) scroll.scrollTo(0) else scroll.animateScrollTo(0)
    }
}

/** What scrolls out at the top pales over its last few dp instead of being cut there: the page's own light stays behind it. */
private fun Modifier.palingAtTop(scroll: ScrollState): Modifier = this
    .graphicsLayer { compositingStrategy = if (scroll.value > 0) CompositingStrategy.Offscreen else CompositingStrategy.Auto }
    .drawWithContent {
        drawContent()
        val band = StatePageLayout.pale.toPx()
        val gone = (scroll.value / band).coerceIn(0f, 1f)
        if (gone > 0f) {
            drawRect(
                Brush.verticalGradient(0f to Color.Black.copy(alpha = 1f - gone), 1f to Color.Black, endY = band),
                size = Size(size.width, band),
                blendMode = BlendMode.DstIn,
            )
        }
    }

/** Signing out and deleting the account at the bottom of a page: there for whoever looks, quieter than everything over them. */
@Composable
internal fun LeavingRow(onSignOut: (() -> Unit)?, onDelete: (() -> Unit)?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        if (onSignOut != null) TextAction(brandString(R.string.action_sign_out), onSignOut, kind = TextActionKind.Neutral, style = t.type.labelSm)
        if (onSignOut != null && onDelete != null) Box(Modifier.size(StatePageLayout.dot).background(t.colors.lineStrong, CircleShape))
        if (onDelete != null) TextAction(brandString(R.string.settings_delete), onDelete, kind = TextActionKind.Neutral, style = t.type.labelSm)
    }
}

/**
 * The reader's own photo in a ring, with a [badge] on the ring's edge that
 * says what is going on. While the team is looking ([turning]) a light runs
 * round the ring, slowly; once they answered the ring stands still in the
 * badge's colour. It stands still with reduced motion too.
 */
@Composable
internal fun StatePortrait(photo: OwnPhoto?, badge: ImageVector, badgeTint: Tint, turning: Boolean, modifier: Modifier = Modifier, size: Dp = spotHeight()) {
    val t = AppTheme.template
    val turn = if (turning && !LocalReducedMotion.current) {
        rememberInfiniteTransition(label = "ring").animateFloat(0f, 360f, infiniteRepeatable(tween(TURN_MS, easing = LinearEasing), RepeatMode.Restart), label = "turn")
    } else {
        null
    }
    // The light round the photo is in the page's mood: the app's own while the team looks, the answer's once there is one.
    val glow = if (turning) t.colors.primary else badgeTint.ink
    Box(
        modifier
            .size(size)
            .clearAndSetSemantics {}
            .ringLight(glow, t.colors.bg),
        contentAlignment = Alignment.Center,
    ) {
        val line = StatePageLayout.ring
        Box(
            Modifier
                .fillMaxSize()
                .graphicsLayer { rotationZ = turn?.value ?: 0f }
                .drawBehind {
                    val stroke = line.toPx()
                    val corner = Offset(stroke / 2f, stroke / 2f)
                    val box = Size(this.size.width - stroke, this.size.height - stroke)
                    if (!turning) {
                        drawArc(badgeTint.ink.copy(alpha = 0.75f), 0f, 360f, false, corner, box, style = Stroke(stroke))
                        return@drawBehind
                    }
                    drawArc(t.colors.surface3, 0f, 360f, false, corner, box, style = Stroke(stroke))
                    // A light with a tail: it fades in along the arc and ends in a round head.
                    drawArc(
                        Brush.sweepGradient(
                            TAIL / 360f to t.colors.primary.copy(alpha = 0f),
                            0.42f to t.colors.primary,
                            HEAD / 360f to t.tints.rose.ink,
                            center = center,
                        ),
                        TAIL,
                        HEAD - TAIL,
                        false,
                        corner,
                        box,
                        style = Stroke(stroke, cap = StrokeCap.Round),
                    )
                },
        )
        val inside = size - (line + StatePageLayout.ringGap) * 2
        Box(Modifier.size(inside).clip(CircleShape).background(t.colors.photoPlaceholder), contentAlignment = Alignment.Center) {
            if (photo != null) OwnPhotoImage(photo, Modifier.fillMaxSize(), alignment = AvatarFocus) else PersonSilhouette(inside)
        }
        RingBadge(badge, badgeTint, middle = (size - line) / 2)
    }
}

/** The soft light round a ring, in the page's mood ([glow]), and the page's own [ground] inside it. */
private fun Modifier.ringLight(glow: Color, ground: Color): Modifier = drawBehind {
    // As far as the page's own room over the picture, or the scroll would cut it.
    val edge = size.minDimension / 2f
    val reach = edge + StatePageLayout.top.toPx()
    drawCircle(Brush.radialGradient(edge / reach to glow.copy(alpha = 0.2f), 1f to glow.copy(alpha = 0f), center = center, radius = reach), reach)
    drawCircle(ground, edge)
}

/** What is going on, in one mark on the edge of a ring of the radius [middle], at its lower end corner. */
@Composable
private fun RingBadge(icon: ImageVector, tint: Tint, middle: Dp) {
    Box(
        Modifier
            .offset(x = middle * DIAGONAL, y = middle * DIAGONAL)
            .size(StatePageLayout.badge)
            .background(AppTheme.template.colors.bg, CircleShape)
            .padding(StatePageLayout.badgeEdge)
            .background(tint.fill, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(StatePageLayout.badgeIcon))
    }
}

/**
 * How many [days] are left of [of], as a ring that has run out as far as
 * they have, the number in its middle over the words that go with it («روز
 * مونده») and a heart on its edge: everything is still there. TalkBack hears
 * the two as one.
 */
@Composable
internal fun DaysRing(days: Int, of: Int, modifier: Modifier = Modifier, size: Dp = spotHeight()) {
    val t = AppTheme.template
    val language = screenLanguage()
    val number = Numerals.format(days, language)
    val words = brandPlural(R.plurals.restore_days_left, days, number)
    val share = (days.toFloat() / of.coerceAtLeast(1)).coerceIn(0f, 1f)
    val still = LocalReducedMotion.current
    val shown = remember { Animatable(if (still) share else 0f) }
    LaunchedEffect(share, still) { if (still) shown.snapTo(share) else shown.animateTo(share, tween(Motion.CELEBRATE_MS, easing = Motion.EmphasizedDecelerate)) }
    val colours = listOf(t.colors.primary, t.tints.rose.ink)
    Box(
        modifier
            .size(size)
            .clearAndSetSemantics { contentDescription = words }
            .ringLight(t.colors.primary, t.colors.bg)
            .drawBehind {
                val stroke = StatePageLayout.days.toPx()
                val corner = Offset(stroke / 2f, stroke / 2f)
                val box = Size(this.size.width - stroke, this.size.height - stroke)
                drawArc(t.colors.surface3, 0f, 360f, false, corner, box, style = Stroke(stroke))
                val turn = if (layoutDirection == LayoutDirection.Rtl) -360f else 360f
                drawArc(Brush.linearGradient(colours), -90f, turn * shown.value, false, corner, box, style = Stroke(stroke, cap = StrokeCap.Round))
            },
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(number, style = t.type.display, color = t.colors.text, maxLines = 1)
            Text(words.replace(number, "").trim(), style = t.type.labelSm, color = t.colors.text2, maxLines = 1)
        }
        RingBadge(AppIcons.Heart, t.tints.rose, middle = (size - StatePageLayout.days) / 2)
    }
}

/** Where a step stands: behind the person, happening now, or still to come. */
internal enum class StepStands { Done, Now, Next }

/** One of the things that happen, in order: what it is, a line about it, where it [stands]; or, with its own [tint], simply what comes when. */
internal class StateStep(val icon: ImageVector, val title: String, val line: String? = null, val stands: StepStands = StepStands.Next, val tint: Tint? = null)

/**
 * What happens, in order, on a card: each step's mark on one line that runs
 * through them, green as far as it has come. The one happening [StepStands.Now]
 * is lit, its mark breathing (still with reduced motion).
 */
@Composable
internal fun StepsCard(steps: List<StateStep>, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(AppTheme.template.radii.card)
    Column(modifier.fillMaxWidth().templateCard(shape).clip(shape).padding(StatePageLayout.stepsPad)) {
        steps.forEachIndexed { i, step -> StepRow(step, after = steps.getOrNull(i - 1), last = i == steps.lastIndex) }
    }
}

/** The card of [StepsCard] before it is known what is on it: three marks, and their words as shapes. */
@Composable
internal fun WaitingSteps(modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth().templateCard(RoundedCornerShape(AppTheme.template.radii.card)).padding(StatePageLayout.stepsPad)) {
        repeat(3) {
            Row(
                Modifier.padding(horizontal = StatePageLayout.stepSide, vertical = StatePageLayout.stepTop),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.md),
            ) {
                SkeletonDisc(StatePageLayout.mark)
                WaitingWords(StatePageLayout.stepWait, StatePageLayout.stepLineWait)
            }
        }
    }
}

/** A group of [FactRow]s before it is read. */
@Composable
internal fun WaitingFacts(modifier: Modifier = Modifier) {
    SettingsGroup(modifier) {
        repeat(2) {
            Row(
                Modifier.padding(vertical = StatePageLayout.factPad),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.md),
            ) {
                SkeletonTile(StatePageLayout.factIcon)
                WaitingWords(StatePageLayout.factLabelWait, StatePageLayout.stepWait)
            }
        }
    }
}

/** Two lines of words that are not here yet. */
@Composable
private fun WaitingWords(first: Dp, second: Dp) {
    Column(verticalArrangement = Arrangement.spacedBy(StatePageLayout.wordsGapWait)) {
        SkeletonLine(first)
        SkeletonLine(second, height = StatePageLayout.smallWait)
    }
}

@Composable
private fun StepRow(step: StateStep, after: StateStep?, last: Boolean) {
    val t = AppTheme.template
    val now = step.stands == StepStands.Now
    val stands = when {
        step.tint != null -> null
        step.stands == StepStands.Done -> brandString(R.string.state_step_done)
        now -> brandString(R.string.state_step_now)
        else -> brandString(R.string.state_step_next)
    }
    val done = t.tints.mint.ink.copy(alpha = 0.55f)
    Row(
        Modifier
            .fillMaxWidth()
            .then(if (now) Modifier.background(t.colors.primaryTint, RoundedCornerShape(t.radii.md)) else Modifier)
            .drawBehind {
                val at = (StatePageLayout.stepSide + StatePageLayout.mark / 2).toPx()
                val x = if (layoutDirection == LayoutDirection.Rtl) size.width - at else at
                val middle = (StatePageLayout.stepTop + StatePageLayout.mark / 2).toPx()
                val line = StatePageLayout.thread.toPx()
                if (after != null) drawLine(if (after.stands == StepStands.Done) done else t.colors.lineStrong, Offset(x, 0f), Offset(x, middle), line)
                if (!last) drawLine(if (step.stands == StepStands.Done) done else t.colors.lineStrong, Offset(x, middle), Offset(x, size.height), line)
            }
            .padding(horizontal = StatePageLayout.stepSide, vertical = StatePageLayout.stepTop)
            .semantics(mergeDescendants = true) { if (stands != null) stateDescription = stands },
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        StepMark(step)
        Column(Modifier.weight(1f).heightIn(min = StatePageLayout.mark), verticalArrangement = Arrangement.Center) {
            Text(
                step.title,
                style = t.type.bodyStrong.evenLines(),
                color = if (step.stands == StepStands.Next && step.tint == null) t.colors.text2 else t.colors.text,
            )
            if (step.line != null) {
                Text(step.line, style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.padding(top = StatePageLayout.stepLine))
            }
        }
    }
}

@Composable
private fun StepMark(step: StateStep) {
    val t = AppTheme.template
    val now = step.stands == StepStands.Now
    val breath = if (now && !LocalReducedMotion.current) {
        rememberInfiniteTransition(label = "now").animateFloat(0f, 1f, infiniteRepeatable(tween(BREATH_MS, easing = Motion.Standard), RepeatMode.Restart), label = "breath")
    } else {
        null
    }
    val light = t.colors.primary
    val fill = when {
        step.tint != null -> Modifier.background(t.colors.surface1, CircleShape).background(step.tint.fill, CircleShape)
        step.stands == StepStands.Done -> Modifier.background(t.colors.surface1, CircleShape).background(t.tints.mint.fill, CircleShape)
        now -> Modifier.background(t.paints.switchOn, CircleShape)
        else -> Modifier.background(t.colors.surface3, CircleShape)
    }
    Box(
        Modifier
            .size(StatePageLayout.mark)
            .drawBehind {
                val at = breath?.value ?: return@drawBehind
                drawCircle(light.copy(alpha = 0.28f * (1f - at)), size.minDimension / 2f * (1f + 0.6f * at))
            }
            .then(fill),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            if (step.stands == StepStands.Done) AppIcons.CheckBold else step.icon,
            contentDescription = null,
            tint = when {
                step.tint != null -> step.tint.ink
                step.stands == StepStands.Done -> t.tints.mint.ink
                now -> Color.White
                else -> t.colors.text3
            },
            modifier = Modifier.size(StatePageLayout.markIcon),
        )
    }
}

/** What the team wrote, or the reason it gave: [label] over the words themselves, on a card of its own soft colour. */
@Composable
internal fun TeamNote(label: String, words: String, icon: ImageVector, tint: Tint, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(
        modifier
            .fillMaxWidth()
            .background(tint.fill, RoundedCornerShape(t.radii.card))
            .padding(Space.lg)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.padding(top = StatePageLayout.noteIconTop).size(StatePageLayout.noteIcon))
        Column(Modifier.weight(1f)) {
            Text(label, style = t.type.section, color = tint.ink)
            if (words.isNotBlank()) Text(words, style = t.type.body.evenLines(), color = t.colors.text, modifier = Modifier.padding(top = StatePageLayout.noteGap))
        }
    }
}

/** One fact in a group: its icon, its [label] (`--type-section`, `--text-3`) over its [value] (`--type-body-strong`). */
@Composable
internal fun FactRow(icon: ImageVector, tint: Tint, label: String, value: String, divider: Boolean) {
    val t = AppTheme.template
    Row(
        Modifier
            .fillMaxWidth()
            .then(if (divider) Modifier.rowLine(t.colors.line, StatePageLayout.factIcon + Space.md) else Modifier)
            .padding(vertical = StatePageLayout.factPad)
            .semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        IconTile(icon, tint, size = StatePageLayout.factIcon)
        Column(Modifier.weight(1f)) {
            Text(label, style = t.type.section, color = t.colors.text3)
            Text(value, style = t.type.bodyStrong.evenLines(), color = t.colors.text, modifier = Modifier.padding(top = StatePageLayout.noteGap))
        }
    }
}

/** The pages' layout on the design's phone (dp). */
internal object StatePageLayout {
    /** How far the content pales as it leaves at the top. */
    val pale = 28.dp
    /** Under the status bar, where there is no back button. */
    val top = 28.dp
    val underPicture = 20.dp
    val underTitle = 8.dp
    val words = 340.dp
    val line = 320.dp
    val waitPad = 4.dp
    val waitWidth = 220.dp
    val waitHeight = 14.dp
    val overLeaving = 4.dp

    /** Between what the page says for a moment and the button under it. */
    val overDock = 12.dp

    /** The links' own 48 dp already leave room under the words. */
    val dockUnderLinks = 14.dp
    val dot = 3.dp

    val ring = 4.dp
    val ringGap = 5.dp
    val badge = 42.dp
    val badgeEdge = 3.dp
    val badgeIcon = 20.dp
    val days = 7.dp

    /** What stands under the words: a card, and what follows it. */
    val overCard = 24.dp
    val betweenCards = 12.dp

    val stepsPad = 6.dp
    val stepSide = 10.dp
    val stepTop = 11.dp
    val stepLine = 1.dp
    val mark = 34.dp
    val markIcon = 18.dp
    val thread = 2.dp

    val noteIcon = 22.dp
    val noteIconTop = 1.dp
    val noteGap = 2.dp
    val factIcon = 36.dp
    val factPad = 12.dp

    /** The shapes of a card that is not here yet. */
    val stepWait = 132.dp
    val stepLineWait = 188.dp
    val factLabelWait = 64.dp
    val wordsGapWait = 8.dp
    val smallWait = 12.dp
}

/** Where on the ring the light's tail begins and its head ends, in degrees. */
private const val TAIL = 24f
private const val HEAD = 300f
private const val TURN_MS = 6_400
private const val BREATH_MS = 1_900

/** How far along each axis a point at 45° on a circle lies, as a share of its radius. */
private const val DIAGONAL = 0.7071f
