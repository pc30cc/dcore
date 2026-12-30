package app.core.feature.social

import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.card.LocalOwnProfile
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.feature.chat.ChatClockText
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.feature.likes.HeartRefreshBox
import app.core.feature.match.MatchPhoto
import app.core.feature.match.ownMatchPhoto
import app.core.feature.safety.dayWord
import app.core.i18n.brandPlural
import app.core.i18n.brandString
import app.core.model.MyPlans
import app.core.model.Photo
import app.core.model.PlanRequestStatus
import app.core.model.SocialCard
import app.core.model.SocialPlan
import app.core.ui.components.CountBadge
import app.core.ui.components.EmptyState
import app.core.ui.components.IconTile
import app.core.ui.components.PrimaryButton
import app.core.ui.components.QuietAction
import app.core.ui.components.QuietActions
import app.core.ui.components.pressScale
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import java.time.LocalDate

/**
 * Others' plans near this account as tickets, soonest first. This account's
 * own plans are one card over them, warm while somebody waits for an answer
 * there, and «برنامه‌ی تازه» floats over the list's end. Without a plan the
 * page says so and offers to post the first one, or everybody's while only
 * one purpose is shown ([onAll]).
 */
@Composable
internal fun PlansList(
    plans: PlansUiState,
    labels: Map<Int, String>,
    onOpen: (SocialPlan) -> Unit,
    onNew: () -> Unit,
    onMine: () -> Unit,
    onMore: () -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
    /** The header over the page. */
    top: Dp = 0.dp,
    list: LazyListState = rememberLazyListState(),
    own: SocialCard? = null,
    /** Something this account has to know first. */
    lead: (@Composable () -> Unit)? = null,
    onRefresh: () -> Unit = onRetry,
    onAll: () -> Unit = {},
) {
    val clock = rememberChatClock()
    val today = rememberToday(rememberMinuteNow())
    val mine = plans.mine?.takeIf { it.hosting.isNotEmpty() || it.joined.isNotEmpty() }
    val cards = listOfNotNull(lead, mine?.let { { OwnPlansCard(it, clock, today, onMine) } })
    HeartRefreshBox(plans.refreshing, onRefresh, modifier.fillMaxSize(), below = top) {
        StandingPages(standing(plans.status, plans.plans.isEmpty()), Modifier.fillMaxSize()) { now ->
            when (now) {
                Standing.Waiting, Standing.Listed -> Tickets(plans, labels, clock, today, own?.photos?.firstOrNull(), top, list, cards, onOpen, onMore)
                Standing.Nobody -> Box(Modifier.padding(top = top)) { PageSays(cardsOver(cards)) { NoPlans(plans.purpose != null, onNew, onAll) } }
                Standing.Offline, Standing.Failed -> Box(Modifier.padding(top = top)) { PageSays { NotRead(now, onRetry) } }
            }
        }
        // The empty page offers it itself, and a page that could not be read has something else to do first.
        if (standing(plans.status, plans.plans.isEmpty()) in NEW_PLAN_FLOATS) NewPlanBar(onNew, Modifier.align(Alignment.BottomCenter))
    }
}

private val NEW_PLAN_FLOATS = setOf(Standing.Waiting, Standing.Listed)

@Composable
private fun Tickets(
    plans: PlansUiState,
    labels: Map<Int, String>,
    clock: ChatClockText,
    today: LocalDate,
    own: Photo?,
    top: Dp,
    list: LazyListState,
    cards: List<@Composable () -> Unit>,
    onOpen: (SocialPlan) -> Unit,
    onMore: () -> Unit,
) {
    val waiting = plans.plans.isEmpty()
    val loading = brandString(R.string.ui_loading)
    ReadOn(
        plans.nextCursor,
        plans.moreFailed,
        lastSeen = { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index },
        count = { list.layoutInfo.totalItemsCount },
        onMore,
    )
    LazyColumn(
        state = list,
        modifier = Modifier
            .fillMaxSize()
            .testTag(PLANS_TAG)
            .then(if (waiting) Modifier.semantics { contentDescription = loading } else Modifier),
        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = top + SocialListLayout.first, bottom = pageEnd() + NEW_PLAN_ROOM),
        verticalArrangement = Arrangement.spacedBy(SocialListLayout.gap),
        userScrollEnabled = !waiting,
    ) {
        items(cards.size, key = { "card:${cards.size - it}" }, contentType = { "card" }) { Box(rowMotion()) { cards[it]() } }
        if (waiting) {
            items(SocialListLayout.TICKETS, key = { "place:$it" }, contentType = { "place" }) { place ->
                TicketSkeleton(rowMotion().then(if (place == 0) Modifier.testTag(SKELETON_TAG) else Modifier))
            }
        } else {
            items(plans.plans, key = { it.id }, contentType = { "plan" }) { plan ->
                PlanTicket(plan, labels[plan.purpose], clock, today, rowMotion().testTag(PLAN_ROW_TAG + plan.id), own = own, onOpen = { onOpen(plan) })
            }
            if (plans.nextCursor != null) item(key = "more", contentType = "more") { MoreRow(plans.moreFailed, onMore) }
        }
    }
}

@Composable
private fun LazyItemScope.rowMotion(): Modifier {
    val ms = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.SHORT_MS
    return Modifier.animateItem(fadeInSpec = tween(ms), placementSpec = placeMotion(), fadeOutSpec = tween(ms))
}

/** What stands over a page that has no list, as it stands over the list. */
internal fun cardsOver(cards: List<@Composable () -> Unit>): (@Composable () -> Unit)? {
    if (cards.isEmpty()) return null
    return { Column(Modifier.padding(top = SocialListLayout.first), verticalArrangement = Arrangement.spacedBy(SocialListLayout.gap)) { cards.forEach { it() } } }
}

