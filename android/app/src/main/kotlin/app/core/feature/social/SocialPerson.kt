package app.core.feature.social

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.core.R
import app.core.feature.card.HeroLayout
import app.core.feature.card.HeroPhoto
import app.core.feature.card.NameAgeLine
import app.core.feature.card.ProfileBar
import app.core.feature.card.ProfileHero
import app.core.feature.card.ProfileWindow
import app.core.feature.card.isolate
import app.core.feature.card.nameAndAge
import app.core.feature.card.rememberNumbers
import app.core.feature.card.rememberProfileDoor
import app.core.feature.card.rememberProfilePhotos
import app.core.feature.card.still
import app.core.feature.likes.InkOnWhite
import app.core.i18n.brandString
import app.core.model.ProfileCard
import app.core.model.SocialCard
import app.core.model.Wire
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppSnackbar
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PhotoInFlight
import app.core.ui.components.Pill
import app.core.ui.components.RowEnd
import app.core.ui.components.SettingsRow
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.pressScale
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DialogBarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space

/** The somebody who is open, over a turn of the phone and the process going away. */
internal val SocialCardSaver: Saver<SocialCard?, String> = Saver(
    save = { card -> card?.let { Wire.json.encodeToString(SocialCard.serializer(), it) } },
    restore = { runCatching { Wire.json.decodeFromString(SocialCard.serializer(), it) }.getOrNull() },
)

/**
 * Somebody of this mode, opened: a window of its own over everything, with
 * their photos as they are turned everywhere in the app, and on them who
 * they are, what they are up for, their line and where they roughly are.
 * One thing to do, a wave; report and block are under «بیشتر». It comes out
 * of the photo it was tapped on and goes back into it.
 */
@Composable
internal fun PersonDialog(
    card: SocialCard,
    labels: Map<Int, String>,
    waved: Boolean,
    /** The page's own notices: this window lies over the page. */
    snackbar: SnackbarHostState,
    onWave: () -> Unit,
    onReport: () -> Unit,
    onBlock: () -> Unit,
    onDismiss: () -> Unit,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        ProfileWindow()
        PersonPage(card, labels, waved, snackbar, onWave, onReport, onBlock, onDismiss)
    }
}

