package app.core.feature.hide

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.Digits
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.Id
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppDialog
import app.core.ui.components.AppMenu
import app.core.ui.components.AppMenuItem
import app.core.ui.components.AppTextField
import app.core.ui.components.FoldingRows
import app.core.ui.components.LocalRowReach
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SheetBody
import app.core.ui.components.SkeletonDisc
import app.core.ui.components.SkeletonLine
import app.core.ui.components.reaching
import app.core.ui.components.rowLine
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.launch
import java.time.LocalDate
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sign

/**
 * Where the list stands, and with nobody on it what stands in its place: one
 * fades into the other, and what is around them glides along as the room
 * they take changes. [content] draws the [rows] it is given; the last ones
 * stay who they were while they fade.
 */
@Composable
internal fun ListPlace(rows: List<HiddenPerson>, content: @Composable (rows: List<HiddenPerson>) -> Unit) {
    val still = LocalReducedMotion.current
    AnimatedContent(
        targetState = rows.isEmpty(),
        modifier = Modifier.fillMaxWidth(),
        transitionSpec = {
            val fade = tween<Float>(if (still) Motion.REDUCED_MS else Motion.SHORT_MS)
            fadeIn(fade) togetherWith fadeOut(fade) using
                if (still) null else SizeTransform(clip = false) { _, _ -> tween(Motion.MEDIUM_MS, easing = Motion.EmphasizedDecelerate) }
        },
        label = "list",
    ) { nobody ->
        val last = remember { arrayOf(rows) }
        if (rows.isNotEmpty()) last[0] = rows
        content(if (nobody) emptyList() else last[0])
    }
}

/**
 * The people on the list, on one card. A tap on somebody opens what can be
 * done with them, a swipe to either side goes straight to taking them off;
 * both ask first. Whoever is on their way in or out waits, a little paler.
 */
@Composable
internal fun HiddenRows(rows: List<HiddenPerson>, steps: HideSteps, today: LocalDate, modifier: Modifier = Modifier) {
    // Rows by the server's names for them: nothing of a number or a name goes into the saved state.
    var asking by rememberSaveable { mutableStateOf<Id?>(null) }
    var naming by rememberSaveable { mutableStateOf<Id?>(null) }
    SettingsGroup(modifier) {
        FoldingRows(rows, id = { it.key }) { person, first, going ->
            HiddenRow(
                person,
                today = today,
                quiet = going || person.leaving || person.id == null,
                divider = !first,
                onName = { naming = person.id },
                onRemove = { asking = person.id },
            )
        }
    }
    rows.firstOrNull { it.id != null && it.id == asking }?.let { person ->
        AppDialog(
            title = person.called()?.let { brandString(R.string.hide_ask, it) } ?: brandString(R.string.hide_ask_unnamed),
            body = brandString(R.string.hide_ask_body),
            confirm = brandString(R.string.hide_ask_yes),
            onConfirm = {
                asking = null
                person.id?.let(steps::unhide)
            },
            dismiss = brandString(R.string.hide_ask_no),
            onDismiss = { asking = null },
            destructive = false,
        )
    }
    rows.firstOrNull { it.id != null && it.id == naming }?.let { person ->
        NameSheet(person, onSave = { name -> person.id?.let { steps.call(it, name) } }, onDismiss = { naming = null })
    }
}

