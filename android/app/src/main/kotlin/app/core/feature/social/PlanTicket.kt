package app.core.feature.social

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
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.feature.card.distanceText
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.ChatClockText
import app.core.feature.safety.dayWord
import app.core.i18n.brandPlural
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.model.Photo
import app.core.model.PlanRequestStatus
import app.core.model.PlanStatus
import app.core.model.SocialPlan
import app.core.ui.components.Avatar
import app.core.ui.components.evenLines
import app.core.ui.components.pressScale
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import app.core.ui.theme.outerShadow
import java.time.LocalDate

/** Where a plan stands with whoever reads it: what closed it, then what they said about it themselves, then its places. */
internal enum class TicketState { Open, Full, Asked, Going, Declined, Cancelled, Ended }

internal val SocialPlan.ticketState: TicketState
    get() = when {
        status == PlanStatus.Cancelled -> TicketState.Cancelled
        status == PlanStatus.Ended -> TicketState.Ended
        myRequest == PlanRequestStatus.Accepted -> TicketState.Going
        myRequest == PlanRequestStatus.Pending -> TicketState.Asked
        myRequest == PlanRequestStatus.Declined -> TicketState.Declined
        status == PlanStatus.Full -> TicketState.Full
        else -> TicketState.Open
    }

/** Whether it still takes place: neither called off nor over. */
internal val SocialPlan.takesPlace: Boolean get() = status == PlanStatus.Open || status == PlanStatus.Full

/**
 * A plan as a ticket: the day on the stub in the colour of what it is for,
 * and, over the line where it tears, what it is, when and roughly where, who
 * is hosting and how many places are still free. Where it stands reads
 * without its colour: a mark and a word at the top, the places filled, one's
 * own among them, and a stub that has come off once it is called off.
 *
 * [guests] are the faces of those coming, where the reader may know them
 * (their own plan); [own] is the reader's face, for the place that is theirs.
 * TalkBack reads the whole ticket as one sentence ([planSentence]).
 */
@Composable
internal fun PlanTicket(
    plan: SocialPlan,
    label: String?,
    clock: ChatClockText,
    today: LocalDate,
    modifier: Modifier = Modifier,
    own: Photo? = null,
    guests: List<Photo?> = emptyList(),
    onOpen: (() -> Unit)? = null,
) {
    val t = AppTheme.template
    val state = plan.ticketState
    val tint = t.purposeTint(plan.purpose)
    val torn = state == TicketState.Cancelled
    val sentence = planSentence(plan, label, clock, today)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    val stub = TicketLayout.stub * LocalDensity.current.fontScale.coerceIn(1f, TicketLayout.STUB_GROWS)
    val shape = remember(stub) { TicketShape(TicketLayout.corner, TicketLayout.notch, stub) }
    val look = stubLook(state, tint)
    val outwards = if (LocalLayoutDirection.current == LayoutDirection.Rtl) 1f else -1f
    Halves(
        stub,
        modifier
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            // The whole ticket's: it shows through the notches, as under paper.
            .outerShadow(RoundedCornerShape(TicketLayout.corner), t.shadows.cardShadow)
            .then(if (torn) Modifier else Modifier.clip(shape))
            .then(
                if (onOpen == null) {
                    Modifier
                } else {
                    Modifier.clickable(interaction, indication = null, role = Role.Button, onClickLabel = brandString(R.string.social_plan_open, isolate(plan.title)), onClick = onOpen)
                },
            )
            .clearAndSetSemantics { contentDescription = sentence },
        day = {
            DayStub(
                dateBlock(clock, clock.date(plan.startsAt), today),
                look.ink,
                Modifier
                    .graphicsLayer {
                        if (!torn) return@graphicsLayer
                        transformOrigin = TransformOrigin(if (outwards > 0f) 0f else 1f, 1f)
                        rotationZ = outwards * TicketLayout.TORN_DEGREES
                        translationX = outwards * TicketLayout.tornGap.toPx()
                    }
                    .ticketHalf(look.fill, t.colors.line, tearsAtEnd = true),
            )
        },
        words = {
            Column(
                Modifier
                    .ticketHalf(SolidColor(t.colors.surface1), t.colors.line, tearsAtEnd = false)
                    .then(if (torn) Modifier else Modifier.tearLine(t.colors.lineStrong))
                    .padding(horizontal = TicketLayout.padH, vertical = TicketLayout.padV),
            ) { TicketWords(plan, state, label, tint, clock, own, guests) }
        },
    )
}