@Composable
internal fun PersonPage(
    card: SocialCard,
    labels: Map<Int, String>,
    waved: Boolean,
    snackbar: SnackbarHostState,
    onWave: () -> Unit,
    onReport: () -> Unit,
    onBlock: () -> Unit,
    onDismiss: () -> Unit,
) {
    val number = rememberNumbers()
    val profile = remember(card) { card.asProfile() }
    val pane = nameAndAge(profile, number)
    val door = rememberProfileDoor(fromCard = false, writing = false, onGone = onDismiss)
    val photos = rememberProfilePhotos(profile, 0) {}
    val glass = rememberGlassBackdrop()
    val scroll = rememberScrollState()
    var more by rememberSaveable { mutableStateOf(false) }
    val density = LocalDensity.current
    val statusTop = maxOf(WindowInsets.statusBars.asPaddingValues().calculateTopPadding(), HeroLayout.statusBar)
    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding() + PersonLayout.bottom
    // The photo under the glass moves with a scroll: no frame of it records a blur.
    LaunchedEffect(scroll, glass) { snapshotFlow { scroll.isScrollInProgress }.collect { glass.held = it } }
    DialogBarIcons(onDark = true)
    BoxWithConstraints(Modifier.fillMaxSize().graphicsLayer { with(door) { screen() } }.drawBehind { drawRect(Color.Black, alpha = PersonLayout.DIM * door.dim) }) {
        val window = Size(constraints.maxWidth.toFloat(), constraints.maxHeight.toFloat())
        var words by remember { mutableIntStateOf(0) }
        // As high as the window, and higher where large letters need more of it than there is: the photo then goes all the way with them.
        val height = maxOf(maxHeight, with(density) { words.toDp() } + statusTop + HeroLayout.chrome + PersonLayout.leastFace)
        val high = with(density) { height.toPx() }
        if (door.flight.flying) {
            PhotoInFlight(door.flight, to = { door.place(Rect(Offset(0f, -scroll.value.toFloat()), Size(window.width, high)), window) }, radius = door.corner) { HeroPhoto(photos.item.still(), it) }
        }
        Box(Modifier.fillMaxSize().graphicsLayer { with(door) { sheet() } }.nestedScroll(door.pulls)) {
            Box(Modifier.fillMaxSize().graphicsLayer { alpha = door.around }.semantics { paneTitle = pane }) {
                Box(Modifier.fillMaxSize().verticalScroll(scroll)) {
                    ProfileHero(
                        card = profile,
                        photos = photos,
                        video = null,
                        number = number,
                        height = height,
                        statusTop = statusTop,
                        backdrop = glass,
                        scrolled = { 0f },
                        hidden = { door.flight.flying },
                        words = { high - words },
                        wordsOn = { 1f },
                        onWords = photos::forward,
                        onLikePhoto = null,
                    )
                    PersonWords(
                        card,
                        labels,
                        glass,
                        Modifier.align(Alignment.BottomStart).onSizeChanged { words = it.height }.padding(bottom = bottom + PersonLayout.wave + PersonLayout.overWave),
                    )
                }
                val melts = scroll.maxValue in 1 until Int.MAX_VALUE
                Box(
                    Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .then(if (melts) Modifier.background(Brush.verticalGradient(0f to Color.Transparent, 0.4f to Color.Black.copy(alpha = 0.7f), 1f to Color.Black.copy(alpha = 0.86f))) else Modifier)
                        .padding(start = Space.gutter, end = Space.gutter, top = PersonLayout.overWave, bottom = bottom),
                ) { WaveCapsule(card, waved, onWave, glass, Modifier.testTag(PERSON_WAVE_TAG)) }
                ProfileBar(
                    statusTop = statusTop,
                    bar = { 0f },
                    photoGlass = glass,
                    pageGlass = null,
                    onClose = door::leave,
                    onMore = { more = true },
                    modifier = Modifier.semantics {
                        isTraversalGroup = true
                        traversalIndex = -1f
                    },
                )
                SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(start = Space.gutter, end = Space.gutter, bottom = bottom + PersonLayout.wave + Space.md)) { AppSnackbar(it.visuals.message) }
            }
        }
    }
    if (more) MoreAbout(card, onReport, onBlock) { more = false }
}

