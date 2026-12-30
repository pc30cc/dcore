package app.core.feature.deck

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitTouchSlopOrCancellation
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.card.CardMedia
import app.core.feature.card.CardVideoState
import app.core.feature.card.cardDescription
import app.core.feature.card.media
import app.core.feature.card.rememberCardVideoState
import app.core.feature.card.rememberVideoAutoplay
import app.core.feature.card.videoActions
import app.core.feature.card.videoLabel
import app.core.i18n.brandString
import app.core.model.ProfileCard
import app.core.model.SwipeAction
import app.core.sync.ReturnSide
import app.core.sync.ReturningCard
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.components.rememberPhotoOrigin
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.max

/**
 * What the buttons under the stack use to throw the top card the same way a
 * finger would, and to light up while it is dragged; and what has been
 * thrown and is still on its way out.
 */
@Stable
class DeckController {
    internal var top: SwipeCardState? by mutableStateOf(null)
    internal var throwTop: ((Throw) -> Unit)? = null
    internal var topId: String? = null

    /** Which photo each card shows, shared with its open profile. */
    internal val photoIndexes = mutableStateMapOf<String, Int>()

    /** The cards on their way out, in the order they were thrown. */
    internal val flights = mutableStateListOf<Flight>()

    /** Who is about to leave the deck by something sent from over it (a note with a like), and as what. */
    internal val leaving = HashMap<String, SwipeAction>()

    /** Likes and super likes made by a throw of the finger, which the buttons and the stars answer. */
    var liked: Int by mutableIntStateOf(0)
        internal set
    var starred: Int by mutableIntStateOf(0)
        internal set

    /** -1 (pass) to 1 (like), and 0 to 1 towards a super like, for the buttons' highlight. */
    val progress: Float get() = top?.progress ?: 0f
    val rising: Float get() = top?.upProgress ?: 0f

    /** Throws the top card for [action], as a finger would. False when there is no card. */
    fun swipe(action: SwipeAction): Boolean {
        val go = throwTop ?: return false
        go(Throw(action))
        return true
    }

    /**
     * The same throw for what was decided on [card]'s open profile, where
     * [send] says it: the profile closes and the card flies. When it is not
     * the top card any more there is nothing to throw.
     */
    fun swipe(card: ProfileCard, action: SwipeAction, send: () -> Unit) {
        val go = throwTop?.takeIf { topId == card.id }
        if (go != null) go(Throw(action, send = send)) else send()
    }

    /** [id] leaves as [action] once the server has what was just sent: its card flies off then. */
    fun expect(id: String, action: SwipeAction) {
        leaving[id] = action
    }

    /** The card that was on top left the deck without a throw: the flight it makes, when one was announced. */
    internal fun flightOf(card: ProfileCard): Flight? = leaving.remove(card.id)?.let { Flight(card, it, kick(it)) }
}

/** One throw: [finger] when a drag did it ([velocity] is its speed), and [send] when someone else than the stack says what it means. */
internal class Throw(val action: SwipeAction, val velocity: Velocity? = null, val send: (() -> Unit)? = null) {
    val finger: Boolean get() = velocity != null
}

/** A card on its way out. */
internal class Flight(val card: ProfileCard, val action: SwipeAction, val velocity: Velocity)

/** A button's throw starts with a push of its own, so that the card answers at once. */
private fun kick(action: SwipeAction): Velocity = when (action) {
    SwipeAction.Superlike -> Velocity(0f, -StackLayout.KICK)
    SwipeAction.Pass -> Velocity(-StackLayout.KICK, 0f)
    else -> Velocity(StackLayout.KICK, 0f)
}

/** Where a card is in the stack. */
private enum class Place { Next, Top, Gone }

/**
 * The stack: the top card follows the finger, the next one waits under it,
 * a little smaller and darker, and grows into place as the top one leaves.
 * A card that is thrown keeps flying above the stack while the next is
 * already live, so fast swiping is never held up by an animation. Each card
 * is composed once, from the moment it waits underneath until it is gone.
 */