/** What the plan is, when and where, and who is coming. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TicketWords(plan: SocialPlan, state: TicketState, label: String?, tint: Tint, clock: ChatClockText, own: Photo?, guests: List<Photo?>) {
    val t = AppTheme.template
    val over = state == TicketState.Cancelled || state == TicketState.Ended
    FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalArrangement = Arrangement.spacedBy(Space.xs),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Row(Modifier.padding(end = TicketLayout.labelEnd), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(TicketLayout.labelGap)) {
            val ink = if (over) t.colors.text3 else tint.ink
            Icon(purposeIcon(plan.purpose), contentDescription = null, tint = ink, modifier = Modifier.size(TicketLayout.labelIcon))
            if (label != null) Text(label, style = t.type.captionStrong, color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        StateMark(state)
    }
    WholeWords(
        isolate(plan.title),
        style = t.type.h3.evenLines().let { if (state == TicketState.Cancelled) it.copy(textDecoration = TextDecoration.LineThrough) else it },
        color = if (over) t.colors.text2 else t.colors.text,
        maxLines = 2,
        modifier = Modifier.padding(top = TicketLayout.titleTop),
    )
    WholeWords(whenAndWhere(plan, clock), t.type.bodySm.evenLines(), t.colors.text2, maxLines = 2)
    TicketPlaces(plan, state, tint, own, guests, Modifier.padding(top = TicketLayout.seatsTop))
}

/** Who asks for company, the places, and what they come to in words: beside them, or under them where too few would be seen. */
@Composable
private fun TicketPlaces(plan: SocialPlan, state: TicketState, tint: Tint, own: Photo?, guests: List<Photo?>, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val words = placesWords(plan, state)
    val said = wordsWidth(words)
    val large = LocalDensity.current.fontScale >= TicketLayout.LARGE_TEXT
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val room = maxWidth - TicketLayout.host - TicketLayout.hostGap * 2 - TicketLayout.edge
        val beside = placesIn(room - said - Space.sm)
        val places: @Composable (Int) -> Unit = { fit ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                val host = plan.host.photos.firstOrNull() ?: own.takeIf { plan.mine }
                Avatar(TicketLayout.host) { PhotoImage(host, null, Modifier.fillMaxSize(), use = PhotoUse.Face) }
                Spacer(Modifier.padding(horizontal = TicketLayout.hostGap).size(TicketLayout.edge, TicketLayout.hostLine).background(t.colors.lineStrong))
                Seats(plan, state, tint, own, guests, fit)
            }
        }
        if (words == null || large || beside < minOf(plan.capacity, TicketLayout.BESIDE)) {
            Column {
                places(placesIn(room))
                if (words != null) Text(words, style = t.type.captionStrong, color = placesInk(plan, t), modifier = Modifier.padding(top = Space.xs))
            }
        } else {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                places(beside)
                Text(words, style = t.type.captionStrong, color = placesInk(plan, t), maxLines = 1)
            }
        }
    }
}

/** How wide [words] are on one line. */
@Composable
private fun wordsWidth(words: String?): Dp {
    val measurer = rememberTextMeasurer()
    val style = AppTheme.template.type.captionStrong
    val width = remember(measurer, words, style) { if (words == null) 0 else measurer.measure(words, style, softWrap = false, maxLines = 1).size.width }
    return with(LocalDensity.current) { width.toDp() }
}

