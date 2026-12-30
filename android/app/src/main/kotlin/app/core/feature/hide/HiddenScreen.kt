package app.core.feature.hide

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.brand.LocalMarket
import app.core.feature.auth.defaultCountry
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.settings.PageIcons
import app.core.feature.support.PageNote
import app.core.feature.support.SupportLayout
import app.core.feature.support.pageWash
import app.core.i18n.Numerals
import app.core.i18n.brandPlural
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.HiddenContactsConfig
import app.core.ui.LocalIoDispatcher
import app.core.ui.components.AppBarTitle
import app.core.ui.components.AppDialog
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppMenu
import app.core.ui.components.AppMenuItem
import app.core.ui.components.AppSnackbar
import app.core.ui.components.IconTile
import app.core.ui.components.LocalRowReach
import app.core.ui.components.PushedAppBar
import app.core.ui.components.QuietAction
import app.core.ui.components.SectionLabel
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SkeletonSwap
import app.core.ui.components.Unfolding
import app.core.ui.components.evenLines
import app.core.ui.components.pressScale
import app.core.ui.components.reaching
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate

/** Settings → Privacy and safety → «پنهان از آشناها». */
@Composable
fun HiddenRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val model = rememberHideModel()
    val list by model.list.collectAsStateWithLifecycle()
    val form by model.form.collectAsStateWithLifecycle()
    // Not known yet is not switched off.
    val config = graph.config.config.collectAsStateWithLifecycle().value?.hiddenContacts ?: HiddenContactsConfig(enabled = true)
    // Switched off there is nothing to ask for: the page says so and is left.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { if (config.enabled) model.open() }
    HiddenScreen(
        list = list,
        form = form,
        config = config,
        steps = model,
        onContacts = rememberContactPick(onPicked = model::picked, onMissing = model::missing),
        onBack = onBack,
    )
}

/** The page's model, with this phone's contacts behind it: the page's in Settings, and the offer's in sign-up. */
@Composable
internal fun rememberHideModel(): HideModel {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val language = screenLanguage()
    val io = LocalIoDispatcher.current
    val oneCountry = LocalMarket.current.only != null
    return viewModel(key = "hide") {
        val contacts = context.applicationContext.contentResolver
        HideModel(graph.hiddenPeople, defaultCountry(context, language), oneCountry) { contacts.pickedNumber(it, io) }
    }
}

/**
 * The page: what it does, in one sentence; the two ways to put somebody on
 * the list, right under it; what it cannot do, said before anybody relies on
 * it; and the list. Everything over the list is there at once, whatever the
 * connection does. What there is to know besides waits folded at the end.
 */
@Composable
internal fun HiddenScreen(
    list: HiddenList,
    form: HideForm,
    config: HiddenContactsConfig,
    steps: HideSteps,
    onContacts: () -> Unit,
    onBack: () -> Unit,
    now: Instant = rememberMinuteNow(),
    today: LocalDate = rememberToday(now),
) {
    SecureWindow()
    val t = AppTheme.template
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    val said = remember { SnackbarHostState() }
    val pause = list.pause?.takeIf { it.until.isAfter(now) }
    val done = brandString(R.string.hide_done)
    val there = brandString(R.string.hide_there)
    val another = brandString(R.string.hide_another)
    // «یکی دیگه» goes the way the last one came.
    var written by rememberSaveable { mutableStateOf(false) }
    val contacts = {
        written = false
        onContacts()
    }
    val write = {
        written = true
        steps.write()
    }
    var askingAll by rememberSaveable { mutableStateOf(false) }

    Box(Modifier.fillMaxSize().background(t.colors.bg).pageWash(t.tints.violet).testTag(HIDDEN_SCREEN_TAG)) {
        Column(Modifier.fillMaxSize()) {
            PushedAppBar(
                onBack = onBack,
                clear = true,
                under = { scroll.value > 0 },
                actions = { if (list.people.orEmpty().size > 1) MoreMenu { askingAll = true } },
            ) { AppBarTitle(brandString(R.string.hide_title)) }
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(scroll)
                    .navigationBarsPadding()
                    .padding(start = Space.gutter, end = Space.gutter, top = HideLayout.top, bottom = HideLayout.bottom),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Head(list.rows.size.takeIf { list.people != null })
                Room(list, config, pause, now, Modifier.padding(top = HideLayout.overWays))
                Ways(contacts, write, enabled = pause == null)
                Text(
                    brandString(R.string.hide_limit),
                    style = t.type.bodySm.evenLines(),
                    color = t.colors.text3,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(top = HideLayout.underWays).widthIn(max = HideLayout.words),
                )
                People(list, rowsDrawn(scroll, list.rows.size), steps, today, Modifier.padding(top = HideLayout.section))
                GoodToKnow(Modifier.padding(top = HideLayout.section))
            }
        }
        SnackbarHost(said, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(horizontal = Space.gutter, vertical = Space.lg)) { data ->
            AppSnackbar(data.visuals.message, action = data.visuals.actionLabel, onAction = data::performAction)
        }
    }

    if (form.open) WriteSheet(form, pause, now, steps)
    // A good word is about the last one only: it goes once something else is asked for, and with the next already on its way it is not said at all.
    LaunchedEffect(list.last) { said.currentSnackbarData?.dismiss() }
    HideWords(
        list = list,
        form = form,
        off = !config.enabled,
        now = now,
        steps = steps,
        onOff = onBack,
        onGood = { word ->
            if (word.about == list.last) {
                scope.launch {
                    said.currentSnackbarData?.dismiss()
                    val more = said.showSnackbar(if (word is HideWord.There) there else done, another, duration = SnackbarDuration.Long)
                    if (more == SnackbarResult.ActionPerformed) if (written) write() else contacts()
                }
            }
        },
    )
    if (askingAll) {
        AppDialog(
            title = brandString(R.string.hide_ask_all),
            body = brandString(R.string.hide_ask_all_body),
            confirm = brandString(R.string.hide_ask_all_yes),
            onConfirm = {
                askingAll = false
                steps.unhideAll()
            },
            dismiss = brandString(R.string.hide_ask_all_no),
            onDismiss = { askingAll = false },
            destructive = false,
        )
    }
}

