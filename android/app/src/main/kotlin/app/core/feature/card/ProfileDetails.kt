package app.core.feature.card

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.BoxWithConstraintsScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.zIndex
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.requests.MessageLetter
import app.core.feature.verify.BadgeSheet
import app.core.feature.verify.LocalFaceCheckWay
import app.core.i18n.Countries
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.LocalProfileVoice
import app.core.media.ProfileVoice
import app.core.media.VoicePlayback
import app.core.model.Catalog
import app.core.model.Id
import app.core.model.ItemKind
import app.core.model.LikedItem
import app.core.model.OwnProfile
import app.core.model.Photo
import app.core.model.ProfileCard
import app.core.model.ProfilePrompt
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppSnackbar
import app.core.ui.components.DeckAction
import app.core.ui.components.DeckActionButton
import app.core.ui.components.DeckActions
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.LocalTabBarSpace
import app.core.ui.components.PhotoInFlight
import app.core.ui.components.RowEnd
import app.core.ui.components.SettingsRow
import app.core.ui.components.badgeShown
import app.core.ui.components.glassSource
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DeckActionTokens
import app.core.ui.theme.DialogBarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/** Where someone's page was opened from: the deck, the likes list, a conversation with a match (nothing to swipe or like there), or as the reader's own page, which shows what others see. */
enum class DetailsSource { Deck, Likes, Match, Preview }

/** A notice to show over the open profile ([id] marks it shown once it was). */
data class DetailsNotice(val id: Long, val text: String)

/** A photo or a prompt someone wants to like on its own; [note] is what the note starts with. */
data class LikeTarget(val card: ProfileCard, val item: LikedItem, val photoIndex: Int? = null, val promptText: String? = null, val question: String? = null, val note: String = "")

/**
 * Where the reader's own profile is read from (the copy stored on the phone),
 * to mark shared interests; null where none is (previews, tests that do not set it).
 */
val LocalOwnProfile = staticCompositionLocalOf<(suspend () -> OwnProfile?)?> { null }

/**
 * Someone's page in a window of its own, above everything (the tab bar
 * included). It comes out of the photo it was tapped on and goes back into
 * it ([ProfileDoor]). See [ProfileDetails].
 */
@Composable
fun ProfileDetailsDialog(
    card: ProfileCard,
    catalog: Catalog,
    source: DetailsSource,
    onDismiss: () -> Unit,
    onPass: () -> Unit,
    onLike: () -> Unit,
    onSuperlike: (() -> Unit)?,
    onLikeItem: (LikeTarget) -> Unit,
    onMessage: (() -> Unit)? = null,
    onReport: (() -> Unit)? = null,
    onBlock: (() -> Unit)? = null,
    /** Shown over the profile (its window covers the screen's own notices), then [onNoticeShown]. */
    notice: DetailsNotice? = null,
    onNoticeShown: (Long) -> Unit = {},
    /** A report on the photo in view; see [ProfileDetails]. */
    onReportPhoto: ((Photo) -> Unit)? = null,
    /** The message sheet is up over the profile ([app.core.feature.requests.MessageLetter]); [onWriteEnd] once it is gone. */
    writing: Boolean = false,
    onWriteEnd: () -> Unit = {},
    /** The photo it opens at (the one the card showed), and each it turns to. */
    startPhoto: Int = 0,
    onPhoto: (Int) -> Unit = {},
    onOpenChat: ((Id) -> Unit)? = null,
    superlikesLeft: Int? = null,
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        ProfileWindow()
        ProfileDetails(
            card, catalog, source, onDismiss, onPass, onLike, onSuperlike, onLikeItem,
            onMessage = onMessage, onReport = onReport, onBlock = onBlock, notice = notice, onNoticeShown = onNoticeShown,
            onReportPhoto = onReportPhoto, writing = writing, onWriteEnd = onWriteEnd, startPhoto = startPhoto, onPhoto = onPhoto, onOpenChat = onOpenChat,
            superlikesLeft = superlikesLeft,
        )
    }
}