/** How many places stand side by side in [width]. */
private fun placesIn(width: Dp): Int = ((width + TicketLayout.seatGap) / (TicketLayout.seat + TicketLayout.seatGap)).toInt()

/** «ساعت ۷:۰۰ · ۴ کیلومتر · تهران», which breaks between two of them and never inside one. */
@Composable
private fun whenAndWhere(plan: SocialPlan, clock: ChatClockText): String {
    val number = rememberNumbers()
    val time = brandString(R.string.social_plan_at, clock.time(plan.startsAt))
    return listOfNotNull(time, distanceText(plan.distance, number), plan.city?.name?.takeIf { it.isNotBlank() }?.let(::isolate)).joinToString(BETWEEN) { it.inOnePiece() }
}

/** [this] with the spaces that do not break a line. */
internal fun String.inOnePiece(): String = replace(' ', '\u00A0')

/** What stands beside the places: how many are free, or, for its host, how many want one. */
@Composable
private fun placesWords(plan: SocialPlan, state: TicketState): String? {
    val number = rememberNumbers()
    val waiting = plan.pending ?: 0
    return when {
        state == TicketState.Cancelled || state == TicketState.Ended || state == TicketState.Declined -> null
        plan.mine && waiting > 0 -> brandPlural(R.plurals.social_plan_waiting, waiting, number(waiting))
        plan.seatsLeft > 0 -> brandPlural(R.plurals.social_plan_seats_left, plan.seatsLeft, number(plan.seatsLeft))
        else -> null
    }
}

private fun placesInk(plan: SocialPlan, t: AppTemplate): Color = if (plan.mine && (plan.pending ?: 0) > 0) t.colors.primary else t.colors.text2

/** Where the plan stands, as a mark and a word; an open one says it with its free places alone. */
@Composable
private fun StateMark(state: TicketState) {
    val t = AppTheme.template
    val quiet = Tint(t.colors.surface2, t.colors.text2)
    val (text, icon, tint) = when (state) {
        TicketState.Open -> return
        TicketState.Full -> Triple(R.string.social_plan_full, AppIcons.People, quiet)
        TicketState.Asked -> Triple(R.string.social_plan_request_pending, AppIcons.Clock, t.tints.violet)
        TicketState.Going -> Triple(R.string.social_plan_request_accepted, AppIcons.CheckBold, t.tints.mint)
        TicketState.Declined -> Triple(R.string.social_plan_request_declined, AppIcons.Minus, quiet)
        TicketState.Cancelled -> Triple(R.string.social_plan_cancelled, AppIcons.CloseBold, Tint(t.colors.errorTint, t.colors.error))
        TicketState.Ended -> Triple(R.string.social_plan_ended, AppIcons.CheckBold, quiet)
    }
    IconPill(brandString(text), icon, tint)
}

/** A short word on its colour, with a small icon before it. */
@Composable
internal fun IconPill(text: String, icon: ImageVector, tint: Tint, modifier: Modifier = Modifier) {
    Row(
        modifier.background(tint.fill, CircleShape).padding(horizontal = TicketLayout.pillH, vertical = TicketLayout.pillV),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TicketLayout.pillGap),
    ) {
        Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(TicketLayout.pillIcon))
        Text(text, style = AppTheme.template.type.captionStrong, color = tint.ink, maxLines = 1)
    }
}

/** Whose place it is: a guest's (with their face where it is known), the reader's, one the reader has asked for, or nobody's yet. */
private sealed interface Seat {
    data class Taken(val face: Photo?) : Seat

    data class Mine(val face: Photo?) : Seat

    data class AskedFor(val face: Photo?) : Seat

    data object Free : Seat
}

private fun seatsOf(plan: SocialPlan, state: TicketState, own: Photo?, guests: List<Photo?>): List<Seat> {
    val going = plan.going.coerceIn(0, plan.capacity)
    val mine = if (state == TicketState.Going && going > 0) 1 else 0
    return buildList {
        if (mine == 1) add(Seat.Mine(own))
        repeat(going - mine) { add(Seat.Taken(guests.getOrNull(it))) }
        if (state == TicketState.Asked && going < plan.capacity) add(Seat.AskedFor(own))
        while (size < plan.capacity) add(Seat.Free)
    }
}