/** The bar's «…»: what can be done with the whole list. */
@Composable
private fun MoreMenu(onAll: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        AppIconButton(AppIcons.More, brandString(R.string.action_more), { open = true })
        AppMenu(open, onDismissRequest = { open = false }) {
            AppMenuItem(brandString(R.string.hide_remove_all), icon = AppIcons.Trash) {
                open = false
                onAll()
            }
        }
    }
}

/** Somebody behind a curtain, and what that means. */
@Composable
private fun Head(hidden: Int?) {
    val t = AppTheme.template
    val window = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
    HideArt(if (window < HideLayout.short) HideLayout.artSmall else HideLayout.art, hidden = hidden)
    Text(
        brandString(R.string.hide_hero),
        style = t.type.h1.evenLines(),
        color = t.colors.text,
        textAlign = TextAlign.Center,
        modifier = Modifier.padding(top = HideLayout.underArt).widthIn(max = HideLayout.words).semantics { heading() },
    )
    Text(
        brandString(R.string.hide_hero_line),
        style = t.type.body.evenLines(),
        color = t.colors.text2,
        textAlign = TextAlign.Center,
        modifier = Modifier.padding(top = HideLayout.underTitle).widthIn(max = HideLayout.words),
    )
}

/** The two ways to put somebody on the list: side by side, or one under the other where the letters are large. */
@Composable
private fun Ways(onContacts: () -> Unit, onWrite: () -> Unit, enabled: Boolean, modifier: Modifier = Modifier) {
    val tints = AppTheme.template.tints
    val contacts = brandString(R.string.hide_contacts)
    val write = brandString(R.string.hide_write)
    if (LocalDensity.current.fontScale < LARGE_TEXT) {
        Row(modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(Space.md)) {
            Way(HideIcons.Contacts, tints.violet, contacts, brandString(R.string.hide_contacts_line), enabled, Modifier.weight(1f).fillMaxHeight(), onClick = onContacts)
            Way(HideIcons.Keys, tints.sky, write, brandString(R.string.hide_write_line), enabled, Modifier.weight(1f).fillMaxHeight(), onClick = onWrite)
        }
    } else {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Space.md)) {
            Way(HideIcons.Contacts, tints.violet, contacts, brandString(R.string.hide_contacts_line), enabled, flat = true, onClick = onContacts)
            Way(HideIcons.Keys, tints.sky, write, brandString(R.string.hide_write_line), enabled, flat = true, onClick = onWrite)
        }
    }
}

/** One of them, as a card to press: its icon over its words, or before them where it lies [flat]. */
@Composable
private fun Way(icon: ImageVector, tint: Tint, title: String, line: String, enabled: Boolean, modifier: Modifier = Modifier, flat: Boolean = false, onClick: () -> Unit) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    val haptics = rememberHaptics()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    val press = modifier
        .graphicsLayer {
            scaleX = scale.value
            scaleY = scale.value
        }
        .templateCard(shape)
        .clip(shape)
        .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button) {
            haptics(Touch.Tap)
            onClick()
        }
        .alpha(if (enabled) 1f else HideLayout.OFF)
        .padding(HideLayout.wayPad)
    val words: @Composable (Modifier) -> Unit = { m ->
        Column(m, verticalArrangement = Arrangement.spacedBy(Space.xxs)) {
            Text(title, style = t.type.bodyStrong.evenLines(), color = t.colors.text)
            Text(line, style = t.type.bodySm.evenLines(), color = t.colors.text3)
        }
    }
    if (flat) {
        Row(press.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
            IconTile(icon, tint, size = HideLayout.tile)
            words(Modifier.weight(1f))
        }
    } else {
        Column(press, verticalArrangement = Arrangement.spacedBy(Space.md)) {
            IconTile(icon, tint, size = HideLayout.tile)
            words(Modifier)
        }
    }
}