/**
 * Someone's page. Its first screen is their photos over the whole window,
 * the very picture the deck's card shows, with the name on it and the deck's
 * own actions under it. Scrolling on, the page is a row of cards that read
 * like meeting someone ([profileSections]): each photo and each answer has
 * its own heart, which likes exactly that. The name goes up with the photo
 * into a glass bar that keeps the close and «بیشتر» at the top all the way.
 *
 * [source] decides what can be done here: pass, write and like as on the
 * deck (with a super like on the photo, given [onSuperlike];
 * [superlikesLeft], when counted, is said with it), like back, or nothing
 * for a match. On the reader's own page everything looks as others see it,
 * and a touch says whom it is for. [onReportPhoto] adds «گزارش این عکس» to
 * «بیشتر» while the photos are in view, for the one shown then.
 */
@Composable
fun ProfileDetails(
    card: ProfileCard,
    catalog: Catalog,
    source: DetailsSource,
    onDismiss: () -> Unit,
    onPass: () -> Unit,
    onLike: () -> Unit,
    onSuperlike: (() -> Unit)?,
    onLikeItem: (LikeTarget) -> Unit,
    modifier: Modifier = Modifier,
    superlikesLeft: Int? = null,
    /** "Write to them": a message request before matching (not offered for a match). */
    onMessage: (() -> Unit)? = null,
    onReport: (() -> Unit)? = null,
    onBlock: (() -> Unit)? = null,
    notice: DetailsNotice? = null,
    onNoticeShown: (Long) -> Unit = {},
    onReportPhoto: ((Photo) -> Unit)? = null,
    /** The message sheet is up over the profile ([app.core.feature.requests.MessageLetter]); [onWriteEnd] once it is gone. */
    writing: Boolean = false,
    onWriteEnd: () -> Unit = {},
    /** The photo it opens at (the one the card showed), and each it turns to. */
    startPhoto: Int = 0,
    onPhoto: (Int) -> Unit = {},
    onOpenChat: ((Id) -> Unit)? = null,
) {
    val number = rememberNumbers()
    val own by rememberOwnProfile(card)
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    val snackbar = remember(card.id) { SnackbarHostState() }
    val acts = rememberPageActs(card, if (own?.id == card.id) DetailsSource.Preview else source, onPass, onLike, onSuperlike, onMessage, onLikeItem, scope, snackbar)
    // Only the deck offers a super like: its card is this page's first screen already.
    val fromDeck = source == DetailsSource.Deck && onSuperlike != null
    // What the badge says, and whether the reader wants one too: the way there opens once this page is gone.
    var badge by rememberSaveable(card.id) { mutableStateOf(false) }
    var mine by remember { mutableStateOf(false) }
    val toFaceCheck = LocalFaceCheckWay.current
    val door = rememberProfileDoor(fromCard = fromDeck, writing = writing, onGone = {
        onDismiss()
        if (mine) toFaceCheck()
    })
    val photos = rememberProfilePhotos(card, startPhoto, onPhoto)
    if (notice != null) {
        LaunchedEffect(notice.id) {
            snackbar.showSnackbar(notice.text)
            onNoticeShown(notice.id)
        }
    }
    val report = onReportPhoto?.takeIf { card.photos.isNotEmpty() }
    var more by rememberSaveable(card.id) { mutableStateOf(false) }
    // The photo in view when «بیشتر» was opened over the photos; null once they have gone.
    var morePhoto by rememberSaveable(card.id) { mutableStateOf<String?>(null) }

    BoxWithConstraints(modifier.fillMaxSize().graphicsLayer { with(door) { screen() } }.drawBehind { drawRect(Color.Black, alpha = PageLayout.DIM * door.dim) }) {
        val place = rememberPagePlace(this, list, fromDeck)
        if (door.flight.flying) FlyingPhoto(door, photos, tile = if (fromDeck) null else card.media().getOrNull(startPhoto).still(), place)
        Box(Modifier.fillMaxSize().graphicsLayer { with(door) { sheet() } }.nestedScroll(door.pulls)) {
            ProfilePage(
                card = card,
                catalog = catalog,
                own = own,
                acts = acts,
                door = door,
                place = place,
                list = list,
                photos = photos,
                snackbar = snackbar,
                number = number,
                superlikesLeft = superlikesLeft,
                onReport = onReport,
                onBlock = onBlock,
                onBadge = if (badgeShown(card.verified)) ({ badge = true }) else null,
                onMore = if (onReport != null || onBlock != null || report != null) {
                    {
                        morePhoto = photos.picture?.photo?.id?.takeIf { !place.inBar }
                        more = true
                    }
                } else {
                    null
                },
                writing = if (writing) ({ page -> MessageLetter(card, page, onClosed = onWriteEnd, onSent = { scope.launch { list.animateScrollToItem(0) } }, onOpenChat = onOpenChat) }) else null,
            )
        }
    }

    if (badge) {
        val wants = {
            mine = true
            door.leave()
        }
        BadgeSheet(onMine = wants.takeIf { !acts.preview && own?.verified != true }, onDismiss = { badge = false })
    }
    if (more) {
        MoreSheet(
            card = card,
            onDismiss = { more = false },
            onReport = onReport,
            onBlock = onBlock,
            onReportPhoto = report?.let { send -> card.photos.firstOrNull { it.id == morePhoto }?.let { photo -> { send(photo) } } },
        )
    }
}