@Composable
fun CardStack(
    cards: List<ProfileCard>,
    returning: ReturningCard?,
    number: (Int) -> String,
    controller: DeckController,
    onSwiped: (ProfileCard, SwipeAction) -> Unit,
    onOpenDetails: (ProfileCard) -> Unit,
    onReturnShown: (String) -> Unit,
    modifier: Modifier = Modifier,
    facts: FactSource = FactSource(),
    infoBottom: Dp = 0.dp,
    storyTop: Dp = DeckLayout.storyInset,
    /** Something covers the deck (the full profile): the top card's video does not play, and what leaves waits until it is seen. */
    covered: Boolean = false,
) {
    val flights = controller.flights
    val swiped by rememberUpdatedState(onSwiped)
    val haptics = rememberHaptics()
    val top = cards.firstOrNull()

    // A card that left another way than by a throw (a like with a note) still leaves with a flight.
    val before = remember { arrayOfNulls<ProfileCard>(1) }
    before[0]?.takeIf { last -> cards.none { it.id == last.id } && flights.none { it.card.id == last.id } }
        ?.let(controller::flightOf)
        ?.let { flights += it }
    SideEffect { before[0] = top }

    fun commit(card: ProfileCard, thrown: Throw) {
        if (flights.any { it.card.id == card.id }) return
        controller.leaving.remove(card.id)
        if (thrown.action != SwipeAction.Pass) haptics(Touch.Success)
        flights += Flight(card, thrown.action, thrown.velocity ?: kick(thrown.action))
        when (thrown.action) {
            SwipeAction.Superlike -> controller.starred++
            SwipeAction.Like -> if (thrown.finger) controller.liked++
            else -> Unit
        }
        thrown.send?.invoke() ?: swiped(card, thrown.action)
    }

    Box(modifier.then(if (top != null) Modifier.background(CARDS_GROUND) else Modifier)) {
        // The lowest first: the one waiting, the top one, and above them those that fly off, untouchable.
        val places = buildList {
            cards.getOrNull(1)?.let { add(it to Place.Next) }
            top?.let { add(it to Place.Top) }
            flights.forEach { flight -> if (cards.none { it.id == flight.card.id }) add(flight.card to Place.Gone) }
        }
        places.forEach { (card, place) ->
            key(card.id) {
                StackSlot(
                    card = card,
                    place = place,
                    flight = flights.firstOrNull { it.card.id == card.id },
                    returning = returning?.takeIf { it.id == card.id },
                    number = number,
                    controller = controller,
                    onThrow = { commit(card, it) },
                    onOpenDetails = onOpenDetails,
                    onReturnShown = onReturnShown,
                    facts = facts,
                    infoBottom = infoBottom,
                    storyTop = storyTop,
                    covered = covered,
                )
            }
        }
        StarTrail(controller.starred, bottom = infoBottom + StackLayout.markAboveInfo, modifier = Modifier.fillMaxSize())
    }
}

