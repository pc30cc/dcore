package app.core.feature.onboarding

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.R
import app.core.feature.auth.authDock
import app.core.feature.auth.authSideInsets
import app.core.feature.auth.authTopInsets
import app.core.feature.card.NameAgeLine
import app.core.feature.paywall.AuroraTitle
import app.core.feature.paywall.wordsShade
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.PhotoImage
import app.core.model.OwnPhoto
import app.core.model.Photo
import app.core.ui.components.Celebration
import app.core.ui.components.CelebrationKind
import app.core.ui.components.LightButton
import app.core.ui.components.PersonSilhouette
import app.core.ui.components.PhotoScrimBottom
import app.core.ui.components.StoryProgress
import app.core.ui.components.aurora
import app.core.ui.components.slowDrift
import app.core.ui.theme.AppTheme
import app.core.ui.theme.BarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Space
import app.core.ui.theme.SystemBarsOverride
import app.core.ui.theme.Touch
import app.core.ui.theme.outerShadow
import app.core.ui.theme.rememberHaptics
import java.io.File
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Sign-up done, on the app's festive ground: the person's own card, as
 * others will meet it, springs in and comes to rest a little turned, which
 * is felt once and lets paper fall once; «آماده‌ای، آرش!» and the one
 * button, «بریم», come up under it. Made again (a turned phone) the page is
 * the finished one. The words are whole on a small phone and at a large text
 * size: the card gives way to them, and past its least size the page scrolls.
 */
@Composable
internal fun DoneStep(state: OnboardingUiState, model: OnboardingViewModel, onLeave: () -> Unit) {
    val photos by model.photos.state.collectAsStateWithLifecycle()
    val name = state.name.trim()
    val age = state.age(model.today())
    val show = rememberDoneShow()
    SystemBarsOverride(BarIcons(lightStatus = true, lightNavigation = true))
    Box(Modifier.fillMaxSize().aurora().wordsShade()) {
        Column(Modifier.fillMaxSize().authTopInsets().authSideInsets(), horizontalAlignment = Alignment.CenterHorizontally) {
            BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
                CardAndTitle(
                    viewport = maxHeight,
                    card = {
                        OwnCard(
                            preview = photos.tiles.filterIsInstance<PhotoTile.Uploaded>().firstOrNull()?.preview,
                            main = photos.uploaded.firstOrNull(),
                            count = photos.uploaded.size,
                            name = name,
                            age = age,
                            city = (state.location as? LocationPhase.Set)?.city?.name,
                            show = show,
                        )
                    },
                    title = {
                        AuroraTitle(
                            brandString(R.string.onboarding_done_title, name),
                            AppTheme.template.type.display,
                            TextAlign.Center,
                            Modifier.comesUp(show, order = 0).semantics {
                                heading()
                                liveRegion = LiveRegionMode.Polite
                            },
                        )
                    },
                )
            }
            LightButton(
                brandString(R.string.onboarding_done_go),
                onLeave,
                Modifier.widthIn(max = DoneLayout.content).padding(horizontal = Space.gutter).authDock(DoneLayout.dockBottom).comesUp(show, order = 1),
            )
        }
        if (show.landed) Celebration(CelebrationKind.Fall, Modifier.fillMaxSize(), hearts = false)
    }
}

/** How far the page has come, 0 to 1: the [card] (a little past 1 as it swings), then the [words] under it. Not [playing], it is finished at once. */
@Stable
internal class DoneShow(playing: Boolean) {
    private val start = if (playing) 0f else 1f
    val card = Animatable(start)
    val words = Animatable(start)

    /** The card has just come to rest in front of the person: paper falls from here on. */
    var landed by mutableStateOf(false)
}

/** Plays the page once; for somebody who wants less motion it is there at once. Either way it is felt once. */
@Composable
private fun rememberDoneShow(): DoneShow {
    val touch = rememberHaptics()
    val reduced = LocalReducedMotion.current
    var seen by rememberSaveable { mutableStateOf(false) }
    val show = remember { DoneShow(playing = !seen && !reduced) }
    LaunchedEffect(show) {
        if (seen) return@LaunchedEffect
        if (reduced) {
            seen = true
            touch(Touch.Success)
            return@LaunchedEffect
        }
        launch {
            delay(DoneMotion.WORDS_AFTER_MS)
            show.words.animateTo(1f, tween(DoneMotion.WORDS_MS, easing = LinearEasing))
        }
        delay(DoneMotion.CARD_AFTER_MS)
        show.card.animateTo(1f, spring(dampingRatio = 0.6f, stiffness = 120f)) {
            if (show.landed || value < 1f) return@animateTo
            show.landed = true
            seen = true
            touch(Touch.Success)
        }
    }
    return show
}