/** What the page's buttons do; null for what is not offered here. */
@Stable
private class PageActs(
    val onPass: (() -> Unit)?,
    val onLike: (() -> Unit)?,
    val onMessage: (() -> Unit)?,
    val onSuperlike: (() -> Unit)?,
    val onLikeItem: ((LikeTarget) -> Unit)?,
    val likesBack: Boolean = false,
    val preview: Boolean = false,
)

@Composable
private fun rememberPageActs(
    card: ProfileCard,
    source: DetailsSource,
    onPass: () -> Unit,
    onLike: () -> Unit,
    onSuperlike: (() -> Unit)?,
    onMessage: (() -> Unit)?,
    onLikeItem: (LikeTarget) -> Unit,
    scope: CoroutineScope,
    snackbar: SnackbarHostState,
): PageActs = when (source) {
    DetailsSource.Match -> PageActs(null, null, null, null, null)
    DetailsSource.Preview -> {
        val forOthers = brandString(R.string.profile_preview_note)
        // One note at a time, however many buttons are tried.
        val say: () -> Unit = remember(snackbar, forOthers) { { if (snackbar.currentSnackbarData == null) scope.launch { snackbar.showSnackbar(forOthers) } } }
        remember(say) { PageActs(say, say, say, null, { say() }, preview = true) }
    }
    else -> PageActs(onPass, onLike, onMessage, onSuperlike, onLikeItem, likesBack = source == DetailsSource.Likes)
}

/** The reader's own profile, to mark what the two have in common; null until it is read. */
@Composable
private fun rememberOwnProfile(card: ProfileCard): State<OwnProfile?> {
    val load = LocalOwnProfile.current
    return produceState<OwnProfile?>(null, card.id, load) { value = load?.let { read -> runCatchingUnlessCancelled { read() }.getOrNull() } }
}

/** The page's window, and how far it is scrolled in it. */
@Stable
private class PagePlace(val height: Dp, val size: Size, val statusTop: Dp, val navigation: Dp, val fromCard: Dp, val way: NameWay, private val list: LazyListState) {
    /** How far the first screen has gone (px); its whole height once it is out of sight. */
    fun scrolled(): Float = if (list.firstVisibleItemIndex == 0) list.firstVisibleItemScrollOffset.toFloat() else size.height

    /** The name is in the bar and the photos have gone under it: from here «بیشتر» is about the person. */
    val inBar: Boolean get() = way.atBar(scrolled())

    /** Their place on the page, before any pull. */
    fun photo(): Rect = Rect(Offset(0f, -scrolled() * HeroLayout.PHOTO_PACE), size)

    val actionsBottom: Dp get() = navigation + PageLayout.actionsGap
}

@Composable
private fun rememberPagePlace(window: BoxWithConstraintsScope, list: LazyListState, fromDeck: Boolean): PagePlace {
    val statusTop = maxOf(WindowInsets.statusBars.asPaddingValues().calculateTopPadding(), HeroLayout.statusBar)
    val navigation = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    // The deck keeps its words and buttons above the tab bar: how much higher than here.
    val higher = if (fromDeck) ((LocalTabBarSpace.current ?: navigation) - navigation).coerceAtLeast(0.dp) else 0.dp
    val travel = with(LocalDensity.current) { BarLayout.travel.toPx() }
    val way = remember(travel) { NameWay(travel) }
    val constraints = window.constraints
    val height = window.maxHeight
    return remember(constraints, statusTop, navigation, higher, way, list) {
        PagePlace(height, Size(constraints.maxWidth.toFloat(), constraints.maxHeight.toFloat()), statusTop, navigation, higher, way, list)
    }
}

