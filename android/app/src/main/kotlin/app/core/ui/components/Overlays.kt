package app.core.ui.components

import androidx.activity.compose.BackHandler
import androidx.annotation.StyleRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetState
import androidx.compose.material3.SheetValue
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import app.core.R
import app.core.i18n.brandString
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.insetShadow
import app.core.ui.theme.outerShadow
import app.core.ui.theme.rememberHaptics
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

/** The sheet's 36 × 4 grabber (`--line-strong`). */
@Composable
fun SheetGrabber(modifier: Modifier = Modifier) {
    Box(
        modifier
            .padding(top = 10.dp, bottom = 8.dp)
            .size(36.dp, 4.dp)
            .background(AppTheme.template.colors.lineStrong, CircleShape),
    )
}

/**
 * What a bottom sheet holds: the title (`--type-h2`) with the disc that
 * closes the sheet at its end, at most one short line under it, then
 * [content] (rows), then at most one primary action.
 * The content scrolls when the sheet would be taller than the window (a long
 * catalogue, many chips, large text), paling where it goes on ([SoftScroll]);
 * the title and the action stay in place. Without an action it runs on to
 * the sheet's end, the room under its last row with it: a row cut there says
 * that more follows. [scrollable] false leaves the scrolling to the content
 * itself.
 * [actionLoading] shows the action at work (and keeps it from a second tap).
 */
@Composable
fun SheetBody(
    title: String,
    modifier: Modifier = Modifier,
    body: String? = null,
    action: String? = null,
    onAction: (() -> Unit)? = null,
    actionEnabled: Boolean = true,
    actionLoading: Boolean = false,
    scrollable: Boolean = true,
    content: @Composable ColumnScope.() -> Unit = {},
) {
    val t = AppTheme.template
    val runsOn = scrollable && (action == null || onAction == null)
    Column(modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, bottom = if (runsOn) 0.dp else SHEET_BOTTOM)) {
        SheetTitle(title)
        if (body != null) {
            Text(body, style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.padding(top = SHEET_BODY_TOP))
        }
        Spacer(Modifier.height(SHEET_CONTENT_TOP))
        CompositionLocalProvider(LocalRowReach provides Space.gutter) {
            if (scrollable) {
                SoftScroll(t.colors.surfaceSheet, Modifier.fillMaxWidth().weight(1f, fill = false), reach = Space.gutter) {
                    content()
                    if (runsOn) Spacer(Modifier.height(SHEET_BOTTOM))
                }
            } else {
                content()
            }
        }
        if (action != null && onAction != null) {
            Spacer(Modifier.height(SHEET_ACTION_TOP))
            PrimaryButton(action, onAction, enabled = actionEnabled, loading = actionLoading)
        }
    }
}

/** A sheet's first row: its [title] (`--type-h2`) and, at its end, the disc that closes it. [SheetBody] starts with it, and so does a sheet that is laid out by itself. */
@Composable
fun SheetTitle(title: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(modifier.fillMaxWidth().heightIn(min = Space.minTouch), verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = t.type.h2.evenLines(), color = t.colors.text, modifier = Modifier.weight(1f).semantics { heading() })
        SheetCloseDisc()
    }
}

/** Whether what is composed is in a modal sheet, and whether that sheet may close now; null outside one. */
private val LocalSheetMayClose = compositionLocalOf<Boolean?> { null }

/** The quiet ✕ at the end of a sheet's title; nothing where there is no sheet to close, and still while the sheet holds. */
@Composable
private fun SheetCloseDisc() {
    val may = LocalSheetMayClose.current ?: return
    val t = AppTheme.template
    val close = LocalSheetClose.current
    val label = brandString(R.string.action_close)
    Box(
        Modifier
            // The disc, not its 48 dp target, meets the sheet's edge.
            .offset(x = (Space.minTouch - SHEET_DISC) / 2)
            .size(Space.minTouch)
            .clip(CircleShape)
            .clickable(enabled = may, role = Role.Button) { close {} }
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(SHEET_DISC).background(t.colors.surface2, CircleShape), contentAlignment = Alignment.Center) {
            Icon(AppIcons.Close, contentDescription = null, tint = t.colors.text2, modifier = Modifier.size(SHEET_DISC_ICON))
        }
    }
}