/** The title ([order] 0) and the button (1) come up into their places one after the other. */
private fun Modifier.comesUp(show: DoneShow, order: Int): Modifier = graphicsLayer {
    val from = order * DoneMotion.STEP
    val at = Motion.EmphasizedDecelerate.transform(((show.words.value - from) / (1f - DoneMotion.STEP)).coerceIn(0f, 1f))
    alpha = at
    translationY = (1f - at) * DoneLayout.rise.toPx()
}

/**
 * The card over the title, or beside it on a page on its side, in the
 * [viewport] over the button. The title is measured first and keeps its
 * whole height; the card takes what is left, down to its least size. Only
 * what is taller even so scrolls: a page that scrolls cuts off at its edge
 * the card that comes in from under it.
 */
@Composable
private fun CardAndTitle(viewport: Dp, card: @Composable () -> Unit, title: @Composable () -> Unit) {
    val scroll = rememberScrollState()
    var tall by remember { mutableStateOf(false) }
    Layout(contents = listOf(card, title), modifier = Modifier.fillMaxWidth().then(if (tall) Modifier.verticalScroll(scroll) else Modifier)) { (cardPart, titlePart), constraints ->
        val height = viewport.roundToPx()
        val page = if (constraints.maxWidth > height) {
            sideBySide(cardPart.first(), titlePart.first(), constraints.maxWidth, height)
        } else {
            oneUnderTheOther(cardPart.first(), titlePart.first(), constraints.maxWidth, height)
        }
        page.also { tall = it.height > height }
    }
}

private fun MeasureScope.oneUnderTheOther(card: Measurable, title: Measurable, width: Int, height: Int): MeasureResult {
    val gutter = Space.gutter.roundToPx()
    val words = title.measure(Constraints.fixedWidth((width - gutter * 2).coerceAtLeast(0)))
    val top = DoneLayout.cardTop.roundToPx()
    val gap = DoneLayout.titleTop.roundToPx()
    val picture = card.measure(cardSize(height - top - gap - words.height - DoneLayout.titleAir.roundToPx()))
    // What is left over stands above and below them in equal parts.
    val spare = ((height - top - gap - picture.height - words.height - DoneLayout.titleAir.roundToPx()) / 2).coerceAtLeast(0)
    return layout(width, top + spare + picture.height + gap + words.height) {
        picture.place((width - picture.width) / 2, top + spare)
        words.place(gutter, top + spare + picture.height + gap)
    }
}

private fun MeasureScope.sideBySide(card: Measurable, title: Measurable, width: Int, height: Int): MeasureResult {
    val gutter = DoneLayout.sideGutter.roundToPx()
    val air = DoneLayout.sideAir.roundToPx()
    val picture = card.measure(cardSize(height - air * 2))
    val words = title.measure(Constraints.fixedWidth((width - gutter * 3 - picture.width).coerceAtLeast(0)))
    val tall = maxOf(height, picture.height + air * 2, words.height)
    return layout(width, tall) {
        picture.placeRelative(gutter, (tall - picture.height) / 2)
        words.placeRelative(gutter * 2 + picture.width, (tall - words.height) / 2)
    }
}

/** 280 × 400 where there is [room] for it, else as tall as the room, down to the least size. */
private fun MeasureScope.cardSize(room: Int): Constraints {
    val height = minOf(DoneLayout.cardHeight.roundToPx(), room).coerceAtLeast(DoneLayout.cardLeast.roundToPx())
    return Constraints.fixed((height * DoneLayout.CARD_ASPECT).roundToInt(), height)
}

/**
 * The person's own card in the white border of a printed photo: the main
 * photo, the story bars, «آرش، ۲۸» and the city on the bottom scrim. It
 * comes up from below with a turn ([show]) and then never quite stands still.
 */