/** The photo between its tile and the page. A tile that shows another one than the page now does ([tile]) gets its own back on the way. */
@Composable
private fun FlyingPhoto(door: ProfileDoor, photos: ProfilePhotos, tile: Photo?, place: PagePlace) {
    val shown = photos.item.still()
    PhotoInFlight(door.flight, to = { door.place(place.photo(), place.size) }, radius = door.corner) { modifier ->
        Box(modifier) {
            HeroPhoto(shown, Modifier.fillMaxSize())
            if (tile != null && tile.id != shown?.id) HeroPhoto(tile, Modifier.fillMaxSize().graphicsLayer { alpha = 1f - door.flight.progress })
        }
    }
}

/** Everything on the page but the photo on its way in or out. */
@Composable
private fun ProfilePage(
    card: ProfileCard,
    catalog: Catalog,
    own: OwnProfile?,
    acts: PageActs,
    door: ProfileDoor,
    place: PagePlace,
    list: LazyListState,
    photos: ProfilePhotos,
    snackbar: SnackbarHostState,
    number: (Int) -> String,
    superlikesLeft: Int?,
    onReport: (() -> Unit)?,
    onBlock: (() -> Unit)?,
    onBadge: (() -> Unit)?,
    onMore: (() -> Unit)?,
    /** The message sheet over the page, given what its glass blurs. */
    writing: (@Composable (GlassBackdrop) -> Unit)?,
) {
    val bg = AppTheme.template.colors.bg
    val pane = nameAndAge(card, number)
    // The photo under its own glass, and the page under the bar's (and the message sheet's).
    val photoGlass = rememberGlassBackdrop()
    val pageGlass = rememberGlassBackdrop()
    // The photo scrolls under the close's glass, which keeps the blur it has and takes it again once the list rests:
    // no frame of a scroll records a blur.
    LaunchedEffect(list, photoGlass) { snapshotFlow { list.isScrollInProgress }.collect { photoGlass.held = it } }
    val inBar by remember(place) { derivedStateOf { place.inBar } }
    DialogBarIcons(onDark = !inBar)
    // The bar takes its own moment to come: a scroll that stops on the way never leaves the name between white and ink.
    val barShown = animateFloatAsState(if (inBar) 1f else 0f, tween(if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.SHORT_MS, easing = Motion.Standard), label = "bar")
    val bar = remember(barShown) { { barShown.value } }
    val density = LocalDensity.current
    val wordsShift = with(density) { PageLayout.wordsRise.toPx() }
    val cardShift = with(density) { place.fromCard.toPx() }
    // Over the deck's card the words and the buttons are there already and glide from their places on it.
    val glide = { -(1f - door.atPage) * cardShift }
    val wordsAway = { glide() + (1f - door.around) * wordsShift }

    Box(
        Modifier
            .fillMaxSize()
            .graphicsLayer { alpha = door.around }
            // The page's own ground is under its cards only: the photo has none, so that nothing covers it on its way in.
            .drawBehind { (size.height - place.scrolled()).let { top -> if (top < size.height) drawRect(bg, Offset(0f, top)) } }
            .semantics { paneTitle = pane },
    ) {
        PageList(card, catalog, own, acts, door, place, list, photos, snackbar, number, photoGlass, wordsAway, onReport, onBlock, Modifier.fillMaxSize().glassSource(pageGlass))
        AnimatedVisibility(acts.onPass != null, Modifier.align(Alignment.BottomCenter), enter = fadeIn(), exit = fadeOut()) {
            PageActions(acts, place, photoGlass, glide)
        }
        ProfileBar(
            statusTop = place.statusTop,
            bar = bar,
            photoGlass = photoGlass,
            pageGlass = pageGlass,
            onClose = door::leave,
            onMore = onMore,
            title = if (acts.preview) brandString(R.string.profile_preview_title) else null,
            // First for TalkBack; the page under it comes after.
            modifier = Modifier.semantics {
                isTraversalGroup = true
                traversalIndex = -1f
            },
        )
        // Over the bar: the name goes into it.
        ProfileWords(
            card = card,
            number = number,
            way = place.way,
            bottom = place.actionsBottom + (if (acts.onPass != null) DeckActionTokens.message else PageLayout.wordsAlone) + PageLayout.wordsGap,
            statusTop = place.statusTop,
            scrolled = place::scrolled,
            bar = bar,
            shift = wordsAway,
            aside = acts.onSuperlike?.let { superlike -> { Superlike(superlike, superlikesLeft, number, photoGlass) } },
            onBadge = onBadge,
        )
        SnackbarHost(
            snackbar,
            Modifier.align(Alignment.BottomCenter).padding(
                start = Space.gutter,
                end = Space.gutter,
                bottom = place.actionsBottom + if (acts.onPass != null) DeckActionTokens.message + PageLayout.actionsGap else 0.dp,
            ),
        ) { data -> AppSnackbar(data.visuals.message) }
        writing?.invoke(pageGlass)
    }
}