private val SHEET_BOTTOM = 30.dp
private val SHEET_BODY_TOP = 2.dp
private val SHEET_CONTENT_TOP = 8.dp
private val SHEET_ACTION_TOP = 16.dp
private val SHEET_DISC = 34.dp
private val SHEET_DISC_ICON = 16.dp
private val SHEET_SNACKBAR = 12.dp
private val SNACKBAR = 52.dp

/** A choice in a sheet: the radio at the start, the label, a `--line` hairline between rows from where the labels begin (56 dp). */
@Composable
fun SheetChoiceRow(label: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, divider: Boolean = true) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val reach = LocalRowReach.current
    Column(modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .reaching(reach)
                .heightIn(min = Space.listRowMin)
                .selectable(selected = selected, role = Role.RadioButton) {
                    if (!selected) haptics(Touch.Select)
                    onClick()
                }
                .padding(horizontal = reach, vertical = Space.xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(CHOICE_GAP),
        ) {
            AppRadio(selected)
            Text(label, style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.weight(1f))
        }
        if (divider) Spacer(Modifier.fillMaxWidth().height(1.dp).rowLine(t.colors.line, CHOICE_RADIO + CHOICE_GAP))
    }
}

private val CHOICE_RADIO = 24.dp
private val CHOICE_GAP = 14.dp

/**
 * A sheet's surface: `--surface-sheet` with `--r-sheet` top corners and
 * `--sheet-shadow`, its outer layers outside the edge and its inset layer
 * (neon's 1 dp top highlight) inside it. For a sheet drawn in place; the
 * modal one ([AppBottomSheet]) draws the same.
 */
@Composable
fun Modifier.sheetSurface(): Modifier {
    val t = AppTheme.template
    val shape = RoundedCornerShape(topStart = t.radii.sheet, topEnd = t.radii.sheet)
    return outerShadow(shape, t.shadows.sheetShadow).background(t.colors.surfaceSheet, shape).insetShadow(shape, t.shadows.sheetShadow)
}

/**
 * Closes the sheet or dialog this is in with its own motion, then does what
 * it is given. Take a choice through it (`close { onPick(it) }`), never by
 * dropping the sheet from the page: that makes it vanish in one frame. What
 * it is given runs after the sheet's own `onDismissRequest`. Outside a sheet
 * it acts at once.
 */
val LocalSheetClose = staticCompositionLocalOf<(after: () -> Unit) -> Unit> { { it() } }

/**
 * The snackbar of the page a sheet opens over. An open sheet covers it, so
 * it is shown over the sheet's last row as well: what the page says while
 * the sheet is there (a switch in it that could not be saved) is read, and
 * stays on the page when the sheet leaves. Null shows nothing more.
 */
val LocalSheetSnackbar = staticCompositionLocalOf<SnackbarHostState?> { null }

