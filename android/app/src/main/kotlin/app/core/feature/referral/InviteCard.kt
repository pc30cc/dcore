package app.core.feature.referral

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PointMode
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.i18n.brandString
import app.core.ui.components.buttonShape
import app.core.ui.components.evenLines
import app.core.ui.components.heartPath
import app.core.ui.components.pressScale
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * The invitation on Home: a ticket lying on its side, with a heart on the
 * stub at its end. It says what there is and nothing about gifts: those are
 * read on the page, where they are the server's own.
 */
@Composable
internal fun InviteCard(onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed, 0.98f)
    val shape = remember(t.radii.card) { LyingTicket(t.radii.card, CardLayout.stub) }
    val (from, to) = t.tints.violet.fill to t.tints.rose.fill
    Row(
        modifier
            .fillMaxWidth()
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onOpen)
            .testTag(CARD_TAG)
            .drawWithCache {
                val rtl = layoutDirection == LayoutDirection.Rtl
                val stub = CardLayout.stub.toPx()
                val tear = if (rtl) stub else size.width - stub
                val ground = Brush.linearGradient(if (rtl) listOf(to, from) else listOf(from, to), Offset.Zero, Offset(size.width, size.height * 0.4f))
                val edge = CardLayout.notch.toPx() + CardLayout.hole.toPx() * 1.5f
                val holes = generateSequence(edge) { it + CardLayout.holeEvery.toPx() }.takeWhile { it <= size.height - edge }.map { Offset(tear, it) }.toList()
                val middle = Offset(if (rtl) stub / 2f else size.width - stub / 2f, size.height / 2f)
                onDrawBehind {
                    drawRect(ground)
                    drawPoints(holes, PointMode.Points, t.tints.rose.ink, strokeWidth = CardLayout.hole.toPx(), cap = StrokeCap.Round, alpha = 0.5f)
                    stamp(middle, t.paints.likeFill)
                }
            }
            .heightIn(min = CardLayout.height)
            .padding(start = Space.lgx, end = CardLayout.stub + Space.md, top = Space.md, bottom = Space.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.xxs)) {
            Text(brandString(R.string.invite_row), style = t.type.h3.evenLines(), color = t.colors.text)
            Text(brandString(R.string.invite_row_line), style = t.type.bodySm.evenLines(), color = t.colors.text2)
        }
    }
}

/** A heart in a ring of dots, as a stamp on the stub at [at]. */
private fun DrawScope.stamp(at: Offset, fill: Brush) {
    val ring = CardLayout.ring.toPx()
    val dots = List(STAMP_DOTS) { i -> (i * 2 * PI / STAMP_DOTS).toFloat().let { Offset(ring * cos(it), ring * sin(it)) } }
    val side = CardLayout.heart.toPx()
    translate(at.x, at.y) {
        rotate(STAMP_LEAN, Offset.Zero) {
            scale(ring * 1.2f, ring * 1.2f, Offset.Zero) {
                drawPoints(dots.map { it / (ring * 1.2f) }, PointMode.Points, fill, strokeWidth = CardLayout.dot.toPx() / (ring * 1.2f), cap = StrokeCap.Round)
            }
            translate(0f, side * 0.03f) { scale(side, side, Offset.Zero) { drawPath(heartPath(), fill) } }
        }
    }
}

/** A ticket on its side: round corners, and a notch out of the upper and the lower edge where the stub at its end tears off. */
private class LyingTicket(private val corner: Dp, private val stub: Dp) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline = with(density) {
        val r = corner.toPx().coerceAtMost(size.height / 2f)
        val notch = CardLayout.notch.toPx()
        val (w, h) = size.width to size.height
        val tear = if (layoutDirection == LayoutDirection.Rtl) stub.toPx() else w - stub.toPx()
        Outline.Generic(
            Path().apply {
                moveTo(r, 0f)
                lineTo(tear - notch, 0f)
                arcTo(Rect(Offset(tear, 0f), notch), 180f, -180f, false)
                lineTo(w - r, 0f)
                arcTo(Rect(Offset(w - r, r), r), -90f, 90f, false)
                lineTo(w, h - r)
                arcTo(Rect(Offset(w - r, h - r), r), 0f, 90f, false)
                lineTo(tear + notch, h)
                arcTo(Rect(Offset(tear, h), notch), 0f, -180f, false)
                lineTo(r, h)
                arcTo(Rect(Offset(r, h - r), r), 90f, 90f, false)
                lineTo(0f, r)
                arcTo(Rect(Offset(r, r), r), 180f, 90f, false)
                close()
            },
        )
    }
}

/**
 * «هنوز اول راهیم؛ دوستات رو دعوت کن»: one quiet line for the place where
 * Discover has nobody left, which in a young city comes early. [onInvite] is
 * null while invites are off, and the panel can leave the line out; then
 * there is nothing here.
 */
@Composable
fun InviteLine(onInvite: (() -> Unit)?, modifier: Modifier = Modifier) {
    if (onInvite == null || !rememberControl(AppControls.InviteDeckLine)) return
    val t = AppTheme.template
    Row(
        modifier
            .heightIn(min = Space.minTouch)
            .clip(buttonShape())
            .clickable(role = Role.Button, onClick = onInvite)
            .testTag(LINE_TAG)
            .padding(horizontal = Space.md, vertical = Space.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.sm, Alignment.CenterHorizontally),
    ) {
        Icon(InviteIcons.Ticket, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(CardLayout.mark))
        Text(brandString(R.string.invite_early), style = t.type.bodySm.evenLines(), color = t.colors.text2, modifier = Modifier.weight(1f, fill = false))
    }
}

/** The card on Home and the line in Discover, for tests. */
internal const val CARD_TAG = "invite.card"
internal const val LINE_TAG = "invite.line"

private const val STAMP_DOTS = 22
private const val STAMP_LEAN = -12f

private object CardLayout {
    val height = 96.dp
    val stub = 92.dp
    val notch = 8.dp
    val hole = 3.dp
    val holeEvery = 8.dp
    val ring = 27.dp
    val dot = 2.6.dp
    val heart = 26.dp
    val mark = 20.dp
}