/** The first screen and the cards after it, in one list. */
@Composable
private fun PageList(
    card: ProfileCard,
    catalog: Catalog,
    own: OwnProfile?,
    acts: PageActs,
    door: ProfileDoor,
    place: PagePlace,
    list: LazyListState,
    photos: ProfilePhotos,
    snackbar: SnackbarHostState,
    number: (Int) -> String,
    photoGlass: GlassBackdrop,
    /** How far the words on the photo still are from their place (px). */
    wordsAway: () -> Float,
    onReport: (() -> Unit)?,
    onBlock: (() -> Unit)?,
    modifier: Modifier,
) {
    val separator = brandString(R.string.profile_list_separator)
    val language = screenLanguage()
    val sections = remember(card, catalog, number, separator, language) {
        profileSections(card, catalog, number, separator) { iso -> Countries.name(iso, language) }
    }
    val tints = remember(sections) { cardTints(sections) }
    val mine = remember(own, card) { ownAnswers(own, card) }
    val voice = rememberPageVoice(card, snackbar)
    val video = card.video?.takeIf { it.url.isNotBlank() }?.let { rememberCardVideoState(card.id, it) }
    val wish = birthdayWish(card)
    val leadOn = rememberLeadOn(list, place.height)
    val likePhoto: ((Int) -> Unit)? = acts.onLikeItem?.let { like ->
        { index -> card.photos.getOrNull(index)?.let { like(LikeTarget(card, LikedItem(ItemKind.Photo, it.id), photoIndex = index)) } }
    }
    LazyColumn(
        state = list,
        modifier = modifier,
        contentPadding = PaddingValues(bottom = place.actionsBottom + if (acts.onPass != null) DeckActionTokens.message + PageLayout.endRoom else PageLayout.endRoom),
    ) {
        item(key = "hero", contentType = "hero") {
            ProfileHero(
                card, photos, video, number, place.height, place.statusTop, photoGlass,
                scrolled = place::scrolled,
                hidden = { door.flight.flying },
                words = { place.way.rest + wordsAway() },
                wordsOn = { 1f - place.way.arrived(place.scrolled()) },
                onWords = leadOn,
                onLikePhoto = likePhoto,
            )
        }
        if (wish != null) {
            item(key = "birthday", contentType = "birthday") { Part(first = true) { BirthdayCard(onCongratulate = acts.onLikeItem?.let { like -> { like(wish) } }) } }
        }
        items(sections, key = { it.key }, contentType = { it.contentType }) { section ->
            // A photo looked at closer lies over the cards around it.
            var closer by remember { mutableStateOf(false) }
            Part(Modifier.zIndex(if (closer) 1f else 0f), first = wish == null && section === sections.first()) {
                SectionPart(section, card, catalog, mine, tints[section.key], voice, number, acts.onLikeItem, likePhoto, onCloser = { closer = it })
            }
        }
        card.links?.takeIf { !it.isEmpty }?.let { links ->
            item(key = "links", contentType = "links") { Part { ProfileLinksBlock(links) } }
        }
        if (onReport != null || onBlock != null) {
            item(key = "safety", contentType = "safety") { Part { SafetyRow(card, onReport, onBlock) } }
        }
    }
}