/**
 * A modal bottom sheet in the template's look: `--r-sheet` top corners,
 * `--surface-sheet`, `--sheet-shadow` (outside the sheet and its inset
 * layer inside), the grabber, the `--scrim` behind; drag down to close.
 * The grabber is drawn with the content, under the inset layer, and closes
 * the sheet from TalkBack (its dismiss action). While [dismissible] is
 * false (a save on its way) nothing closes it: not a drag, Back, the scrim
 * or the grabber. What is in it closes it through [LocalSheetClose]; what
 * the page says meanwhile is shown on it ([LocalSheetSnackbar]).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppBottomSheet(
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    dismissible: Boolean = true,
    sheetState: SheetState = rememberHeldSheetState(dismissible),
    content: @Composable ColumnScope.() -> Unit,
) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(topStart = t.radii.sheet, topEnd = t.radii.sheet)
    val scope = rememberCoroutineScope()
    val close = brandString(R.string.action_close)
    val dismissed by rememberUpdatedState(onDismissRequest)
    val leave: (() -> Unit) -> Unit = remember(sheetState, scope) {
        // On its way out it takes nothing more: a second tap would open what was chosen twice.
        var leaving = false
        leave@{ after ->
            if (leaving) return@leave
            leaving = true
            scope.launch { sheetState.hide() }.invokeOnCompletion {
                leaving = false
                dismissed()
                after()
            }
        }
    }
    // The sheet's own position (it rides an inner layout of the sheet): the shadow follows it.
    val at = { IntOffset(0, runCatching { sheetState.requireOffset() }.getOrDefault(0f).roundToInt()) }
    ModalBottomSheet(
        onDismissRequest = onDismissRequest,
        // The outer layers, outside the sheet's own clip. The modifier is laid out where the sheet starts
        // before it is moved into place, so the shadow is moved with it and the sheet moved back.
        modifier = modifier
            .offset { at() }
            .outerShadow(shape, t.shadows.sheetShadow)
            .offset { -at() },
        sheetState = sheetState,
        shape = shape,
        containerColor = t.colors.surfaceSheet,
        contentColor = t.colors.text,
        scrimColor = t.colors.scrim,
        tonalElevation = 0.dp,
        dragHandle = null,
    ) {
        // The sheet's own Back asks its state for nothing (material3 1.4.0): it would take the sheet away under a save.
        BackHandler(enabled = !dismissible) {}
        Box {
            Column(Modifier.fillMaxWidth().insetShadow(shape, t.shadows.sheetShadow).navigationBarsPadding()) {
                SheetGrabber(
                    Modifier
                        .align(Alignment.CenterHorizontally)
                        .semantics {
                            contentDescription = close
                            if (dismissible) {
                                dismiss {
                                    scope.launch { sheetState.hide() }.invokeOnCompletion { if (!sheetState.isVisible) onDismissRequest() }
                                    true
                                }
                            }
                        },
                )
                CompositionLocalProvider(LocalSheetClose provides leave, LocalSheetMayClose provides dismissible) { content() }
            }
            LocalSheetSnackbar.current?.let { said ->
                SnackbarHost(said, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(horizontal = Space.gutter, vertical = SHEET_SNACKBAR)) { data ->
                    AppSnackbar(data.visuals.message)
                }
            }
        }
    }
}

/** A sheet's state that refuses to hide while [dismissible] is false (a drag settles back, Back and the scrim do nothing). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun rememberHeldSheetState(dismissible: Boolean): SheetState {
    val canHide = rememberUpdatedState(dismissible)
    val confirm = remember { { value: SheetValue -> value != SheetValue.Hidden || canHide.value } }
    return rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = confirm)
}

/**
 * A dialog's card (`--surface-dialog`, `--r-dialog`, `--raised-shadow`):
 * the title is a question (`--type-h2`), the body says what happens
 * (`--type-body`, `--text-2`; none when the question says it all), the
 * choices are verbs on buttons ([DialogChoices]), the confirming one first:
 * the template's main button, or red on its own soft red when it is a
 * [destructive] one. A notice has the confirming one only ([dismiss] null;
 * [onDismiss] still closes it from outside). In a window of its own
 * ([scrolls]) the words scroll over the choices where they would not all
 * fit (large text on a small phone).
 */
