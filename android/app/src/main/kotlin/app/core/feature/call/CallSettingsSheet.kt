package app.core.feature.call

import android.content.Context
import androidx.annotation.StringRes
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.isolate
import app.core.feature.support.PageNote
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.model.CallKind
import app.core.model.CallSwitches
import app.core.model.Photo
import app.core.push.CallNotifications
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.Avatar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.IconTile
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PrimaryButton
import app.core.ui.components.RowEnd
import app.core.ui.components.SecondaryButton
import app.core.ui.components.SettingsRow
import app.core.ui.components.SheetBody
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space

/** What stands between this phone and a ring that is seen: notifications, and full-screen rings (Android 14+). */
data class CallReadiness(val notifications: Boolean, val fullScreen: Boolean) {
    companion object {
        fun of(context: Context) = CallReadiness(
            notifications = CallNotifications.canPost(context),
            fullScreen = CallNotifications.canUseFullScreen(context),
        )
    }
}

data class CallSettingsState(
    val peerName: String,
    val allowMe: Boolean,
    val allowPeer: Boolean,
    val saving: Boolean,
    val failed: Boolean,
    val switches: CallSwitches,
    val active: Boolean,
    val readiness: CallReadiness,
    /** The match's photo, and the reader's own once it is read. */
    val photo: Photo? = null,
    val ownPhoto: Photo? = null,
) {
    /**
     * Both said yes. What the other person said is shown only once the
     * reader has said yes too: nobody is told that they are waited for.
     */
    val both: Boolean get() = allowMe && allowPeer

    /** Where it stands, in one line. */
    val line: Int
        @StringRes get() = when {
            saving -> R.string.call_settings_saving
            failed -> R.string.call_settings_failed
            both -> R.string.call_settings_both
            allowMe -> R.string.call_settings_waiting
            else -> R.string.call_settings_off
        }
}

/** The match's call settings: the switch, where it stands for both, and what the phone still needs for a ring. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CallSettingsSheet(
    state: CallSettingsState,
    onToggle: (Boolean) -> Unit,
    onCall: (CallKind) -> Unit,
    onEnableNotifications: () -> Unit,
    onAllowFullScreen: () -> Unit,
    onDismiss: () -> Unit,
) {
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        CallSettingsContent(state, onToggle, onCall = { kind -> close { onCall(kind) } }, onEnableNotifications, onAllowFullScreen)
    }
}

/** The sheet's content, drawable on its own (tests, previews). */
@Composable
fun CallSettingsContent(
    state: CallSettingsState,
    onToggle: (Boolean) -> Unit,
    onCall: (CallKind) -> Unit,
    onEnableNotifications: () -> Unit,
    onAllowFullScreen: () -> Unit,
) {
    val name = isolate(state.peerName)
    SheetBody(title = brandString(R.string.call_settings_title, name)) {
        if (!state.switches.any) {
            // Turned off by the panel while the sheet was open.
            PageNote(brandString(R.string.call_settings_unavailable), AppIcons.Phone)
            return@SheetBody
        }
        val enabled = !state.saving && state.active
        BothSides(state)
        StandsAt(state, name)
        SettingsRow(
            brandString(R.string.call_settings_toggle, name),
            Modifier.padding(top = Space.sm).testTag(CallTags.CONSENT),
            end = RowEnd.Switch(state.allowMe, onToggle),
            enabled = enabled,
            icon = AppIcons.Phone,
        )
        PageNote(brandString(R.string.call_settings_body), AppIcons.Lock, Modifier.padding(top = Space.sm))
        when {
            !state.readiness.notifications -> Readiness(R.string.call_ready_notifications, R.string.call_ready_notifications_action, onEnableNotifications)
            !state.readiness.fullScreen -> Readiness(R.string.call_ready_full_screen, R.string.call_ready_full_screen_action, onAllowFullScreen)
        }
        if (state.both && enabled) CallNow(state.switches, onCall)
    }
}