/**
 * How many more there is room for, once that is near, or until when nothing
 * new is taken: over the ways it is about, where it is read before they are
 * tried on the smallest phone too.
 */
@Composable
private fun Room(list: HiddenList, config: HiddenContactsConfig, pause: HidePause?, now: Instant, modifier: Modifier = Modifier) {
    val left = roomLeft(list, config, pause, now)
    // What was last said is said on while it folds away.
    val last = remember { arrayOf(left) }
    if (left != null) last[0] = left
    Box(modifier.fillMaxWidth()) {
        Unfolding(left != null) { last[0]?.let { PageNote(it, AppIcons.Clock, Modifier.padding(bottom = Space.md)) } }
    }
}

/** How much room there is, in words, or null while there is plenty. The server counts: with none left by this count a number may still be tried. */
@Composable
private fun roomLeft(list: HiddenList, config: HiddenContactsConfig, pause: HidePause?, now: Instant): String? {
    if (pause != null) return saidOf(pause, now).line
    if (list.people == null) return null
    val all = config.max - list.rows.size
    val today = list.leftToday(config.perDay, now) - list.coming.size
    val language = screenLanguage()
    return when {
        all <= 0 -> saidOf(HideRefusal.Full, null, now, "").line
        all <= near(HideLayout.NEAR_ALL, config.max) -> brandPlural(R.plurals.hide_left_all, all, Numerals.format(all, language))
        today <= 0 -> saidOf(HidePause(now.nextUtcDay(), HideRefusal.Day), now).line
        today <= near(HideLayout.NEAR_DAY, config.perDay) -> brandPlural(R.plurals.hide_left_today, today, Numerals.format(today, language))
        else -> null
    }
}

/** From how few on it is said how many are left: at most [most], and never from the first one on where only a few are allowed at all. */
private fun near(most: Int, of: Int): Int = (of / 4).coerceIn(1, most)

/** How many of [all] rows are drawn. A long list grows while it is read down to its end: the page opens at once, however many are on it. */
@Composable
private fun rowsDrawn(scroll: ScrollState, all: Int): Int {
    var drawn by rememberSaveable { mutableIntStateOf(HideLayout.ROWS) }
    LaunchedEffect(scroll, all) {
        // The end itself while less than a screen is left to it, so that it is asked again for as long as it moves away.
        snapshotFlow { scroll.maxValue.takeIf { it - scroll.value < scroll.viewportSize } }.collect { near -> if (near != null && drawn < all) drawn += HideLayout.ROWS }
    }
    return drawn
}

/** The list, or what an empty one says; and, when it could not be read, that, over what this phone remembers of it. */
@Composable
private fun People(list: HiddenList, drawn: Int, steps: HideSteps, today: LocalDate, modifier: Modifier = Modifier) {
    val language = screenLanguage()
    val rows = list.rows
    val waiting = list.people == null && list.unread == null && rows.isEmpty()
    SkeletonSwap(loading = waiting, modifier = modifier.fillMaxWidth(), skeleton = { WaitingRows() }) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(SupportLayout.cardGap)) {
            // Switched off, there is nothing to try again: that is said over the page.
            if (list.unread != null && list.unread != HideRefusal.Off) Unread(list.unread, steps::read)
            if (rows.isNotEmpty() || list.people != null) {
                ListPlace(rows) { shown ->
                    if (shown.isEmpty()) return@ListPlace Nobody()
                    Column {
                        SectionLabel(brandString(R.string.hide_list), Modifier.padding(horizontal = Space.xs).padding(bottom = Space.sm), end = Numerals.format(shown.size, language))
                        HiddenRows(shown.take(drawn), steps, today)
                    }
                }
            }
        }
    }
}