@Composable
fun DialogCard(
    title: String,
    body: String?,
    confirm: String,
    onConfirm: () -> Unit,
    dismiss: String?,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    destructive: Boolean = true,
    scrolls: Boolean = false,
) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.dialog)
    val scroll = rememberScrollState()
    Column(
        modifier
            .widthIn(max = DialogLayout.most)
            .fillMaxWidth()
            .raised(shape)
            .background(t.colors.surfaceDialog, shape)
            .padding(DialogLayout.pad),
    ) {
        Column(
            if (scrolls) Modifier.weight(1f, fill = false).softEdges(scroll, t.colors.surfaceDialog).verticalScroll(scroll) else Modifier,
            verticalArrangement = Arrangement.spacedBy(Space.sm),
        ) {
            Text(title, style = t.type.h2.evenLines(), color = t.colors.text, modifier = Modifier.semantics { heading() })
            if (body != null) Text(body, style = t.type.body.evenLines(), color = t.colors.text2)
        }
        DialogChoices(Modifier.padding(top = DialogLayout.overChoices)) {
            if (destructive) {
                DialogButton(confirm, SolidColor(t.colors.errorTint), t.colors.error, onConfirm)
            } else {
                DialogButton(confirm, t.paints.primaryFill, t.colors.onPrimary, onConfirm)
            }
            if (dismiss != null) DialogButton(dismiss, SolidColor(if (t.dark) t.colors.surface3 else t.colors.surface2), t.colors.text, onDismiss)
        }
    }
}

/** The choices as wide as each other: side by side while every one fits its half on one line, else one under the other. */
@Composable
private fun DialogChoices(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Layout(content, modifier.fillMaxWidth()) { choices, constraints ->
        val gap = Space.sm.roundToPx()
        val width = constraints.maxWidth
        val share = (width - gap * (choices.size - 1)) / choices.size.coerceAtLeast(1)
        val beside = choices.all { it.maxIntrinsicWidth(Constraints.Infinity) <= share }
        val each = if (beside) share else width
        val placed = choices.map { it.measure(Constraints(minWidth = each, maxWidth = each)) }
        val height = if (beside) placed.maxOfOrNull { it.height } ?: 0 else placed.sumOf { it.height } + gap * (placed.size - 1)
        layout(width, height) {
            var at = 0
            placed.forEach { choice ->
                if (beside) choice.placeRelative(at, 0) else choice.placeRelative(0, at)
                at += (if (beside) choice.width else choice.height) + gap
            }
        }
    }
}

@Composable
private fun DialogButton(text: String, fill: Brush, ink: Color, onClick: () -> Unit) {
    val shape = buttonShape()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Box(
        Modifier
            .heightIn(min = Space.minTouch)
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .clip(shape)
            .background(fill, shape)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .padding(horizontal = Space.lg, vertical = Space.sm),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = AppTheme.template.type.label, color = ink, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

private object DialogLayout {
    val pad = 24.dp
    val overChoices = 22.dp
    val most = 360.dp
    val margin = 28.dp
}

/**
 * [DialogCard] in a window of its own, 28 dp from the sides of a phone and
 * at most 360 dp wide (the platform's own dialog width would leave it
 * nearly touching the edges). It grows into place; a choice acts at once,
 * while the dialog's last picture shrinks away ([DialogMotion]).
 */
@Composable
fun AppDialog(
    title: String,
    body: String?,
    confirm: String,
    onConfirm: () -> Unit,
    dismiss: String?,
    onDismiss: () -> Unit,
    destructive: Boolean = true,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        DialogMotion()
        Box(Modifier.fillMaxWidth().padding(horizontal = DialogLayout.margin, vertical = Space.xl), contentAlignment = Alignment.Center) {
            DialogCard(title, body, confirm, onConfirm, dismiss, onDismiss, destructive = destructive, scrolls = true)
        }
    }
}

/**
 * The window of the [Dialog] this is called in comes and goes with the app's
 * own motion ([style]; a plain fade with reduced motion). The system moves
 * the window's picture, so nothing has to wait for it.
 */
@Composable
fun DialogMotion(@StyleRes style: Int = R.style.Motion_Dialog) {
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window ?: return
    val motion = if (LocalReducedMotion.current) R.style.Motion_Dialog_Calm else style
    // Before the window's first frame, or it would come with the platform's own.
    DisposableEffect(window, motion) {
        window.setWindowAnimations(motion)
        onDispose { }
    }
}

/**
 * A snackbar (52 dp and round at the ends, the same corners where its words
 * take more lines): `--inverse` with `--on-inverse` text and an optional
 * action in `--inverse-action`; no icon. It sits 12 dp above the tab bar; 3
 * s, or 5 s with an action.
 */
@Composable
fun AppSnackbar(
    message: String,
    modifier: Modifier = Modifier,
    action: String? = null,
    onAction: (() -> Unit)? = null,
) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(min(t.radii.button, SNACKBAR / 2))
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = SNACKBAR)
            .raised(shape)
            .background(t.colors.inverse, shape)
            .padding(start = 20.dp, end = if (action == null) 20.dp else 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Two lines as a rule; large letters may take more, and never touch the edges.
        Text(
            message,
            style = t.type.labelSm.evenLines(),
            color = t.colors.onInverse,
            modifier = Modifier.weight(1f).padding(vertical = 8.dp),
            maxLines = 4,
            overflow = TextOverflow.Ellipsis,
        )
        if (action != null && onAction != null) {
            Box(
                Modifier
                    .heightIn(min = 48.dp)
                    .clip(shape)
                    .clickable(role = Role.Button, onClick = onAction)
                    .padding(horizontal = 12.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(action, style = t.type.chipStrong, color = t.colors.inverseAction)
            }
        }
    }
}