/** The places as small rounds, as many as [fit]; the last then counts the rest. */
@Composable
private fun Seats(plan: SocialPlan, state: TicketState, tint: Tint, own: Photo?, guests: List<Photo?>, fit: Int) {
    val t = AppTheme.template
    val number = rememberNumbers()
    val seats = seatsOf(plan, state, own, guests)
    val shown = if (seats.size <= fit) seats else seats.take((fit - 1).coerceAtLeast(0))
    Row(horizontalArrangement = Arrangement.spacedBy(TicketLayout.seatGap)) {
        shown.forEach { SeatRound(it, tint) }
        val rest = seats.drop(shown.size)
        if (rest.isNotEmpty()) {
            // Places nobody has yet keep their dashes, however many of them stand here.
            val look = if (rest.all { it == Seat.Free }) Modifier.dashedRound(t.colors.outline) else Modifier.background(t.colors.surface2, CircleShape)
            Box(Modifier.size(TicketLayout.seat).then(look), contentAlignment = Alignment.Center) {
                // Drawn, not read: it stays inside its round whatever the letters' size.
                val size = with(LocalDensity.current) { TicketLayout.restSize.toSp() }
                Text("+${number(rest.size)}", style = t.type.captionStrong.copy(fontSize = size), color = t.colors.text2, maxLines = 1, softWrap = false)
            }
        }
    }
}

/** One place, [size] wide. */
@Composable
private fun SeatRound(seat: Seat, tint: Tint, size: Dp = TicketLayout.seat) {
    val t = AppTheme.template
    when (seat) {
        is Seat.Taken -> SeatFace(seat.face, tint.fill, tint.ink, size)
        is Seat.Mine -> Box(Modifier.size(size).background(t.paints.primaryRing, CircleShape).padding(TicketLayout.mineRing)) {
            SeatFace(seat.face, t.colors.primaryTint, t.colors.primary, size - TicketLayout.mineRing * 2)
        }
        is Seat.AskedFor -> Box(Modifier.size(size).dashedRound(t.colors.primary), contentAlignment = Alignment.Center) {
            Icon(AppIcons.Person, contentDescription = null, tint = t.colors.primary, modifier = Modifier.size(size * 0.54f))
        }
        Seat.Free -> Box(Modifier.size(size).dashedRound(t.colors.outline))
    }
}

/** A face, or the app's silhouette on its colour: never a letter. */
@Composable
private fun SeatFace(face: Photo?, ground: Color, ink: Color, size: Dp) {
    Box(Modifier.size(size).clip(CircleShape).background(ground), contentAlignment = Alignment.Center) {
        if (face != null) {
            PhotoImage(face, null, Modifier.fillMaxSize(), use = PhotoUse.Face)
        } else {
            Icon(AppIcons.Person, contentDescription = null, tint = ink, modifier = Modifier.size(size * 0.54f))
        }
    }
}

private fun Modifier.dashedRound(color: Color): Modifier = drawBehind {
    val width = TicketLayout.dashWidth.toPx()
    val dash = PathEffect.dashPathEffect(floatArrayOf(TicketLayout.seatDash.toPx(), TicketLayout.seatDash.toPx()))
    drawCircle(color, size.minDimension / 2f - width / 2f, style = Stroke(width, pathEffect = dash))
}

/** Places to fill in the hand of a ticket: the host's silhouette or face, then [places] empty rounds. A new plan shows how many it asks for with it. */
@Composable
internal fun PlacesToFill(host: Photo?, places: Int, tint: Tint, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    BoxWithConstraints(modifier) {
        val gap = TicketLayout.seatGap
        val size = ((maxWidth - gap * places) / (places + 1)).coerceAtMost(TicketLayout.bigSeat)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(size).background(t.paints.primaryRing, CircleShape).padding(TicketLayout.mineRing)) {
                SeatFace(host, tint.fill, tint.ink, size - TicketLayout.mineRing * 2)
            }
            repeat(places) { Box(Modifier.size(size).dashedRound(t.colors.outline)) }
        }
    }
}