/** One card of the stack, through all its places. */
@Composable
private fun StackSlot(
    card: ProfileCard,
    place: Place,
    flight: Flight?,
    returning: ReturningCard?,
    number: (Int) -> String,
    controller: DeckController,
    onThrow: (Throw) -> Unit,
    onOpenDetails: (ProfileCard) -> Unit,
    onReturnShown: (String) -> Unit,
    facts: FactSource,
    infoBottom: Dp,
    storyTop: Dp,
    covered: Boolean,
) {
    val reduced = LocalReducedMotion.current
    val window = LocalWindowInfo.current.containerSize
    val state = remember { SwipeCardState(returning?.let { startOffset(it.side, window) } ?: Offset.Zero) }
    val depth = remember { Depth(onTop = place != Place.Next) }
    val words = remember { CardWords() }
    val origin = rememberPhotoOrigin()
    val origins = LocalPhotoOrigins.current
    val indexes = controller.photoIndexes
    val index = indexes[card.id] ?: 0
    val told = rememberCardFacts(card, facts, number)
    // One for all: what TalkBack's action starts is the video that is shown.
    val video = card.video?.takeIf { it.url.isNotBlank() }?.let { rememberCardVideoState(card.id, it) }
    val live = place == Place.Top && flight == null

    val throwIt by rememberUpdatedState(onThrow)
    val opened by rememberUpdatedState(onOpenDetails)
    val open = {
        // The page grows out of this photo, wherever it was opened from.
        origins.leaveFrom(origin)
        opened(card)
    }

    LaunchedEffect(place) { if (place != Place.Next) depth.rise(reduced) else depth.sink() }
    if (place == Place.Top) {
        DisposableEffect(state) {
            controller.top = state
            controller.topId = card.id
            controller.throwTop = { throwIt(it) }
            onDispose {
                if (controller.top === state) {
                    controller.top = null
                    controller.topId = null
                    controller.throwTop = null
                }
            }
        }
        LaunchedEffect(returning) {
            if (returning == null) return@LaunchedEffect
            controller.flights.removeAll { it.card.id == card.id }
            try {
                state.enter(reduced)
            } finally {
                onReturnShown(card.id)
            }
        }
    }
    if (flight != null) {
        // Under an open profile it waits: the way out is seen once the page is gone.
        LaunchedEffect(flight, covered) {
            if (covered) return@LaunchedEffect
            try {
                state.flyOut(flight.action, flight.velocity, reduced)
            } finally {
                controller.flights.remove(flight)
            }
        }
    }

    // Thrown, and still in the deck: nothing came of it, so it comes back to its place.
    LaunchedEffect(flight == null, place) {
        if (flight == null && place == Place.Top && returning == null && (state.offset != Offset.Zero || state.shown < 1f)) state.enter(reduced)
    }

    Box(
        Modifier
            .fillMaxSize()
            .onSizeChanged { state.size = it }
            .then(if (live) Modifier.cardWords(card, index, told, number, controller, video, covered, onThrow = { throwIt(Throw(it)) }, onOpen = open) else Modifier)
            .then(if (live) Modifier.cardGestures(card.id, state, words, infoBottom, onThrow = { throwIt(it) }, onOpen = open) else Modifier),
    ) {
        Box(Modifier.fillMaxSize().cardInHand(state, place, depth, controller, reduced)) {
            val glass = rememberGlassBackdrop()
            DeckCardFace(
                card = card,
                photoIndex = index,
                onPhotoIndex = { indexes[card.id] = it },
                number = number,
                facts = told,
                interactive = live,
                infoBottom = infoBottom,
                storyTop = storyTop,
                onOpenInfo = open.takeIf { live },
                words = words,
                origin = origin.takeIf { place == Place.Top },
                glass = glass,
                video = video,
                playVideo = live && !covered,
                modifier = Modifier.fillMaxSize(),
            )
            if (place != Place.Next) SwipeMarks(state, glass, top = storyTop + StackLayout.markBelowStories, bottom = infoBottom + StackLayout.markAboveInfo)
        }
    }
}

/**
 * The card as the hand moves it: lifted a little ([StackLayout.LIFT]) with
 * its shadow, its corners rounding as they leave the screen's edges, turned
 * around the finger; and the waiting one, smaller and darker the less of
 * the way the top one has gone. The corners and the shadow are left out on
 * a phone that may not blur: a rounded clip of the whole screen in every
 * frame is much for it.
 */
@Composable
private fun Modifier.cardInHand(state: SwipeCardState, place: Place, depth: Depth, controller: DeckController, reduced: Boolean): Modifier {
    val fine = LocalBlur.current && !reduced
    val lift by animateFloatAsState(if (state.lifted && !reduced) 1f else 0f, spring(dampingRatio = 0.8f, stiffness = 600f), label = "lift")
    fun near(): Float = depth.near(if (place == Place.Next) controller.top?.let { max(abs(it.progress), it.upProgress) } ?: 0f else null)
    return graphicsLayer {
        val at = state.offset
        val near = near()
        translationX = at.x
        translationY = at.y
        scaleX = lerp(StackLayout.NEXT, 1f, near) * (1f + StackLayout.LIFT * lift)
        scaleY = scaleX
        alpha = state.shown
        transformOrigin = if (place == Place.Next) TransformOrigin.Center else state.grip
        if (!reduced) rotationZ = state.turn
        if (fine) {
            val away = (at.getDistance() / StackLayout.loose.toPx()).coerceIn(0f, 1f)
            val round = max(away, 1f - near)
            if (round > 0f) {
                shape = RoundedCornerShape(StackLayout.corner * round)
                clip = true
                shadowElevation = StackLayout.shadow.toPx() * away
            }
        }
    }.drawWithContent {
        drawContent()
        val dim = StackLayout.DIM * (1f - near())
        if (dim > 0f) drawRect(Color.Black, alpha = dim)
    }
}