/** From the first screen on to what they say of themselves, with enough of the photo left over it to see whose words these are. */
@Composable
private fun rememberLeadOn(list: LazyListState, screen: Dp): () -> Unit {
    val scope = rememberCoroutineScope()
    val calm = LocalReducedMotion.current
    val way = with(LocalDensity.current) { screen.toPx() * PageLayout.LEAD_ON }
    return { scope.launch { if (calm) list.scrollBy(way) else list.animateScrollBy(way, tween(Motion.LONG_MS, easing = Motion.EmphasizedDecelerate)) } }
}

/** A part of the page inside its margins, one gap under the one before; the [first] right under the page's own round top. */
@Composable
private fun Part(modifier: Modifier = Modifier, first: Boolean = false, content: @Composable () -> Unit) {
    Box(modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, top = if (first) 0.dp else CardLayout.gap)) { content() }
}

@Composable
private fun SectionPart(
    section: ProfileSection,
    card: ProfileCard,
    catalog: Catalog,
    own: OwnAnswers,
    tint: CardTint?,
    voice: PageVoice,
    number: (Int) -> String,
    onLikeItem: ((LikeTarget) -> Unit)?,
    onLikePhoto: ((Int) -> Unit)?,
    onCloser: (Boolean) -> Unit,
) {
    when (section) {
        is ProfileSection.Goal -> GoalCard(section, catalog, shared = own.intention == section.intention)
        is ProfileSection.About -> AboutBlock(section.text)
        is ProfileSection.Facts -> FactChips(pageFacts(card, catalog, section, sharedFacts(card, own), number))
        is ProfileSection.PromptBlock -> {
            val prompt = section.prompt
            // A voice answer is liked like a written one: it has no words to show with the like.
            val like: (() -> Unit)? = onLikeItem?.let { like ->
                { like(LikeTarget(card, LikedItem(ItemKind.Prompt, prompt.promptId.toString()), promptText = prompt.answer.takeIf { !section.voice }, question = section.question)) }
            }
            if (section.voice) {
                VoiceCard(section.question, prompt, number, voice.of(prompt), onPlay = { voice.toggle(prompt) }, onLike = like)
            } else {
                AnswerCard(section.question, prompt.answer.orEmpty(), AppTheme.template.tints.of(tint ?: CardTint.Violet), like)
            }
        }
        is ProfileSection.Photos -> PagePhotos(section, number, onLikePhoto, onCloser)
        is ProfileSection.Chips -> ChoiceChips(section, fieldIcon(catalog.fields.firstOrNull { it.id == section.fieldId }?.key.orEmpty()), sharedOptions(section, own.options))
    }
}

/** The voice answers' player on this page. */
@Stable
private class PageVoice(private val playback: State<VoicePlayback?>, val toggle: (ProfilePrompt) -> Unit) {
    /** What it does with [prompt]'s answer now; null while it plays another or none. Only the card that asks is drawn again with it. */
    fun of(prompt: ProfilePrompt): VoicePlayback? = playback.value?.takeIf { now -> prompt.audioUrl?.let { now.key == ProfileVoice.keyOf(it) } == true }
}

@Composable
private fun rememberPageVoice(card: ProfileCard, snackbar: SnackbarHostState): PageVoice {
    val voice = LocalProfileVoice.current
    val scope = rememberCoroutineScope()
    val unavailable = brandString(R.string.profile_view_voice_unavailable)
    val failed by rememberUpdatedState(brandString(R.string.profile_view_voice_failed))
    val offline by rememberUpdatedState(brandString(R.string.error_offline))
    val playback = (voice?.state ?: remember { MutableStateFlow<VoicePlayback?>(null) }).collectAsState()
    if (voice != null) {
        LaunchedEffect(voice, snackbar) { voice.failures.collect { wasOffline -> snackbar.showSnackbar(if (wasOffline) offline else failed) } }
        // Leaving the profile stops its voice answer.
        DisposableEffect(card.id) { onDispose { voice.stop() } }
    }
    return remember(voice, playback, snackbar, unavailable) {
        PageVoice(playback) { prompt ->
            val url = prompt.audioUrl
            if (voice != null && url != null) voice.toggle(url, prompt.audioMs?.toLong()) else scope.launch { snackbar.showSnackbar(unavailable) }
        }
    }
}