/** A day as a ticket and the strip of days write it: the day in words, its number, its month. */
internal class DateBlock(val top: String, val day: String, val month: String)

@Composable
internal fun dateBlock(clock: ChatClockText, date: LocalDate, today: LocalDate): DateBlock {
    val near = date == today || date == today.plusDays(1)
    val short = clock.shortDay(date)
    return DateBlock(
        top = if (near) dayWord(clock, date, today) else clock.weekday(date),
        day = short.substringBefore(' '),
        month = short.substringAfter(' ', missingDelimiterValue = ""),
    )
}

/** The stub: the day large between its name and its month. */
@Composable
private fun DayStub(block: DateBlock, ink: Color, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Column(modifier.fillMaxSize().padding(horizontal = Space.xs), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(block.top, style = t.type.captionStrong, color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
        Text(block.day, style = t.type.h1.copy(fontSize = TicketLayout.dayText, lineHeight = TicketLayout.dayLine), color = ink, maxLines = 1)
        Text(block.month, style = t.type.captionStrong, color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
    }
}

private class StubLook(val fill: Brush, val ink: Color)

/** The stub's colour: what the plan is for; the app's main colour once the reader is going; grey where there is no way in. */
@Composable
private fun stubLook(state: TicketState, tint: Tint): StubLook {
    val t = AppTheme.template
    return when (state) {
        TicketState.Open, TicketState.Asked -> StubLook(SolidColor(tint.fill), tint.ink)
        TicketState.Going -> StubLook(t.paints.primaryFill, t.colors.onPrimary)
        TicketState.Full, TicketState.Declined, TicketState.Cancelled, TicketState.Ended -> StubLook(SolidColor(t.colors.surface2), t.colors.text2)
    }
}

/**
 * The ticket in one sentence, for TalkBack: «جمعه کوه. ورزش. جمعه ۲۲ آذر،
 * ساعت ۷:۰۰. ۴ کیلومتر، تهران. میزبان: علی، ۳۰. ۱ از ۴ نفر میان.»
 */
@Composable
internal fun planSentence(plan: SocialPlan, label: String?, clock: ChatClockText, today: LocalDate): String {
    val number = rememberNumbers()
    val comma = comma()
    val state = plan.ticketState
    val time = listOf(dayWord(clock, clock.date(plan.startsAt), today), brandString(R.string.social_plan_at, clock.time(plan.startsAt)))
    val place = listOfNotNull(distanceText(plan.distance, number), plan.city?.name?.takeIf { it.isNotBlank() }?.let(::isolate))
    val host = listOfNotNull(isolate(plan.host.name), plan.host.age?.let(number)).joinToString(comma)
    val waiting = plan.pending ?: 0
    val word = when (state) {
        TicketState.Open -> null
        TicketState.Full -> R.string.social_plan_full
        TicketState.Asked -> R.string.social_plan_request_pending
        TicketState.Going -> R.string.social_plan_request_accepted
        TicketState.Declined -> R.string.social_plan_request_declined
        TicketState.Cancelled -> R.string.social_plan_cancelled
        TicketState.Ended -> R.string.social_plan_ended
    }
    val alive = state != TicketState.Cancelled && state != TicketState.Ended
    return listOfNotNull(
        isolate(plan.title),
        word?.let { brandString(it) },
        label,
        time.joinToString(comma),
        place.joinToString(comma).takeIf { it.isNotEmpty() },
        if (plan.mine) brandString(R.string.social_plans_hosting) else brandString(R.string.social_plan_host, host),
        if (alive) brandString(R.string.social_plan_going, number(plan.going), number(plan.capacity)) else null,
        if (alive && plan.mine && waiting > 0) brandPlural(R.plurals.social_plan_waiting, waiting, number(waiting)) else null,
    ).joinToString(". ")
}

/** A ticket that is not here yet, in its own shape. */
@Composable
internal fun TicketSkeleton(modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val stub = TicketLayout.stub
    Halves(
        stub,
        modifier.outerShadow(RoundedCornerShape(TicketLayout.corner), t.shadows.cardShadow),
        day = {
            Column(
                Modifier.ticketHalf(SolidColor(t.colors.surface2), t.colors.line, tearsAtEnd = true).fillMaxSize(),
                verticalArrangement = Arrangement.spacedBy(Space.sm, Alignment.CenterVertically),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(Modifier.size(TicketLayout.waitWord, TicketLayout.waitLine).skeleton(CircleShape))
                Box(Modifier.size(TicketLayout.waitDay).skeleton(RoundedCornerShape(t.radii.xs)))
                Box(Modifier.size(TicketLayout.waitWord, TicketLayout.waitLine).skeleton(CircleShape))
            }
        },
        words = {
            Column(
                Modifier
                    .ticketHalf(SolidColor(t.colors.surface1), t.colors.line, tearsAtEnd = false)
                    .tearLine(t.colors.lineStrong)
                    .padding(horizontal = TicketLayout.padH, vertical = TicketLayout.padV + Space.xs),
                verticalArrangement = Arrangement.spacedBy(TicketLayout.waitGap),
            ) {
                Box(Modifier.size(TicketLayout.waitLabel, TicketLayout.waitLine).skeleton(CircleShape))
                Box(Modifier.fillMaxWidth(TicketLayout.WAIT_TITLE).height(TicketLayout.waitTitle).skeleton(CircleShape))
                Box(Modifier.fillMaxWidth(TicketLayout.WAIT_WHERE).height(TicketLayout.waitLine).skeleton(CircleShape))
                Row(horizontalArrangement = Arrangement.spacedBy(TicketLayout.seatGap), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(TicketLayout.host).skeleton(CircleShape))
                    Spacer(Modifier.width(Space.sm))
                    repeat(TicketLayout.WAIT_SEATS) { Box(Modifier.size(TicketLayout.seat).skeleton(CircleShape)) }
                }
            }
        },
    )
}

/** The two halves side by side, both as tall as the words need: the stub [stub] wide, and the rest. */
@Composable
private fun Halves(stub: Dp, modifier: Modifier, day: @Composable () -> Unit, words: @Composable () -> Unit) {
    Layout(contents = listOf(day, words), modifier = modifier.fillMaxWidth()) { (days, rest), constraints ->
        val width = constraints.maxWidth
        val stubWidth = stub.roundToPx()
        val body = rest.single().measure(Constraints.fixedWidth((width - stubWidth).coerceAtLeast(0)))
        val date = days.single().measure(Constraints.fixed(stubWidth, body.height))
        layout(width, body.height) {
            date.placeRelative(0, 0)
            body.placeRelative(stubWidth, 0)
        }
    }
}

/** A whole ticket's outline: round corners, and a notch above and below the line where the [stub] tears off. */
private class TicketShape(private val corner: Dp, private val notch: Dp, private val stub: Dp) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline = with(density) {
        val tear = stub.roundToPx().toFloat().let { if (layoutDirection == LayoutDirection.Rtl) size.width - it else it }
        val card = Path().apply { addRoundRect(RoundRect(Rect(Offset.Zero, size), CornerRadius(corner.toPx()))) }
        val notches = Path().apply {
            addOval(Rect(Offset(tear, 0f), notch.toPx()))
            addOval(Rect(Offset(tear, size.height), notch.toPx()))
        }
        Outline.Generic(Path().apply { op(card, notches, PathOperation.Difference) })
    }
}

