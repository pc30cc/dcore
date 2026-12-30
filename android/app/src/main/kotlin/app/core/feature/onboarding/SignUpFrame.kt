package app.core.feature.onboarding

import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideIn
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOut
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import app.core.feature.auth.authSideInsets
import app.core.feature.auth.authTopInsets
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion

/**
 * What stays while the pages of sign-in and sign-up change in front of it:
 * the page's colour, one photograph melting into the next behind the top,
 * and the top row with the way gone so far. A page in it ([FramedPage]) is
 * only its words and its buttons, so between two steps nothing goes away and
 * nothing flashes. [sign] is the side the next page comes from (1 the right,
 * -1 the left): the photographs move a little that way too.
 */
@Composable
internal fun SignUpFrame(sign: Int, modifier: Modifier = Modifier, pages: @Composable () -> Unit) {
    val t = AppTheme.template
    val frame = remember { FrameTop() }
    Box(modifier.fillMaxSize().background(t.colors.bg)) {
        if (t.switches.glow) Box(Modifier.fillMaxSize().background(t.paints.heroBg))
        Photographs(frame.now?.shot, sign)
        // First in the tree, so a keyboard and TalkBack reach back and «رد شو» before the page's own words.
        FrameHeader(frame.now, Modifier.zIndex(1f).authTopInsets().authSideInsets())
        CompositionLocalProvider(LocalFrameTop provides frame, content = pages)
    }
}

/**
 * One page after another in one [SignUpFrame]: [place] is where [page] stands
 * in the order, so going back is going forward backwards. The [framed] pages
 * bring in and take out their own parts ([arrives], [staysInPlace]); one that
 * draws its own ground (the welcome) comes and goes as a whole.
 */
@Composable
internal fun <T> SignUpPages(page: T, place: Int, modifier: Modifier = Modifier, framed: (T) -> Boolean = { true }, content: @Composable (T) -> Unit) {
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val still = LocalReducedMotion.current
    val sign = (if (rtl) -1 else 1) * (if (goesForward(place)) 1 else -1)
    SignUpFrame(sign, modifier) {
        AnimatedContent(
            targetState = page,
            transitionSpec = {
                val comes = if (framed(targetState)) EnterTransition.None else wholeIn(sign, still)
                val goes = if (framed(initialState)) ExitTransition.None else wholeOut(sign, still)
                comes togetherWith goes using null
            },
            label = "signUpPage",
        ) { current ->
            CompositionLocalProvider(LocalPageTurn provides PageTurn(this, sign, still)) { content(current) }
        }
    }
}

/** Whether the last change of [place] went on, rather than back. */
@Composable
private fun goesForward(place: Int): Boolean {
    // [the place, 1 when it was reached going on]: plain memory, read and written only here.
    val last = remember { intArrayOf(place, 1) }
    if (last[0] != place) {
        last[1] = if (place > last[0]) 1 else 0
        last[0] = place
    }
    return last[1] == 1
}

private fun wholeIn(sign: Int, still: Boolean): EnterTransition =
    if (still) fadeIn(tween(Motion.REDUCED_MS))
    else slideInHorizontally(Motion.screen) { it * sign / WHOLE_SLIDE } + fadeIn(tween(Motion.MEDIUM_MS))

private fun wholeOut(sign: Int, still: Boolean): ExitTransition =
    if (still) fadeOut(tween(Motion.REDUCED_MS))
    else slideOutHorizontally(Motion.screen) { -it * sign / WHOLE_SLIDE } + fadeOut(tween(Motion.MEDIUM_MS))

/** A page on its way in or out: its own visibility ([scope]), and the side the next one comes from. */
@Stable
internal class PageTurn(val scope: AnimatedVisibilityScope, val sign: Int, val still: Boolean) {
    /** The page being shown, or the one being left. */
    val inFront: Boolean get() = scope.transition.targetState != EnterExitState.PostExit
}

private val LocalPageTurn = compositionLocalOf<PageTurn?> { null }

/**
 * A page's part that comes in from the side its page comes from and goes the
 * way it goes: the first ([order] 1) just behind the photograph, each next one
 * [FrameMotion.BEHIND_MS] later. Nothing outside [SignUpPages].
 */
@Composable
internal fun Modifier.arrives(order: Int): Modifier {
    val turn = LocalPageTurn.current ?: return this
    if (turn.still) return fades(turn, comes = Motion.REDUCED_MS, goes = Motion.REDUCED_MS)
    val far = with(LocalDensity.current) { FrameMotion.slide.roundToPx() } * turn.sign
    val behind = order * FrameMotion.BEHIND_MS
    return with(turn.scope) {
        animateEnterExit(
            enter = slideIn(tween(Motion.LONG_MS, behind, Motion.EmphasizedDecelerate)) { IntOffset(far, 0) } + fadeIn(tween(Motion.MEDIUM_MS, behind)),
            exit = slideOut(tween(Motion.SHORT_MS, easing = Motion.EmphasizedAccelerate)) { IntOffset(-far / 2, 0) } + fadeOut(tween(Motion.INSTANT_MS)),
        )
    }
}