/** No plan yet: the first one could be the reader's. */
@Composable
private fun NoPlans(narrowed: Boolean, onNew: () -> Unit, onAll: () -> Unit) {
    EmptyState(
        brandString(R.string.social_plans_empty),
        // What a first plan could be says nothing about the one purpose that is looked at.
        body = if (narrowed) null else brandString(R.string.social_plans_empty_body),
        action = brandString(R.string.social_plan_new),
        onAction = onNew,
        photo = R.drawable.empty_plans,
        more = if (narrowed) ({ QuietActions { QuietAction(brandString(R.string.social_show_all), onAll) } }) else null,
    )
}

/** «برنامه‌ی تازه» over a soft end of the page: in reach whatever is scrolled under it. */
@Composable
private fun NewPlanBar(onNew: () -> Unit, modifier: Modifier = Modifier) {
    val ground = AppTheme.template.colors.bg
    Box(
        modifier
            .fillMaxWidth()
            .background(Brush.verticalGradient(0f to ground.copy(alpha = 0f), 0.36f to ground.copy(alpha = 0.8f), 0.6f to ground))
            .padding(start = Space.gutter, end = Space.gutter, top = PlansLayout.barFade, bottom = pageEnd() - PlansLayout.barLower),
    ) { PrimaryButton(brandString(R.string.social_plan_new), onNew, Modifier.testTag(PLAN_NEW_TAG)) }
}

/** This account's own plans in one card: how many want to come, else what is next. */
@Composable
private fun OwnPlansCard(mine: MyPlans, clock: ChatClockText, today: LocalDate, onOpen: () -> Unit) {
    val t = AppTheme.template
    val number = rememberNumbers()
    // Whoever asked to come to a plan that is called off waits for nothing any more.
    val waiting = mine.hosting.filter { it.takesPlace }.sumOf { it.pending ?: 0 }
    val shape = RoundedCornerShape(t.radii.card)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Row(
        Modifier
            .fillMaxWidth()
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .then(if (waiting > 0) Modifier.background(t.colors.primaryTint, shape) else Modifier.templateCard(shape))
            .clip(shape)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onOpen)
            .testTag(PLANS_MINE_TAG)
            .padding(PlansLayout.cardPad),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        IconTile(SocialIcons.Ticket, if (waiting > 0) t.tints.violet.copy(fill = t.colors.surface1) else t.tints.violet, size = PlansLayout.cardIcon)
        Column(Modifier.weight(1f)) {
            Text(brandString(R.string.social_plans_mine), style = t.type.bodyStrong, color = t.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val line = if (waiting > 0) brandPlural(R.plurals.social_plan_waiting, waiting, number(waiting)) else nextOwn(mine, clock, today)
            if (line != null) {
                WholeWords(
                    line,
                    style = if (waiting > 0) t.type.section else t.type.bodySm,
                    color = if (waiting > 0) t.colors.primary else t.colors.text2,
                    maxLines = if (LocalDensity.current.fontScale < TicketLayout.LARGE_TEXT) 1 else 2,
                )
            }
        }
        if (waiting > 0) CountBadge(number(waiting))
        Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(PlansLayout.chevron))
    }
}

/** «فردا، ساعت ۷:۰۰ · جمعه کوه»: the next plan this account hosts or goes to; one still waiting for its host is named only when there is no other. */
@Composable
private fun nextOwn(mine: MyPlans, clock: ChatClockText, today: LocalDate): String? {
    val ahead = (mine.hosting + mine.joined.filter { it.myRequest == PlanRequestStatus.Accepted || it.myRequest == PlanRequestStatus.Pending }).filter { it.takesPlace }
    val next = ahead.sortedWith(compareBy({ it.myRequest == PlanRequestStatus.Pending }, { it.startsAt })).firstOrNull() ?: return null
    return planTime(next, clock, today) + BETWEEN + isolate(next.title)
}

/** «جمعه ۲۲ آذر، ساعت ۹:۰۰», «فردا، ساعت ۱۸:۳۰». */
@Composable
internal fun planTime(plan: SocialPlan, clock: ChatClockText, today: LocalDate): String =
    listOf(dayWord(clock, clock.date(plan.startsAt), today), brandString(R.string.social_plan_at, clock.time(plan.startsAt))).joinToString(comma())

/** The reader as others' cards show somebody: their face and their name on their own tickets. From the profile kept on the phone; null until it is read. */
@Composable
internal fun rememberOwnCard(): SocialCard? {
    val read = LocalOwnProfile.current
    val card by produceState<SocialCard?>(null, read) {
        val own = runCatchingUnlessCancelled { read?.invoke() }.getOrNull() ?: return@produceState
        val face = (ownMatchPhoto(own.photos) { null } as? MatchPhoto.Remote)?.photo
        value = SocialCard(own.id, own.name, own.age, own.verified, listOfNotNull(face), own.city)
    }
    return card
}

/** The plans' page (dp). */
private object PlansLayout {
    val cardPad = 12.dp
    val cardIcon = 44.dp
    val chevron = 20.dp

    val barFade = 36.dp

    /** The button stands a little lower than a list's end does. */
    val barLower = 8.dp
}

/** The room the list keeps free for the button that floats over its end. */
internal val NEW_PLAN_ROOM = 64.dp

const val PLANS_TAG = "social.plans"
const val PLAN_ROW_TAG = "social.plan."
const val PLAN_NEW_TAG = "social.plans.new"
const val PLANS_MINE_TAG = "social.plans.mine"
const val SKELETON_TAG = "social.skeleton"