/** How near the front a card is: 0 waiting underneath, 1 on top. */
@Stable
private class Depth(onTop: Boolean) {
    private val way = Animatable(if (onTop) 1f else 0f)

    /** How far the top card's drag had brought it when it was last drawn waiting. Not state: written while drawing. */
    private var pulled = 0f

    /** [pull] is how far the top one has gone while this one waits, null once it is on top. */
    fun near(pull: Float?): Float {
        if (pull == null) return max(way.value, pulled)
        pulled = pull
        return max(way.value, pull)
    }

    /** The rest of the way up, from where the drag had left it. */
    suspend fun rise(reduced: Boolean) {
        val from = max(way.value, pulled)
        way.snapTo(from)
        pulled = 0f
        if (reduced) way.snapTo(1f) else way.animateTo(1f, spring(dampingRatio = 0.8f, stiffness = 500f))
    }

    /** Another card came back on top of it. */
    suspend fun sink() {
        if (way.value > 0f) way.animateTo(0f, spring(dampingRatio = 1f, stiffness = 300f))
    }
}

/** What TalkBack says of the top card, and everything a finger can do with it as actions. */
@Composable
private fun Modifier.cardWords(
    card: ProfileCard,
    index: Int,
    told: List<CardFact>,
    number: (Int) -> String,
    controller: DeckController,
    video: CardVideoState?,
    covered: Boolean,
    onThrow: (SwipeAction) -> Unit,
    onOpen: () -> Unit,
): Modifier {
    val indexes = controller.photoIndexes
    val media = remember(card.photos, card.video) { card.media() }
    val shown = media.getOrNull(index.coerceIn(0, (media.size - 1).coerceAtLeast(0)))
    val fact = (shown as? CardMedia.Picture)?.let { told.getOrNull(it.index) }?.spoken(brandString(R.string.profile_list_separator))
    val description = listOfNotNull(cardDescription(card, number), fact).joinToString(". ")
    val photos = number(card.photos.size.coerceAtLeast(1))
    // The video's page says what it is and how long; a photo's, where it stands among the photos.
    val position = when (shown) {
        is CardMedia.Clip -> videoLabel(shown.video, number)
        is CardMedia.Picture -> brandString(R.string.deck_photo_position, number(shown.index + 1), photos)
        null -> brandString(R.string.deck_photo_position, number(index + 1), photos)
    }
    val labels = listOf(
        brandString(R.string.deck_action_like) to SwipeAction.Like,
        brandString(R.string.deck_action_pass) to SwipeAction.Pass,
        brandString(R.string.deck_action_superlike) to SwipeAction.Superlike,
    )
    val details = brandString(R.string.deck_action_details)
    val next = brandString(R.string.deck_action_next_photo)
    val previous = brandString(R.string.deck_action_previous_photo)
    val clip = if (shown is CardMedia.Clip && video != null) videoActions(video, video.plays(visible = !covered, autoplay = rememberVideoAutoplay())) else emptyList()
    return semantics(mergeDescendants = true) {
        contentDescription = description
        stateDescription = position
        customActions = labels.map { (label, action) -> CustomAccessibilityAction(label) { onThrow(action); true } } + listOf(
            CustomAccessibilityAction(details) { onOpen(); true },
            CustomAccessibilityAction(next) {
                val at = indexes[card.id] ?: 0
                if (at + 1 < media.size) indexes[card.id] = at + 1
                true
            },
            CustomAccessibilityAction(previous) {
                val at = indexes[card.id] ?: 0
                if (at > 0) indexes[card.id] = at - 1
                true
            },
        ) + clip
    }
}

/**
 * The finger on the top card: it follows 1:1 and is thrown at the finger's
 * own speed, or springs back ([SwipeThresholds]). A pull up that starts on
 * the words opens the profile instead of a super like: that is where the
 * page is.
 */