/** A short notice on a photo (44 dp, `--r-button`): `--photo-chip-fill`, a hairline, `--on-photo`; an [icon] only for a state («میکروفونت خاموشه»). */
@Composable
fun PhotoToast(
    text: String,
    modifier: Modifier = Modifier,
    backdrop: GlassBackdrop? = null,
    icon: ImageVector? = null,
    /** More than one: the toast grows from its one-line height to fit up to this many lines, then ends in an ellipsis. */
    maxLines: Int = 1,
) {
    val t = AppTheme.template
    val size = if (maxLines > 1) Modifier.heightIn(min = 44.dp) else Modifier.height(44.dp)
    GlassBox(RoundedCornerShape(t.radii.button), GlassStyle.photoChip(), modifier.then(size), backdrop) {
        Row(
            Modifier.padding(horizontal = 16.dp, vertical = if (maxLines > 1) 10.dp else 0.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // A state's own icon only (the call's muted microphone), never decoration.
            if (icon != null) Icon(icon, contentDescription = null, tint = t.colors.onPhoto, modifier = Modifier.size(20.dp))
            Text(
                text,
                style = t.type.labelSm,
                color = t.colors.onPhoto,
                maxLines = maxLines,
                overflow = if (maxLines > 1) TextOverflow.Ellipsis else TextOverflow.Clip,
            )
        }
    }
}

/**
 * An overflow menu (a header's «…», a card's «…») on the template's dialog
 * surface: `--surface-dialog`, `--r-lg` corners, a `--line` hairline and a
 * soft shadow, no tonal tint. Rows are [AppMenuItem]s.
 */
@Composable
fun AppMenu(expanded: Boolean, onDismissRequest: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val t = AppTheme.template
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismissRequest,
        shape = RoundedCornerShape(t.radii.lg),
        containerColor = t.colors.surfaceDialog,
        tonalElevation = 0.dp,
        shadowElevation = MENU_SHADOW,
        border = BorderStroke(1.dp, t.colors.line),
        content = content,
    )
}

/** A row of an [AppMenu]: its [icon] and `--type-body` in `--text`, or both in `--error` for what cannot be undone. */
@Composable
fun AppMenuItem(text: String, danger: Boolean = false, icon: ImageVector? = null, onClick: () -> Unit) {
    val t = AppTheme.template
    val color = if (danger) t.colors.error else t.colors.text
    DropdownMenuItem(
        text = { Text(text, style = t.type.body, color = color) },
        onClick = onClick,
        leadingIcon = icon?.let { { Icon(it, contentDescription = null, tint = if (danger) color else t.colors.text2, modifier = Modifier.size(MENU_ICON)) } },
    )
}

private val MENU_SHADOW = 10.dp
private val MENU_ICON = 22.dp