@Composable
private fun OwnCard(preview: File?, main: OwnPhoto?, count: Int, name: String, age: Int?, city: String?, show: DoneShow) {
    val t = AppTheme.template
    val language = screenLanguage()
    val inner = t.radii.card
    val drift = slowDrift(DoneMotion.DRIFT_MS)
    Box(
        Modifier
            .fillMaxSize()
            .testTag(OWN_CARD_TAG)
            .graphicsLayer {
                val away = 1f - show.card.value
                translationY = away * DoneLayout.sink.toPx() - drift.value * DoneLayout.float.toPx()
                rotationZ = DoneMotion.TURN - away * DoneMotion.SPIN + drift.value * DoneMotion.SWAY
                alpha = (show.card.value * 5f).coerceIn(0f, 1f)
            }
            .outerShadow(RoundedCornerShape(inner + DoneLayout.border), DoneLayout.shadow)
            .whiteBorder(inner)
            // The photo ends under the middle of the border.
            .padding(DoneLayout.border / 2)
            .clip(RoundedCornerShape(inner + DoneLayout.border / 2))
            .background(t.colors.photoPlaceholder),
    ) {
        when {
            preview != null -> LocalPreview(preview, Modifier.fillMaxSize())
            main?.url != null -> PhotoImage(
                photo = Photo(main.id, main.w, main.h, main.blurhash, main.url.orEmpty()),
                contentDescription = null,
                modifier = Modifier.fillMaxSize(),
            )
            else -> PersonSilhouette(DoneLayout.silhouette, Modifier.align(Alignment.Center))
        }
        PhotoScrimBottom(Modifier.align(Alignment.BottomCenter).fillMaxHeight(DoneLayout.SCRIM))
        if (count > 1) StoryProgress(count, current = 0, modifier = Modifier.padding(top = DoneLayout.storyTop, start = DoneLayout.border / 2, end = DoneLayout.border / 2))
        Column(Modifier.align(Alignment.BottomStart).padding(horizontal = DoneLayout.whoX, vertical = DoneLayout.whoBottom)) {
            NameAgeLine(name, age, { Numerals.format(it, language) }, style = t.type.h2, color = t.colors.onPhoto)
            if (city != null) Text(city, style = t.type.bodySm, color = t.colors.onPhoto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** The border drawn over the photo ([inner]: the corners inside it): a turned photo's own edge is rough, the border's is not. */
private fun Modifier.whiteBorder(inner: Dp): Modifier = drawWithContent {
    drawContent()
    val line = DoneLayout.border.toPx()
    drawRoundRect(Color.White, Offset(line / 2f, line / 2f), Size(size.width - line, size.height - line), CornerRadius(inner.toPx() + line / 2f), Stroke(line))
}

internal const val OWN_CARD_TAG = "own-card"

private object DoneLayout {
    /** Under the status bar. */
    val cardTop = 40.dp
    val cardHeight = 400.dp
    val cardLeast = 190.dp
    const val CARD_ASPECT = 0.7f
    val border = 6.dp
    val shadow = listOf(ShadowLayer(0.dp, 24.dp, 48.dp, (-12).dp, Color(0x99100420)), ShadowLayer(0.dp, 4.dp, 12.dp, 0.dp, Color(0x3D100420)))
    val silhouette = 132.dp
    const val SCRIM = 0.5f
    val storyTop = 12.dp
    val whoX = 20.dp
    val whoBottom = 18.dp

    val titleTop = 40.dp

    /** Air between the title's last line and the button. */
    val titleAir = 24.dp
    val content = 460.dp
    val dockBottom = 30.dp

    /** A page on its side: to the edge and between the card and the words, and over and under the card. */
    val sideGutter = 40.dp
    val sideAir = 14.dp

    /** How far below its place the card starts, how far the words do, and how far the card floats up. */
    val sink = 150.dp
    val rise = 18.dp
    val float = 5.dp
}

private object DoneMotion {
    /** The page is there first, then the card comes, then the words; [STEP]: how much later than the title the button does. */
    const val CARD_AFTER_MS = 140L
    const val WORDS_AFTER_MS = 420L
    const val WORDS_MS = 460
    const val STEP = 0.24f

    /** How the card lies, how much more it is turned as it starts, and how much it sways. */
    const val TURN = -4f
    const val SPIN = 16f
    const val SWAY = 1.2f
    const val DRIFT_MS = 5_200
}