@Composable
private fun Modifier.cardGestures(id: String, state: SwipeCardState, words: CardWords, infoBottom: Dp, onThrow: (Throw) -> Unit, onOpen: () -> Unit): Modifier {
    val scope = rememberCoroutineScope()
    val haptics = rememberHaptics()
    val reduced = LocalReducedMotion.current
    val thrown by rememberUpdatedState(onThrow)
    val open by rememberUpdatedState(onOpen)
    return pointerInput(id, infoBottom, reduced) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            val tracker = VelocityTracker().apply { addPointerInputChange(down) }
            var first = Offset.Zero
            val start = awaitTouchSlopOrCancellation(down.id) { change, over ->
                change.consume()
                first = over
            } ?: return@awaitEachGesture
            tracker.addPointerInputChange(start)
            val onWords = down.position.y >= size.height - infoBottom.toPx() - words.height
            if (onWords && first.y < 0f && abs(first.y) > abs(first.x)) {
                // The words give, the photo stays: the page opens over the very same one.
                var pulled = first.y
                var opens = false
                val ended = drag(start.id) { change ->
                    val by = change.positionChange().y
                    change.consume()
                    tracker.addPointerInputChange(change)
                    pulled += by
                    words.pull(by * StackLayout.PAGE_GIVES)
                    val far = pulled < -StackLayout.pagePull.toPx()
                    if (far && !opens) haptics(Touch.Threshold)
                    opens = far
                }
                val fast = tracker.calculateVelocity().y < -StackLayout.pageFling.toPx()
                if (ended && (opens || fast)) open()
                scope.launch { words.settle(reduced) }
                return@awaitEachGesture
            }

            state.take(down.position)
            state.drag(first)
            val ended = drag(start.id) { change ->
                val by = change.positionChange()
                change.consume()
                tracker.addPointerInputChange(change)
                state.drag(by)
                if (state.arm(decide(state, Velocity.Zero))) haptics(Touch.Threshold)
            }
            val velocity = if (ended) tracker.calculateVelocity() else Velocity.Zero
            val action = if (ended) decide(state, velocity).action else null
            if (action != null) thrown(Throw(action, velocity)) else scope.launch { state.settle(velocity, reduced) }
        }
    }
}

private fun PointerInputScope.decide(state: SwipeCardState, velocity: Velocity): SwipeDecision =
    SwipeThresholds.decide(state.offset.x, state.offset.y, velocity.x, velocity.y, size.width.toFloat(), size.height.toFloat(), density)

private val SwipeDecision.action: SwipeAction?
    get() = when (this) {
        SwipeDecision.Like -> SwipeAction.Like
        SwipeDecision.Pass -> SwipeAction.Pass
        SwipeDecision.Superlike -> SwipeAction.Superlike
        SwipeDecision.Cancel -> null
    }

private fun startOffset(side: ReturnSide, window: IntSize): Offset = when (side) {
    ReturnSide.Left -> Offset(-window.width * StackLayout.BACK_FROM, 0f)
    ReturnSide.Right -> Offset(window.width * StackLayout.BACK_FROM, 0f)
    ReturnSide.Top -> Offset(0f, -window.height * StackLayout.BACK_FROM)
}

/** What the cards stand on, seen around the waiting one: dark in both templates, as a photo's edge is. */
internal val CARDS_GROUND = Color(0xFF0E0B14)

private object StackLayout {
    /** The waiting card: its size and how much darker it is. */
    const val NEXT = 0.94f
    const val DIM = 0.25f

    /** The card in the hand: how much larger, its corners and shadow, and the way after which it has left the edges. */
    const val LIFT = 0.02f
    val corner = 28.dp
    val shadow = 22.dp
    val loose = 24.dp

    /** px/s: a button's push. */
    const val KICK = 2_600f

    /** Window widths or heights away: where a card that comes back starts from. */
    const val BACK_FROM = 1.3f

    /** A pull up on the words: how much of it they follow, and how far or fast (a second) opens the page. */
    const val PAGE_GIVES = 0.4f
    val pagePull = 36.dp
    val pageFling = 420.dp

    /** The marks' place: under the deck's header, and over the name block. */
    val markBelowStories = 84.dp
    val markAboveInfo = 176.dp
}
