package app.core.feature.social

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.EmptyState
import app.core.ui.components.TextAction
import app.core.ui.components.overPagePhoto
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space

/** What stands in a list's place: its places while the first page is on its way, the list itself, or why there is none. */
internal enum class Standing { Waiting, Listed, Nobody, Offline, Failed }

internal fun standing(status: LoadStatus, empty: Boolean): Standing = when {
    !empty -> Standing.Listed
    status == LoadStatus.Offline -> Standing.Offline
    status == LoadStatus.Failed -> Standing.Failed
    status == LoadStatus.Ready -> Standing.Nobody
    // Not asked yet is on its way: never an empty list, nor its words.
    else -> Standing.Waiting
}

/** The list (with its places while it is read) and what is said without one, each dissolving into the next. */
@Composable
internal fun StandingPages(now: Standing, modifier: Modifier = Modifier, page: @Composable (Standing) -> Unit) {
    val still = LocalReducedMotion.current
    AnimatedContent(
        targetState = now,
        modifier = modifier,
        transitionSpec = {
            val ms = if (still) Motion.REDUCED_MS else Motion.MEDIUM_MS
            fadeIn(tween(ms, easing = Motion.Standard)) togetherWith fadeOut(tween(if (still) Motion.REDUCED_MS else Motion.SHORT_MS)) using null
        },
        // The places become the people they stand for inside the one list.
        contentKey = { if (it == Standing.Waiting) Standing.Listed else it },
        label = "standing",
    ) { page(it) }
}

/** No connection, or it could not be read: the app's own words and picture for it, and the way to ask again. */
@Composable
internal fun NotRead(standing: Standing, onRetry: () -> Unit) {
    EmptyState(
        brandString(if (standing == Standing.Offline) R.string.error_offline else R.string.error_generic),
        action = brandString(R.string.action_try_again),
        onAction = onRetry,
    )
}

/**
 * What a page says in place of its list, under [lead] and in the middle of
 * the room that is left; it scrolls where that is short. No tab bar lies
 * under the mode, so the words may come down as far as the page's end.
 */
@Composable
internal fun PageSays(lead: (@Composable () -> Unit)? = null, content: @Composable () -> Unit) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val room = maxHeight
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = room).navigationBarsPadding().padding(bottom = Space.lg),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (lead != null) Box(Modifier.overPagePhoto().padding(horizontal = Space.gutter)) { lead() }
            Spacer(Modifier.weight(1f))
            content()
            Spacer(Modifier.weight(1f))
        }
    }
}

/** Asks for the page after [cursor] as the last of what is there come into view; one that did not come waits to be asked for. */
@Composable
internal fun ReadOn(cursor: String?, failed: Boolean, lastSeen: () -> Int?, count: () -> Int, onMore: () -> Unit) {
    val near by remember { derivedStateOf { lastSeen()?.let { it >= count() - AHEAD } == true } }
    LaunchedEffect(near, cursor) { if (near && cursor != null && !failed) onMore() }
}

/** The end of what was read so far: the next page on its way, or that it did not come. */
@Composable
internal fun MoreRow(failed: Boolean, onMore: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Box(modifier.fillMaxWidth().padding(vertical = Space.md), contentAlignment = Alignment.Center) {
        if (failed) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(brandString(R.string.social_more_failed), style = t.type.bodySm, color = t.colors.text2)
                TextAction(brandString(R.string.action_try_again), onMore)
            }
        } else {
            CircularProgressIndicator(color = t.colors.text3, strokeWidth = SocialListLayout.spinnerLine, modifier = Modifier.size(SocialListLayout.spinner))
        }
    }
}

/** What a page keeps free at its end, over the phone's own bar. */
@Composable
internal fun pageEnd(): Dp = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding() + Space.xl

/** How a row or a tile makes room for another: it glides there; with reduced motion it is simply there. */
@Composable
internal fun placeMotion(): FiniteAnimationSpec<IntOffset>? =
    if (LocalReducedMotion.current) null else spring(dampingRatio = 0.86f, stiffness = 380f, visibilityThreshold = IntOffset.VisibilityThreshold)

/** How many are still unseen when the next page is asked for. */
private const val AHEAD = 4

/** The mode's lists (dp). */
internal object SocialListLayout {
    val gap = 12.dp

    /** Under the header, before the first row. */
    val first = 6.dp
    val tileGap = 10.dp
    val tileMin = 132.dp

    /** A tile's least width grows with the letters, up to this. */
    const val TILE_GROWS = 1.36f
    val spinner = 24.dp
    val spinnerLine = 2.dp

    /** Enough places to fill a phone. */
    const val TICKETS = 5
    const val TILES = 8
}