/** The list was not read: why, and once more. */
@Composable
private fun Unread(why: HideRefusal, onRetry: () -> Unit) {
    val t = AppTheme.template
    Row(
        Modifier
            .fillMaxWidth()
            .background(t.colors.surface2, RoundedCornerShape(t.radii.tile))
            .padding(start = Space.lg, end = Space.sm, top = Space.xs, bottom = Space.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        val offline = why == HideRefusal.Offline
        Icon(if (offline) AppIcons.WifiOff else AppIcons.Clock, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(SupportLayout.noteIcon))
        Text(brandString(if (offline) R.string.error_offline else R.string.hide_unread), style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.weight(1f))
        QuietAction(brandString(R.string.action_try_again), onRetry)
    }
}

/** Nobody on the list yet: who it is for, and that it stays between us. */
@Composable
private fun Nobody() {
    val t = AppTheme.template
    Column(
        Modifier
            .fillMaxWidth()
            .templateCard(RoundedCornerShape(t.radii.card))
            .padding(horizontal = Space.xl, vertical = HideLayout.nobodyPad)
            .semantics(mergeDescendants = true) {},
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(-HideLayout.overlap)) {
            for (seen in HideLayout.FADING) HiddenFace(HideLayout.nobody, Modifier.alpha(seen))
        }
        Text(brandString(R.string.hide_empty_title), style = t.type.bodyStrong, color = t.colors.text, textAlign = TextAlign.Center, modifier = Modifier.padding(top = Space.md))
        Text(
            brandString(R.string.hide_empty_body),
            style = t.type.bodySm.evenLines(),
            color = t.colors.text2,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = Space.xs),
        )
    }
}

/** «خوبه بدونی»: what being hidden does and does not mean, folded until somebody wants to know. */
@Composable
private fun GoodToKnow(modifier: Modifier = Modifier) {
    val t = AppTheme.template
    var open by rememberSaveable { mutableStateOf(false) }
    val state = brandString(if (open) R.string.help_expanded else R.string.help_collapsed)
    val still = LocalReducedMotion.current
    val turn = animateFloatAsState(if (open) 180f else 0f, tween(if (still) 0 else Motion.MEDIUM_MS, easing = Motion.Standard), label = "chevron")
    SettingsGroup(modifier) {
        val reach = LocalRowReach.current
        Row(
            Modifier
                .fillMaxWidth()
                .reaching(reach)
                .heightIn(min = HideLayout.know)
                .clickable(role = Role.Button) { open = !open }
                .semantics { stateDescription = state }
                .padding(horizontal = reach, vertical = Space.sm),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            IconTile(PageIcons.Bulb, t.tints.sand)
            Text(brandString(R.string.hide_know), style = t.type.bodyStrong, color = t.colors.text, modifier = Modifier.weight(1f))
            Icon(AppIcons.ChevronDown, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(HideLayout.chevron).graphicsLayer { rotationZ = turn.value })
        }
        Unfolding(open) {
            Column(Modifier.fillMaxWidth().padding(top = Space.xs, bottom = Space.lg), verticalArrangement = Arrangement.spacedBy(HideLayout.facts)) {
                Fact(PageIcons.BellOff, brandString(R.string.hide_know_told))
                Fact(AppIcons.Eye, brandString(R.string.hide_know_you))
                Fact(AppIcons.Chat, brandString(R.string.hide_know_match))
                Fact(AppIcons.Phone, brandString(R.string.hide_know_number))
            }
        }
    }
}

@Composable
private fun Fact(icon: ImageVector, text: String) {
    val t = AppTheme.template
    Row(horizontalArrangement = Arrangement.spacedBy(Space.md)) {
        // Under the middle of the tile the row over them has.
        LineIcon(icon, t.type.bodySm, t.colors.text3, SupportLayout.noteIcon, width = HideLayout.factIcons)
        Text(text, style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.weight(1f))
    }
}

internal const val HIDDEN_SCREEN_TAG = "hide.page"

/** The page's layout on the design's phone (dp). */
private object HideLayout {
    val top = 4.dp
    val bottom = 32.dp
    val section = 24.dp

    /** The picture, and the one on a phone shorter than [short]: the ways and the first row are to be seen at once. */
    val art: Dp = 132.dp
    val artSmall: Dp = 100.dp
    val short = 720.dp
    val underArt = 12.dp
    val underTitle = 6.dp
    val words = 330.dp

    val overWays = 22.dp
    val underWays = 14.dp
    val wayPad = 16.dp
    val tile = 44.dp
    const val OFF = 0.45f

    /** From how few on it is said how many are left. */
    const val NEAR_DAY = 5
    const val NEAR_ALL = 10

    /** The rows a long list begins with, and grows by: more than any screen is high. */
    const val ROWS = 30

    val nobody = 40.dp
    val overlap = 12.dp
    val nobodyPad = 22.dp
    val FADING = listOf(1f, 0.6f, 0.3f)

    val know = 60.dp
    val chevron = 20.dp
    val facts = 14.dp
    val factIcons = 40.dp
}