/**
 * The two people a call needs. Each stands in a broken ring that closes once
 * they said yes and lights their side of the line; when both did, the phone
 * between them lights up. A picture: the line under it says the same.
 */
@Composable
private fun BothSides(state: CallSettingsState) {
    val mine = said(state.allowMe)
    val theirs = said(state.both)
    Row(
        Modifier.fillMaxWidth().padding(top = Space.sm).clearAndSetSemantics {},
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Side(state.ownPhoto, mine, waits = false)
        Wire(mine, theirs)
        Side(state.photo, theirs, waits = state.allowMe && !state.allowPeer)
    }
}

/** How far a yes has come, 0 to 1. */
@Composable
private fun said(yes: Boolean): State<Float> =
    animateFloatAsState(if (yes) 1f else 0f, if (LocalReducedMotion.current) snap() else tween(Motion.EMPHASIZED_MS, easing = Motion.Standard), label = "said")

/** One of the two: the photo in its ring, with a tick once they said yes or a clock while they are waited for. */
@Composable
private fun Side(photo: Photo?, said: State<Float>, waits: Boolean) {
    val colors = AppTheme.template.colors
    Box(
        Modifier.size(SettingsLayout.side).drawBehind {
            val line = SettingsLayout.ring.toPx()
            val inset = line / 2f
            val dash = PathEffect.dashPathEffect(floatArrayOf(SettingsLayout.dash.toPx(), SettingsLayout.dash.toPx()))
            drawCircle(colors.lineStrong, size.minDimension / 2f - inset, alpha = 1f - said.value, style = Stroke(line, pathEffect = dash))
            drawArc(
                colors.primary, -90f, 360f * said.value, useCenter = false,
                topLeft = Offset(inset, inset), size = Size(size.width - line, size.height - line), style = Stroke(line, cap = StrokeCap.Round),
            )
        },
        contentAlignment = Alignment.Center,
    ) {
        Avatar(SettingsLayout.face, photo = photo?.let { { PhotoImage(it, null, Modifier.fillMaxSize(), alignment = AvatarFocus, use = PhotoUse.Face) } })
        SaidMark(said, waits)
    }
}

@Composable
private fun BoxScope.SaidMark(said: State<Float>, waits: Boolean) {
    val colors = AppTheme.template.colors
    Box(
        Modifier
            .align(Alignment.BottomEnd)
            .size(SettingsLayout.mark)
            .graphicsLayer {
                val shown = if (waits) 1f else said.value
                scaleX = shown
                scaleY = shown
                alpha = shown
            }
            .background(colors.surfaceSheet, CircleShape)
            .padding(SettingsLayout.markEdge)
            .background(if (waits) colors.surface3 else colors.primary, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            if (waits) AppIcons.Clock else AppIcons.CheckBold,
            contentDescription = null,
            tint = if (waits) colors.text2 else colors.onPrimary,
            modifier = Modifier.size(SettingsLayout.markIcon),
        )
    }
}

/** The dotted line between the two with the phone on it, lit from each side by its own yes. */
@Composable
private fun Wire(mine: State<Float>, theirs: State<Float>) {
    val colors = AppTheme.template.colors
    Box(
        Modifier.width(SettingsLayout.wire).height(SettingsLayout.side).drawBehind {
            val step = size.width / 2f / (SettingsLayout.DOTS + SettingsLayout.PHONE_DOTS)
            val radius = SettingsLayout.dot.toPx() / 2f
            for (dot in 0 until SettingsLayout.DOTS) {
                val out = (dot + 0.5f) * step
                for ((said, start) in listOf(mine to true, theirs to false)) {
                    val fromLeft = start == (layoutDirection == LayoutDirection.Ltr)
                    val at = Offset(if (fromLeft) out else size.width - out, center.y)
                    val lit = (said.value * SettingsLayout.DOTS - dot).coerceIn(0f, 1f)
                    drawCircle(colors.lineStrong, radius, at, alpha = 1f - lit)
                    drawCircle(colors.primary, radius, at, alpha = lit)
                }
            }
        },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(SettingsLayout.phone).background(colors.surface2, CircleShape), contentAlignment = Alignment.Center) {
            Icon(AppIcons.Phone, contentDescription = null, tint = colors.text3, modifier = Modifier.size(SettingsLayout.phoneIcon))
            Box(
                Modifier.fillMaxSize().graphicsLayer { alpha = minOf(mine.value, theirs.value) }.background(colors.primary, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(AppIcons.Phone, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(SettingsLayout.phoneIcon))
            }
        }
    }
}