/** Who they are and what they are up for, on the photo. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PersonWords(card: SocialCard, labels: Map<Int, String>, glass: GlassBackdrop, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val number = rememberNumbers()
    Column(modifier.fillMaxWidth().padding(horizontal = Space.gutter).semantics(mergeDescendants = true) {}) {
        if (card.wavedAtYou) Pill(brandString(R.string.social_waved_at_you), Modifier.padding(bottom = Space.sm))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
            NameAgeLine(card.name, card.age, number, style = t.type.namePhoto, color = { t.colors.onPhoto }, modifier = Modifier.weight(1f, fill = false), ageStyle = t.type.namePhotoAge)
            if (card.verified) VerifiedBadge(PersonLayout.badge)
        }
        whereText(card)?.let { where ->
            Row(Modifier.padding(top = Space.xxs), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.xs)) {
                Icon(AppIcons.Pin, contentDescription = null, tint = t.colors.onPhoto2, modifier = Modifier.size(PersonLayout.pin))
                Text(where, style = t.type.body, color = t.colors.onPhoto2)
            }
        }
        card.line?.takeIf { it.isNotBlank() }?.let {
            Text(it, style = t.type.bodyLg.copy(textDirection = TextDirection.Content), color = t.colors.onPhoto, modifier = Modifier.padding(top = Space.md))
        }
        val upFor = card.purposes.mapNotNull { id -> labels[id]?.let { id to it } }
        if (upFor.isNotEmpty()) {
            FlowRow(Modifier.padding(top = Space.md), horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.sm)) {
                upFor.forEach { (id, label) ->
                    GlassBox(CircleShape, GlassStyle.photoChip(), Modifier.heightIn(min = PersonLayout.chip), glass) {
                        Row(Modifier.padding(start = PersonLayout.chipStart, end = PersonLayout.chipEnd, top = Space.xs, bottom = Space.xs), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PersonLayout.chipGap)) {
                            Icon(purposeIcon(id), contentDescription = null, tint = t.colors.onPhoto, modifier = Modifier.size(PersonLayout.chipIcon))
                            Text(label, style = t.type.labelSm, color = t.colors.onPhoto)
                        }
                    }
                }
            }
        }
    }
}

/** «دست تکون بده»: white over the photo, its hand waving once; then it only says that it is done. */
@Composable
private fun WaveCapsule(card: SocialCard, waved: Boolean, onWave: () -> Unit, glass: GlassBackdrop, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val hand = rememberHandWave()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    val done = waved && !hand.moving
    val ms = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.MEDIUM_MS
    val white by animateColorAsState(if (done) Color.White.copy(alpha = 0f) else Color.White, tween(ms), label = "capsule")
    val ink by animateColorAsState(if (done) t.colors.onPhoto else InkOnWhite, tween(ms), label = "ink")
    val said = brandString(R.string.social_wave_to, isolate(card.name))
    val text = brandString(if (done) R.string.social_waved else if (card.wavedAtYou) R.string.social_wave_back else R.string.social_wave)
    Box(
        modifier
            .fillMaxWidth()
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .then(
                if (waved) {
                    Modifier.semantics(mergeDescendants = true) {}
                } else {
                    Modifier
                        .clickable(interactionSource = interaction, indication = null, role = Role.Button) {
                            hand.wave()
                            onWave()
                        }
                        .semantics { contentDescription = said }
                },
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (done) GlassBox(CircleShape, GlassStyle.photoAction(0f), Modifier.matchParentSize(), glass) {}
        Row(
            Modifier.fillMaxWidth().heightIn(min = PersonLayout.wave).background(white, CircleShape).padding(horizontal = Space.xl, vertical = Space.sm),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.sm, Alignment.CenterHorizontally),
        ) {
            Box(Modifier.sparks(hand, PersonLayout.handRound, t.tints.violet.ink)) { HandOrCheck(done, hand, ink, PersonLayout.hand) }
            Text(text, style = t.type.label.copy(fontSize = t.type.bodyLg.fontSize), color = ink, maxLines = 1)
        }
    }
}

/** «بیشتر»: report and block. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MoreAbout(card: SocialCard, onReport: () -> Unit, onBlock: () -> Unit, onDismiss: () -> Unit) {
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        Column(Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, bottom = SheetLayout.bottom)) {
            SettingsRow(brandString(R.string.profile_report, isolate(card.name)), end = RowEnd.None, minHeight = PersonLayout.row, onClick = { close(onReport) })
            SettingsRow(brandString(R.string.profile_block), end = RowEnd.None, danger = true, divider = true, minHeight = PersonLayout.row, onClick = { close(onBlock) })
        }
    }
}

/** What this mode says about somebody, as the app's photos and names want it. */
private fun SocialCard.asProfile() = ProfileCard(id = id, name = name, age = age, verified = verified, city = city, traveling = traveling, distance = distance, photos = photos)

const val PERSON_WAVE_TAG = "social.person.wave"

/** Somebody opened (dp). */
private object PersonLayout {
    const val DIM = 0.45f
    val bottom = 20.dp
    val wave = 56.dp
    val overWave = 20.dp

    /** At least this much of the photo stays free of words, for the face. */
    val leastFace = 120.dp
    val badge = 28.dp
    val pin = 17.dp
    val chip = 36.dp
    val chipStart = 11.dp
    val chipEnd = 14.dp
    val chipGap = 6.dp
    val chipIcon = 18.dp
    val hand = 24.dp
    val handRound = 34.dp
    val row = 52.dp
}