/** Somebody on the list: what they are called here, the end of their number, and since when. */
@Composable
private fun HiddenRow(person: HiddenPerson, today: LocalDate, quiet: Boolean, divider: Boolean, onName: () -> Unit, onRemove: () -> Unit) {
    val t = AppTheme.template
    val reach = LocalRowReach.current
    val haptics = rememberHaptics()
    var menu by remember { mutableStateOf(false) }
    val rename = brandString(if (person.name == null) R.string.hide_name_add else R.string.hide_name_change)
    val remove = brandString(R.string.hide_remove)
    val called = person.name ?: brandString(R.string.hide_unnamed)
    val shown by animateFloatAsState(if (quiet) QUIET else 1f, tween(Motion.SHORT_MS), label = "row")
    SwipeAway(
        enabled = !quiet,
        word = remove,
        onSwiped = onRemove,
        modifier = Modifier.fillMaxWidth().then(if (divider) Modifier.rowLine(t.colors.line, RowLayout.face + Space.md) else Modifier).reaching(reach),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = RowLayout.row)
                .semantics { if (!quiet) customActions = listOf(CustomAccessibilityAction(remove) { onRemove(); true }, CustomAccessibilityAction(rename) { onName(); true }) }
                .clickable(enabled = !quiet, role = Role.Button, onClickLabel = brandString(R.string.hide_row_more, called)) {
                    haptics(Touch.Tap)
                    menu = true
                }
                .alpha(shown)
                .padding(horizontal = reach, vertical = Space.sm),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            HiddenFace(RowLayout.face)
            Column(Modifier.weight(1f)) {
                Text(
                    called,
                    style = t.type.bodyStrong.copy(textDirection = if (person.name == null) TextDirection.Unspecified else TextDirection.Content),
                    color = t.colors.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                RowLine(person, today)
            }
            Box {
                Icon(AppIcons.More, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(RowLayout.more))
                AppMenu(menu, onDismissRequest = { menu = false }) {
                    AppMenuItem(rename, icon = AppIcons.Pencil) {
                        menu = false
                        onName()
                    }
                    AppMenuItem(remove, icon = AppIcons.Trash) {
                        menu = false
                        onRemove()
                    }
                }
            }
        }
    }
}

/** «•••• ۶۷ · از امروز»; a number on its way says only that, whoever's it is and however long it takes. */
@Composable
private fun RowLine(person: HiddenPerson, today: LocalDate) {
    val t = AppTheme.template
    val style = t.type.bodySm
    if (person.id == null) {
        Text(brandString(R.string.hide_coming), style = style, color = t.colors.text3)
        return
    }
    val since = sinceText(person.since, today)
    val tail = person.tail?.let { Digits.localize(it, screenLanguage()) }
    if (tail == null) {
        Text(since, style = style, color = t.colors.text3)
    } else {
        // Dots are nothing to listen to.
        val spoken = AnnotatedString(brandString(R.string.hide_tail_spoken, ltr(tail)) + "\n" + since)
        Text("${ltr("•••• $tail")} · $since", style = style, color = t.colors.text3, modifier = Modifier.clearAndSetSemantics { text = spoken })
    }
}

/** Who a hidden person is to the app: nobody it could show. A silhouette for every one of them, in the page's colour. */
@Composable
internal fun HiddenFace(size: Dp, modifier: Modifier = Modifier) {
    val tint = AppTheme.template.tints.violet
    Box(modifier.size(size).background(tint.fill, CircleShape), contentAlignment = Alignment.Center) {
        Icon(AppIcons.Person, contentDescription = null, tint = tint.ink, modifier = Modifier.size(size * 0.5f))
    }
}

/**
 * A row that can be pushed to either side. Under it stands [word], in what
 * the row has left free; far enough it is felt, and letting go there says
 * [onSwiped]. The row itself always comes back: it leaves the list when the
 * list says so.
 */
@Composable
private fun SwipeAway(enabled: Boolean, word: String, onSwiped: () -> Unit, modifier: Modifier = Modifier, row: @Composable () -> Unit) {
    val still = LocalReducedMotion.current
    val haptics = rememberHaptics()
    val scope = rememberCoroutineScope()
    val swiped by rememberUpdatedState(onSwiped)
    val at = remember { Animatable(0f) }
    var pulled by remember { mutableFloatStateOf(0f) }
    val far = with(LocalDensity.current) { RowLayout.far.toPx() }
    val enough by remember(far) { derivedStateOf { abs(at.value) >= far } }
    LaunchedEffect(enough) { if (enough) haptics(Touch.Threshold) }
    Box(
        modifier.draggable(
            enabled = enabled,
            orientation = Orientation.Horizontal,
            state = rememberDraggableState { by ->
                pulled += by
                // Past the point where it acts it follows ever less: there is nothing further to find.
                val shown = if (abs(pulled) <= far) pulled else sign(pulled) * (far + (abs(pulled) - far) * FOLLOWS)
                scope.launch { at.snapTo(shown) }
            },
            onDragStarted = { pulled = at.value },
            onDragStopped = {
                if (enough) swiped()
                if (still) at.snapTo(0f) else at.animateTo(0f, Motion.snapBack())
            },
        ),
    ) {
        SwipeGround(word, enough, { at.value }, far)
        // With the finger, whichever way the page is written.
        Box(Modifier.absoluteOffset { IntOffset(at.value.roundToInt(), 0) }) { row() }
    }
}

