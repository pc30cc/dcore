package app.core.feature.chat

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.IconTile
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import app.core.ui.theme.insetShadow
import app.core.ui.theme.outerShadow

/** One thing «+» offers. */
@Immutable
internal class Attachment(
    val name: String,
    /** What TalkBack says it does, and that the plan does not give it when it is [locked]. */
    val label: String,
    val icon: ImageVector,
    val tint: Tint,
    val tag: String,
    /** The plan does not give it: a small lock stands at its corner, and a tap opens the plans. */
    val locked: Boolean = false,
    val onClick: () -> Unit,
)

/**
 * What «+» opens: a small card right over it, growing out of the button,
 * with a coloured tile for each thing that can be sent. It lies in the
 * thread's own window, so the keyboard stays where it is; a tap anywhere
 * else, or Back, closes it.
 */
@Composable
internal fun AttachCard(open: Boolean, items: List<Attachment>, room: ThreadRoom, onClose: () -> Unit) {
    val t = AppTheme.template
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val reduced = LocalReducedMotion.current
    val corner = TransformOrigin(if (rtl) 0.94f else 0.06f, 1f)
    val shape = RoundedCornerShape(t.radii.xl)
    val title = brandString(R.string.chat_attach)
    BackHandler(open, onClose)
    Box(Modifier.fillMaxSize()) {
        if (open) Box(Modifier.fillMaxSize().pointerInput(onClose) { detectTapGestures(onPress = { onClose() }) })
        AnimatedVisibility(
            open,
            Modifier.align(Alignment.BottomStart).offset { IntOffset(0, -room.bottom.roundToPx()) }.padding(start = FootLayout.side),
            enter = fadeIn(tween(if (reduced) Motion.REDUCED_MS else Motion.INSTANT_MS)) + if (reduced) fadeIn() else scaleIn(Motion.badgePop(), initialScale = 0.3f, transformOrigin = corner),
            exit = fadeOut(tween(if (reduced) Motion.REDUCED_MS else Motion.SHORT_MS)) + if (reduced) fadeOut() else scaleOut(tween(Motion.SHORT_MS, easing = Motion.EmphasizedAccelerate), targetScale = 0.5f, transformOrigin = corner),
        ) {
            Row(
                Modifier
                    .outerShadow(shape, t.shadows.raisedShadow)
                    .background(if (t.dark) t.colors.surface2 else t.colors.surface1, shape)
                    .insetShadow(shape, t.shadows.cardShadow)
                    // A tap between two tiles closes nothing.
                    .pointerInput(Unit) { detectTapGestures { } }
                    .semantics {
                        paneTitle = title
                        dismiss {
                            onClose()
                            true
                        }
                    }
                    .padding(AttachLayout.pad),
                horizontalArrangement = Arrangement.spacedBy(Space.xs),
            ) {
                for (item in items) {
                    AttachTile(item) {
                        onClose()
                        item.onClick()
                    }
                }
            }
        }
    }
}

@Composable
private fun AttachTile(item: Attachment, onClick: () -> Unit) {
    val t = AppTheme.template
    val seePlans = brandString(R.string.upsell_see_plans)
    Column(
        Modifier
            .width(AttachLayout.cell)
            .clip(RoundedCornerShape(t.radii.lg))
            .clickable(onClickLabel = if (item.locked) seePlans else null, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = item.label }
            .testTag(item.tag)
            .padding(vertical = Space.sm, horizontal = Space.xs),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(AttachLayout.nameGap),
    ) {
        Box {
            IconTile(item.icon, item.tint, size = AttachLayout.tile)
            if (item.locked) LockBadge(Modifier.align(Alignment.BottomEnd).offset(AttachLayout.badge, AttachLayout.badge).testTag(item.tag + LOCK_TAG_SUFFIX))
        }
        Text(
            item.name,
            style = t.type.labelSm,
            color = t.colors.text,
            textAlign = TextAlign.Center,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            // The tile's own description says it.
            modifier = Modifier.clearAndSetSemantics { },
        )
    }
}

/** The date plan's tile among the things «+» offers, for tests. */
internal const val PLAN_TAG = "chat.plan"

private object AttachLayout {
    val pad = 8.dp
    val cell = 88.dp
    val tile = 52.dp
    val nameGap = 6.dp
    val badge = 5.dp
}