/**
 * A page's part with the same shape on the next page (the button at the
 * bottom): it does not travel. The new one is there before the old one has
 * gone, so it never pales in between.
 */
@Composable
internal fun Modifier.staysInPlace(): Modifier {
    val turn = LocalPageTurn.current ?: return this
    return if (turn.still) fades(turn, Motion.REDUCED_MS, Motion.REDUCED_MS) else fades(turn, comes = Motion.SHORT_MS, goes = Motion.MEDIUM_MS)
}

private fun Modifier.fades(turn: PageTurn, comes: Int, goes: Int): Modifier = with(turn.scope) {
    animateEnterExit(fadeIn(tween(comes, easing = Motion.EmphasizedDecelerate)), fadeOut(tween(goes, easing = Motion.EmphasizedAccelerate)))
}

/** The top of the page in front, as the page itself says it. */
internal class PageTop(
    /** Where the page is on the way through sign-up; null draws no bar (sign-in's pages, which nobody counts). */
    val steps: StepChrome?,
    val onBack: (() -> Unit)?,
    val onSkip: (() -> Unit)? = null,
    @DrawableRes photo: Int? = null,
    val room: PhotoRoom,
) {
    val shot: Shot? = photo?.let { Shot(it, room) }
}

/** One photograph with the room its page leaves for it. */
internal data class Shot(@param:DrawableRes val photo: Int, val room: PhotoRoom)

/**
 * How much of the photograph a page's words leave free, and how far they have
 * been scrolled. Written while the page is laid out and read only while the
 * photograph is drawn.
 */
@Stable
internal class PhotoRoom(val scroll: ScrollState) {
    /** How far the title was pushed down to let the photograph show (px, at most [SignUpLook.photoRoom]). */
    var lead: Int by mutableIntStateOf(0)
}

/** Whose top the frame draws: the page in front. */
@Stable
internal class FrameTop {
    var now: PageTop? by mutableStateOf(null)
}

private val LocalFrameTop = compositionLocalOf<FrameTop?> { null }

/**
 * A page of the frame: what is its own on the frame's top ([top]) and its
 * words and buttons in front of it. Where there is no frame around it (one
 * step on its own) it brings one along.
 */
@Composable
internal fun FramedPage(top: PageTop, modifier: Modifier = Modifier, page: @Composable () -> Unit) {
    val frame = LocalFrameTop.current
    if (frame == null) {
        SignUpFrame(sign = 1, modifier) { FramedPage(top, page = page) }
        return
    }
    val inFront = LocalPageTurn.current?.inFront ?: true
    SideEffect {
        if (inFront) frame.now = top else if (frame.now?.room === top.room) frame.now = null
    }
    Box(modifier.fillMaxSize()) { page() }
}

/** The photographs: the next one fades in over the last while both move a little the way the pages go. */
@Composable
private fun Photographs(shot: Shot?, sign: Int) {
    val still = LocalReducedMotion.current
    AnimatedContent(
        targetState = shot,
        contentKey = { it?.photo },
        transitionSpec = {
            val comes = if (still) fadeIn(tween(Motion.REDUCED_MS)) else fadeIn(tween(FrameMotion.PHOTO_MS, easing = Motion.EmphasizedDecelerate))
            val goes = if (still) fadeOut(tween(Motion.REDUCED_MS)) else fadeOut(tween(FrameMotion.PHOTO_MS, easing = Motion.EmphasizedAccelerate))
            comes togetherWith goes using null
        },
        label = "photograph",
    ) { shown ->
        if (shown == null) return@AnimatedContent
        // 1 a picture's step ahead, 0 in its place, -1 left behind.
        val ahead = transition.animateFloat(
            transitionSpec = { if (still) snap() else tween(FrameMotion.PHOTO_MS, easing = Motion.EmphasizedDecelerate) },
            label = "place",
        ) { place ->
            when (place) {
                EnterExitState.PreEnter -> 1f
                EnterExitState.Visible -> 0f
                EnterExitState.PostExit -> -1f
            }
        }
        StepPhoto(shown.photo, shown.room, aside = { ahead.value * sign })
    }
}

/** The top row of the page in front; the last one's stays readable while it goes. */
@Composable
private fun FrameHeader(top: PageTop?, modifier: Modifier) {
    val last = remember { arrayOfNulls<PageTop>(1) }
    if (top != null) last[0] = top
    AnimatedVisibility(top != null, modifier, enter = fadeIn(tween(Motion.SHORT_MS)), exit = fadeOut(tween(Motion.SHORT_MS)), label = "frameHeader") {
        last[0]?.let { SignUpHeader(it.steps, it.onBack, it.onSkip) }
    }
}

/** The share of the screen's width a page without a frame travels. */
private const val WHOLE_SLIDE = 4

internal object FrameMotion {
    /** How far a page's words come from. */
    val slide = 48.dp

    /** One part behind the next. */
    const val BEHIND_MS = 40
    const val PHOTO_MS = 520
}