/** What a pushed row uncovers: a quiet ground, and in the middle of it what letting go will ask about. */
@Composable
private fun BoxScope.SwipeGround(word: String, enough: Boolean, at: () -> Float, far: Float) {
    val t = AppTheme.template
    val tint = t.tints.violet
    val ground = if (enough) tint.fill else t.colors.surface2
    val ink = if (enough) tint.ink else t.colors.text2
    Box(
        Modifier.matchParentSize().drawWithContent {
            val x = at()
            // No further than the row is gone: it has no ground of its own, and what lay under it would show through.
            if (x != 0f) {
                clipRect(left = if (x > 0f) 0f else size.width + x, right = if (x > 0f) x else size.width) {
                    drawRect(ground)
                    this@drawWithContent.drawContent()
                }
            }
        },
    ) {
        for (left in listOf(true, false)) {
            Column(
                Modifier
                    .align(if (left) AbsoluteAlignment.CenterLeft else AbsoluteAlignment.CenterRight)
                    .size(width = RowLayout.far, height = RowLayout.row)
                    .graphicsLayer {
                        val x = at()
                        val covered = (far - abs(x)).coerceAtLeast(0f)
                        translationX = if (left) -covered / 2 else covered / 2
                        alpha = if (x > 0f == left) ((abs(x) / far - 0.4f) / 0.6f).coerceIn(0f, 1f) else 0f
                    }
                    .clearAndSetSemantics {},
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(Space.xxs, Alignment.CenterVertically),
            ) {
                Icon(AppIcons.Trash, contentDescription = null, tint = ink, modifier = Modifier.size(RowLayout.groundIcon))
                Text(word, style = t.type.captionStrong, color = ink, maxLines = 1)
            }
        }
    }
}

/** What the row is called. Only this phone hears of it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NameSheet(person: HiddenPerson, onSave: (String) -> Unit, onDismiss: () -> Unit) {
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        // In memory only, as every name here.
        var name by remember(person.key) { mutableStateOf(person.name.orEmpty()) }
        SheetBody(
            title = brandString(R.string.hide_name_title),
            action = brandString(R.string.edit_save),
            onAction = { close { onSave(name) } },
        ) {
            AppTextField(
                value = name,
                onValueChange = { name = it.take(HiddenPeople.NAME_MOST) },
                placeholder = brandString(R.string.hide_name_field),
                helper = brandString(R.string.hide_sheet_name_line),
                clearable = true,
                modifier = Modifier.padding(top = Space.sm),
            )
        }
    }
}

/** The card before the list is known: three people, as shapes. */
@Composable
internal fun WaitingRows() {
    SettingsGroup {
        repeat(3) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = RowLayout.row),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Space.md),
            ) {
                SkeletonDisc(RowLayout.face)
                Column(verticalArrangement = Arrangement.spacedBy(Space.sm)) {
                    SkeletonLine(RowLayout.waitName)
                    SkeletonLine(RowLayout.waitLine, height = RowLayout.waitSmall)
                }
            }
        }
    }
}

/** A row on its way in or out. */
private const val QUIET = 0.5f

/** How much of the finger's way a row still follows once it has gone far enough. */
private const val FOLLOWS = 0.22f

private object RowLayout {
    val row = 68.dp
    val face = 44.dp
    val more = 22.dp

    /** How far a row is pushed until letting go asks. */
    val far = 92.dp
    val groundIcon = 20.dp

    val waitName = 92.dp
    val waitLine = 132.dp
    val waitSmall = 12.dp
}
