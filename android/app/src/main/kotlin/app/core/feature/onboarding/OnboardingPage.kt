package app.core.feature.onboarding

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.exclude
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.feature.auth.AuthInsets
import app.core.feature.auth.authDock
import app.core.feature.auth.authSideInsets
import app.core.feature.auth.authTopInsets
import app.core.ui.components.HelperLine
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space

/**
 * One sign-up step: the photograph behind the top, back and the way so far in
 * the top row (and «رد شو» on an optional step), all of it the frame's
 * ([FramedPage]); in front of that a few words over the title (`--type-h1`)
 * and one short line under it, pushed down as far as the step leaves room
 * ([photoLead]), the step's [content] scrolling inside the 20 dp gutter, and
 * its [actions] docked 30 dp from the bottom (above the keyboard when it is
 * up, unless that would leave the content too little room: a phone on its
 * side keeps them at the bottom, under the keyboard, whose own action goes
 * on). When the content runs under the docked actions it fades into the page
 * above them. On the way in the title comes first, what is under it just
 * after; the actions stay where they are.
 *
 * A step another part of the app puts into sign-up ([SignUpGuest]) is such a
 * page too: it takes its [chrome] from the flow it stands in.
 */
@Composable
internal fun OnboardingPage(
    chrome: StepChrome? = LocalStepChrome.current,
    title: String,
    modifier: Modifier = Modifier,
    opening: StepOpening? = null,
    subtitle: String? = null,
    link: LineLink? = null,
    onSkip: (() -> Unit)? = null,
    error: String? = null,
    scroll: ScrollState = rememberScrollState(),
    actions: @Composable ColumnScope.() -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    val room = remember(scroll) { PhotoRoom(scroll) }
    FramedPage(PageTop(chrome, chrome?.onBack, onSkip, opening?.photo, room), modifier) {
        StepColumn(scroll, actions) {
            Column(Modifier.fillMaxWidth().then(if (opening != null) Modifier.photoLead(SignUpLook.photoRoom) { room.lead = it } else Modifier)) {
                StepWords(title, opening?.kicker, Modifier.arrives(FIRST))
                Column(Modifier.fillMaxWidth().arrives(SECOND)) {
                    if (subtitle != null) {
                        Gap(OnboardingLayout.subtitleTop)
                        LinkedLine(subtitle, link)
                    }
                    content()
                    Column(Modifier.fillMaxWidth().easesHeight()) {
                        if (error != null) HelperLine(error, Modifier.padding(top = OnboardingLayout.errorTop), error = true)
                    }
                }
            }
        }
    }
}

/** The few words over a step's title and the title, its lines balanced (the design's `text-wrap: balance`): no word left alone on a second line. */
@Composable
private fun StepWords(title: String, kicker: String?, modifier: Modifier) {
    val t = AppTheme.template
    Column(modifier.fillMaxWidth()) {
        if (kicker != null) {
            Text(kicker, style = t.type.link, color = t.colors.primary)
            Gap(OnboardingLayout.kickerGap)
        }
        Text(title, style = t.type.h1.copy(lineBreak = LineBreak.Heading), color = t.colors.text, modifier = Modifier.semantics { heading() })
    }
}

/** What scrolls under the top row, and the actions docked under that. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StepColumn(scroll: ScrollState, actions: @Composable ColumnScope.() -> Unit, content: @Composable () -> Unit) {
    val t = AppTheme.template
    // Measured: the page under the top row, the actions themselves and the whole dock under them.
    var pageHeight by remember { mutableIntStateOf(0) }
    var actionsHeight by remember { mutableIntStateOf(0) }
    var dockHeight by remember { mutableIntStateOf(0) }
    Column(Modifier.fillMaxSize().authTopInsets().authSideInsets().padding(top = SignUpLook.header).onSizeChanged { pageHeight = it.height }) {
        val fades by remember(scroll) { derivedStateOf { scroll.maxValue > 0 && scroll.value < scroll.maxValue } }
        // Read through derivedStateOf: the page recomposes when the keyboard comes or goes, not on each frame of it.
        val ime = WindowInsets.ime
        val target = WindowInsets.imeAnimationTarget
        val density = LocalDensity.current
        val typing by remember(ime, density) { derivedStateOf { ime.getBottom(density) > 0 } }
        // Lifted above the keyboard, the actions would leave the content less than [OnboardingLayout.typingRoom]
        // (a phone on its side): they stay at the bottom, under the keyboard. Decided on where the keyboard is
        // going, so they never rise and drop back while it slides in.
        val docked by remember(ime, target, density) {
            derivedStateOf {
                val keyboard = maxOf(ime.getBottom(density), target.getBottom(density))
                if (keyboard == 0) return@derivedStateOf true
                val lifted = actionsHeight + keyboard + with(density) { (OnboardingLayout.fadeAbove - OnboardingLayout.fadeSolid + AuthInsets.aboveKeyboard).roundToPx() }
                pageHeight - lifted >= with(density) { OnboardingLayout.typingRoom.roundToPx() }
            }
        }
        // The content's viewport ends where the docked actions begin, so the keyboard (which lifts them)
        // shrinks it and the focused field is kept in view above them. With the actions left under the
        // keyboard, it ends at the keyboard instead.
        val underKeyboard = if (docked) Modifier else Modifier.windowInsetsPadding(ime.exclude(WindowInsets(bottom = with(density) { dockHeight.toDp() })))
        Box(Modifier.weight(1f).fillMaxWidth().then(underKeyboard)) {
            Box(
                Modifier
                    .fillMaxSize()
                    .meltsUnderTheTop(scroll)
                    .verticalScroll(scroll)
                    .padding(horizontal = Space.gutter)
                    .padding(top = OnboardingLayout.titleTop, bottom = OnboardingLayout.fadeSolid + OnboardingLayout.contentBottom),
                propagateMinConstraints = true,
            ) { content() }
            // What scrolls on under the actions fades into the page above them. Not while typing: the
            // field being typed in sits right above the actions then, and nothing is drawn over it.
            if (fades && !typing) {
                Box(
                    Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .height(OnboardingLayout.fadeSolid)
                        .staysInPlace()
                        .background(Brush.verticalGradient(listOf(Color.Transparent, t.colors.bg))),
                )
            }
        }
        // The docked actions: solid from just above their top whatever their height (large text, two buttons).
        Column(
            Modifier
                .fillMaxWidth()
                .onSizeChanged { dockHeight = it.height }
                .staysInPlace()
                .then(if (fades) Modifier.background(t.colors.bg) else Modifier)
                .padding(top = OnboardingLayout.fadeAbove - OnboardingLayout.fadeSolid)
                .padding(horizontal = Space.gutter)
                .authDock(OnboardingLayout.dockBottom, aboveKeyboard = docked)
                .onSizeChanged { actionsHeight = it.height },
            horizontalAlignment = Alignment.CenterHorizontally,
            content = actions,
        )
    }
}

/** The step a page is in the flow it stands in; null on its own and on sign-in's pages. */
internal val LocalStepChrome = compositionLocalOf<StepChrome?> { null }