/** Half a ticket on [fill], its [line] all round but where it tears. */
private fun Modifier.ticketHalf(fill: Brush, line: Color, tearsAtEnd: Boolean): Modifier = drawWithCache {
    val onRight = tearsAtEnd == (layoutDirection == LayoutDirection.Ltr)
    val half = halfOutline(size, TicketLayout.corner.toPx(), TicketLayout.notch.toPx(), onRight)
    // Drawn twice as wide and cut at the edge: a hairline inside it.
    val edge = Stroke(TicketLayout.edge.toPx() * 2)
    onDrawBehind {
        drawPath(half, fill)
        clipPath(half) { drawPath(half, line, style = edge) }
    }
}

/** From notch to notch by way of the two round corners, open where it tears; [onRight] says on which side that is. */
private fun halfOutline(size: Size, corner: Float, notch: Float, onRight: Boolean): Path = Path().apply {
    val w = size.width
    val h = size.height
    moveTo(w, notch)
    arcTo(Rect(Offset(w, 0f), notch), 90f, 90f, forceMoveTo = false)
    lineTo(corner, 0f)
    arcTo(Rect(Offset(corner, corner), corner), 270f, -90f, forceMoveTo = false)
    lineTo(0f, h - corner)
    arcTo(Rect(Offset(corner, h - corner), corner), 180f, -90f, forceMoveTo = false)
    lineTo(w - notch, h)
    arcTo(Rect(Offset(w, h), notch), 180f, 90f, forceMoveTo = false)
    if (!onRight) {
        transform(
            Matrix().apply {
                translate(w, 0f)
                scale(-1f, 1f)
            },
        )
    }
}