/** [CallSettingsState.line], said to TalkBack whenever it changes. */
@Composable
private fun StandsAt(state: CallSettingsState, name: String) {
    val t = AppTheme.template
    val good = state.line == R.string.call_settings_both
    Text(
        if (state.line == R.string.call_settings_waiting) brandString(state.line, name) else brandString(state.line),
        style = (if (good) t.type.bodyStrong else t.type.body).evenLines(),
        color = if (state.failed) t.colors.error else if (good) t.colors.text else t.colors.text2,
        textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().padding(top = Space.md).testTag(CallTags.CONSENT_LINE).semantics { liveRegion = LiveRegionMode.Polite },
    )
}

/** What the phone still has to be told before a call can ring on it, and the button that opens that. */
@Composable
private fun Readiness(@StringRes text: Int, @StringRes action: Int, onClick: () -> Unit) {
    val t = AppTheme.template
    Row(
        Modifier
            .fillMaxWidth()
            .padding(top = Space.sm)
            .background(t.colors.surface2, RoundedCornerShape(t.radii.tile))
            .padding(Space.lg),
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        IconTile(AppIcons.Bell, t.tints.sand)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.md)) {
            Text(brandString(text), style = t.type.bodySm.evenLines(), color = t.colors.text)
            SecondaryButton(brandString(action), onClick = onClick, small = true)
        }
    }
}

/** Both said yes: the calls themselves, beside each other where their words fit. */
@Composable
private fun CallNow(switches: CallSwitches, onCall: (CallKind) -> Unit) {
    BoxWithConstraints(Modifier.fillMaxWidth().padding(top = Space.lg)) {
        val voice: @Composable (Modifier) -> Unit = {
            PrimaryButton(brandString(R.string.call_settings_voice), onClick = { onCall(CallKind.Audio) }, modifier = it, medium = true, icon = AppIcons.Phone)
        }
        val video: @Composable (Modifier) -> Unit = {
            if (switches.audio) {
                val ink = AppTheme.template.colors.text
                SecondaryButton(brandString(R.string.call_settings_video), onClick = { onCall(CallKind.Video) }, modifier = it, medium = true) {
                    Icon(AppIcons.Video, contentDescription = null, tint = ink, modifier = Modifier.size(SettingsLayout.buttonIcon))
                }
            } else {
                PrimaryButton(brandString(R.string.call_settings_video), onClick = { onCall(CallKind.Video) }, modifier = it, medium = true, icon = AppIcons.Video)
            }
        }
        val kinds = listOfNotNull(voice.takeIf { switches.audio }, video.takeIf { switches.video })
        if (maxWidth / LocalDensity.current.fontScale >= SettingsLayout.twoButtons) {
            Row(horizontalArrangement = Arrangement.spacedBy(Space.md)) { kinds.forEach { it(Modifier.weight(1f)) } }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(Space.sm)) { kinds.forEach { it(Modifier) } }
        }
    }
}

private object SettingsLayout {
    val side = 78.dp
    val face = 66.dp
    val ring = 2.5.dp
    val dash = 5.dp
    val mark = 26.dp
    val markEdge = 2.dp
    val markIcon = 13.dp

    /** The line between the two: its dots on each side, and how many of them the phone hides. */
    val wire = 104.dp
    val dot = 4.dp
    const val DOTS = 3
    const val PHONE_DOTS = 3
    val phone = 44.dp
    val phoneIcon = 20.dp
    val buttonIcon = 20.dp

    /** The least room, at the usual text size, in which two buttons stand beside each other. */
    val twoButtons = 260.dp
}