/** The two moments a page's parts come at, one just behind the other ([arrives]). */
private const val FIRST = 1
private const val SECOND = 2

/** Pushes a step's content down, at most [max], by the room it leaves in the page (the scrolling column is at least the page tall). */
internal fun Modifier.photoLead(max: Dp, onLead: (Int) -> Unit): Modifier = layout { measurable, constraints ->
    val content = measurable.measure(constraints.copy(minHeight = 0))
    val lead = (constraints.minHeight - content.height).coerceIn(0, max.roundToPx())
    onLead(lead)
    layout(content.width, maxOf(content.height + lead, constraints.minHeight)) { content.place(0, lead) }
}

/**
 * What is scrolled up under the top row melts away just before it, instead of
 * being cut in two by an edge nobody sees. The photograph lies behind it, so
 * the words themselves pale; nothing is painted over them. It goes before the
 * `verticalScroll` of [scroll].
 */
internal fun Modifier.meltsUnderTheTop(scroll: ScrollState): Modifier = graphicsLayer {
    compositingStrategy = if (scroll.value > 0) CompositingStrategy.Offscreen else CompositingStrategy.Auto
}.drawWithContent {
    drawContent()
    // On a phone on its side with the keyboard up the field takes nearly all the room there is, and stays whole.
    val band = minOf(OnboardingLayout.melts.toPx(), size.height / 6f)
    val gone = (scroll.value / band).coerceAtMost(1f)
    if (gone > 0f) {
        drawRect(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 1f - gone), Color.Black), endY = band), size = Size(size.width, band), blendMode = BlendMode.DstIn)
    }
}

/** A 1 dp `--line` hairline along the top of what follows it, drawn inside it (it takes no room, as the design's do). */
@Composable
internal fun Modifier.topHairline(draw: Boolean = true): Modifier {
    if (!draw) return this
    val color = AppTheme.template.colors.line
    return drawBehind { drawRect(color, size = Size(size.width, OnboardingLayout.hairline.toPx())) }
}

/** A gap of [height] in a step's column. */
@Composable
internal fun Gap(height: Dp) = Spacer(Modifier.height(height))

/** The steps' layout on the design's phone (dp; the same in every template). */
internal object OnboardingLayout {
    /** Title top under the 4 dp bar (88 + 4 + 26 = 118 dp from the top). */
    val titleTop = 26.dp
    val kickerGap = 4.dp
    val subtitleTop = 6.dp
    val errorTop = 12.dp
    val contentBottom = 16.dp
    /**
     * The docked actions sit 30 dp from the bottom; the fade reaches 54 dp
     * above them and is solid 6 dp above their top, so nothing that scrolls
     * under them shows through the button.
     */
    val dockBottom = 30.dp
    /** The least the content keeps above actions lifted over the keyboard: a field and the gap above it. */
    val typingRoom = 96.dp
    val fadeAbove = 54.dp
    val fadeSolid = 48.dp
    /** Over how much what is scrolled up melts under the top row. */
    val melts = 24.dp
    /** Between the title (or its line) and the step's content. */
    val nameTop = 26.dp
    val wheelsTop = 30.dp
    val optionsTop = 28.dp
    val gridTop = 22.dp
    /** Between the photo grid (or its error) and the drawings under it. */
    val examplesTop = 18.dp
    val cardsTop = 24.dp
    val sectionsTop = 16.dp
    val rulesTop = 18.dp
    val groupTop = 28.dp
    /** Between choice rows and buttons; between prompt cards. */
    val optionGap = 10.dp
    val cardGap = 12.dp
    val buttonGap = 10.dp
    val hairline = 1.dp
}