/** Where it tears, from notch to notch. */
private fun Modifier.tearLine(color: Color): Modifier = drawBehind {
    val x = if (layoutDirection == LayoutDirection.Rtl) size.width else 0f
    val from = (TicketLayout.notch + TicketLayout.tearInset).toPx()
    drawLine(
        color,
        Offset(x, from),
        Offset(x, size.height - from),
        strokeWidth = TicketLayout.dashWidth.toPx(),
        cap = StrokeCap.Round,
        pathEffect = PathEffect.dashPathEffect(floatArrayOf(TicketLayout.tearDash.toPx(), TicketLayout.tearGap.toPx())),
    )
}

/** A plan's ticket (dp). */
internal object TicketLayout {
    val corner = 22.dp
    val notch = 8.dp
    val edge = 1.dp
    val stub = 80.dp

    /** The stub grows with the letters, but not past a third of a small phone. */
    const val STUB_GROWS = 1.3f

    /** From this letter size on the words about the places stand under them; so they do where fewer places than this would be seen beside them. */
    const val LARGE_TEXT = 1.2f
    const val BESIDE = 3
    val padH = 14.dp
    val padV = 12.dp
    val dayText = 32.sp
    val dayLine = 40.sp
    val labelIcon = 16.dp
    val labelGap = 5.dp

    /** Kept free between what it is for and where it stands. */
    val labelEnd = 6.dp
    val titleTop = 4.dp
    val seatsTop = 10.dp
    val host = 32.dp
    val hostGap = 10.dp
    val hostLine = 18.dp
    val seat = 24.dp
    val bigSeat = 40.dp
    val seatGap = 5.dp
    val seatDash = 3.dp
    val dashWidth = 1.5.dp
    val mineRing = 2.dp
    val restSize = 10.dp
    val tearInset = 5.dp
    val tearDash = 4.dp
    val tearGap = 5.dp
    const val TORN_DEGREES = 5f
    val tornGap = 3.dp
    val pillH = 8.dp
    val pillV = 3.dp
    val pillGap = 4.dp
    val pillIcon = 12.dp
    val waitWord = 40.dp
    val waitLine = 11.dp
    val waitDay = 34.dp
    val waitLabel = 74.dp
    val waitTitle = 17.dp
    val waitGap = 11.dp
    const val WAIT_TITLE = 0.75f
    const val WAIT_WHERE = 0.55f
    const val WAIT_SEATS = 3
}