/** The super like on the photo, at the end of the person's words. */
@Composable
private fun Superlike(onSuperlike: () -> Unit, left: Int?, number: (Int) -> String, backdrop: GlassBackdrop) {
    val name = brandString(R.string.deck_action_superlike)
    val said = left?.let { "$name. ${brandString(R.string.deck_superlikes_left, number(it))}" } ?: name
    DeckActionButton(DeckAction.SuperLike, onSuperlike, description = said, clear = true, backdrop = backdrop)
}

/**
 * The deck's own row at the bottom of the page: clear glass while the photo
 * is behind it, solid over the cards, which fade away under it.
 */
@Composable
private fun PageActions(acts: PageActs, place: PagePlace, photoGlass: GlassBackdrop, shift: () -> Float) {
    val bg = AppTheme.template.colors.bg
    val fade = remember(bg) { Brush.verticalGradient(0f to bg.copy(alpha = 0f), 0.42f to bg.copy(alpha = 0.86f), 0.7f to bg) }
    val half = with(LocalDensity.current) { (place.actionsBottom + DeckActionTokens.message / 2).toPx() }
    val overPhoto by remember(place, half) { derivedStateOf { place.scrolled() <= half } }
    val onPass = acts.onPass ?: return
    val onLike = acts.onLike ?: return
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.BottomCenter) {
        Box(
            Modifier
                .fillMaxWidth()
                .height(place.actionsBottom + DeckActionTokens.message + PageLayout.fadeAbove)
                .graphicsLayer { alpha = (place.scrolled() / (2 * half)).coerceIn(0f, 1f) }
                .drawBehind { drawRect(fade) },
        )
        val row = Modifier.padding(bottom = place.actionsBottom).graphicsLayer { translationY = shift() }
        val onMessage = acts.onMessage
        if (onMessage != null && !acts.likesBack) {
            DeckActions(onPass, onMessage, onLike, row, backdrop = photoGlass, clear = overPhoto)
        } else {
            LikeBackActions(onPass, onMessage, onLike, acts.likesBack, overPhoto, photoGlass, row)
        }
    }
}

/** The same row for someone who already liked the reader: the like says it is one back, and there may be no message to write first. */
@Composable
private fun LikeBackActions(onPass: () -> Unit, onMessage: (() -> Unit)?, onLike: () -> Unit, back: Boolean, clear: Boolean, backdrop: GlassBackdrop, modifier: Modifier) {
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Row(modifier.fillMaxWidth().padding(horizontal = Space.gutter), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
            DeckActionButton(DeckAction.Pass, onPass, clear = clear, backdrop = backdrop)
            if (onMessage != null) DeckActionButton(DeckAction.Message, onMessage, clear = clear, backdrop = backdrop)
            DeckActionButton(DeckAction.Like, onLike, description = brandString(if (back) R.string.profile_view_like_back else R.string.deck_action_like), clear = clear, backdrop = backdrop)
        }
    }
}

/** «بیشتر»: report, report the photo in view, block. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MoreSheet(card: ProfileCard, onDismiss: () -> Unit, onReport: (() -> Unit)?, onBlock: (() -> Unit)?, onReportPhoto: (() -> Unit)?) {
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        Column(Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, bottom = PageLayout.sheetBottom)) {
            val rows = listOfNotNull(
                onReport?.let { brandString(R.string.profile_report, isolate(card.name)) to it },
                onReportPhoto?.let { brandString(R.string.profile_report_photo) to it },
                onBlock?.let { brandString(R.string.profile_block) to it },
            )
            rows.forEachIndexed { index, (label, act) ->
                SettingsRow(label, end = RowEnd.None, danger = act === onBlock, divider = index > 0, minHeight = PageLayout.sheetRow, onClick = { close(act) })
            }
        }
    }
}

private object PageLayout {
    /** How dark the screen under the page gets while the page comes and goes. */
    const val DIM = 0.45f
    val wordsRise = 32.dp

    /** The deck's own distances: the actions above what is under them, the words above the actions. */
    val actionsGap = 16.dp
    val wordsGap = 18.dp

    /** Without actions under them the words stand clear of the page that comes up over the photo. */
    val wordsAlone = 14.dp
    val fadeAbove = 44.dp

    /** How much of the first screen a tap on its words scrolls away. */
    const val LEAD_ON = 0.62f

    /** What the page keeps free at its end. */
    val endRoom = 44.dp
    val sheetBottom = 30.dp
    val sheetRow = 52.dp
}
