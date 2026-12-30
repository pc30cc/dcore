package app.core.feature.chat

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.intentionLabel
import app.core.feature.hints.FirstWords
import app.core.feature.hints.HintRow
import app.core.feature.hints.HintTones
import app.core.feature.hints.OwnProfileRead
import app.core.feature.hints.TheirQuestion
import app.core.feature.hints.keyboardUp
import app.core.feature.hints.lastOf
import app.core.feature.hints.rememberHints
import app.core.feature.hints.rememberOwnProfileRead
import app.core.feature.hints.roomFor
import app.core.feature.hints.softEnds
import app.core.feature.match.MatchPhoto
import app.core.feature.match.ownMatchPhoto
import app.core.feature.poem.PoetCouplet
import app.core.feature.poem.SharedCoupletCard
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.model.Catalog
import app.core.model.FieldDef
import app.core.model.Intention
import app.core.model.OwnProfile
import app.core.model.ProfileCard
import app.core.model.ProfileFieldValue
import app.core.ui.components.Avatar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.HeartSeal
import app.core.ui.components.TextAction
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.outerShadow
import app.core.ui.theme.rememberHaptics
import java.time.Instant

/**
 * A thread nobody has written in yet: the two of them, when they matched and
 * one true thing they share, as far as this phone knows the other's profile
 * (where it does not, the way to it), and the couplet that is theirs.
 *
 * Where the other asks something, their question is the large thing on the
 * page: it stands for what they share, the couplet under it is small, and
 * while it is being answered nothing else is there ([onAnswer] leads from it
 * to the composer). The first message takes the page's place; the question
 * and the couplet stay at the head of the thread.
 */
@Composable
internal fun ThreadStart(
    intro: ChatItem.Intro,
    state: ChatUiState,
    catalog: Catalog,
    room: ThreadRoom,
    onProfile: () -> Unit,
    now: Instant = rememberMinuteNow(),
    onAnswer: () -> Unit = {},
) {
    val t = AppTheme.template
    val card = state.peerCard
    val question = state.begins.question
    val asked = lastOf(question)
    val answering = question != null && keyboardUp()
    val lift = animateFloatAsState(if (answering) -1f else 0f, if (LocalReducedMotion.current) snap() else tween(Motion.MEDIUM_MS), label = "start")
    // Read where the page is placed: on its way up over the keyboard nothing on it is made again.
    val lifted = remember(lift) { Alignment { size, space, direction -> BiasAlignment(0f, lift.value).align(size, space, direction) } }
    BoxWithConstraints(Modifier.fillMaxSize().padding(remember(room) { room.lines(StartLayout.edge) }), contentAlignment = lifted) {
        // Who it is stands in the bar as well; the question is nowhere else, so on a short page the faces make room for it.
        val faces = question == null || (!answering && maxHeight >= StartLayout.roomy * ((1f + LocalDensity.current.fontScale) / 2f))
        val scroll = rememberScrollState()
        Column(Modifier.softEnds(scroll).verticalScroll(scroll), horizontalAlignment = Alignment.CenterHorizontally) {
            Comes(faces) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    TwoFaces(state, StartLayout.face)
                    Text(
                        introWords(intro, rememberChatClock(), now),
                        style = t.type.h3,
                        color = t.colors.text,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(top = Space.md).semantics { heading() },
                    )
                    val shared = remember(card, state.own, catalog) { if (card != null && state.own != null) sharedOf(state.own, card, catalog) else null }
                    Comes(shared != null && question == null) {
                        if (shared != null) Text(sharedWords(shared, catalog), style = t.type.body, color = t.colors.text2, textAlign = TextAlign.Center, modifier = Modifier.padding(top = Space.xs))
                    }
                    if (card == null && !state.ended) TextAction(brandString(R.string.chat_start_profile), onProfile, enabled = !state.profileLoading)
                }
            }
            Comes(question != null) {
                if (asked != null) {
                    TheirQuestion(
                        state.conversation?.peer?.name.orEmpty(),
                        asked,
                        Modifier.padding(top = if (faces) Space.lg else 0.dp).widthIn(max = StartLayout.widest),
                        onAnswer.takeIf { !answering },
                    )
                }
            }
            Comes(state.couplet != null && !answering) { StartCouplet(state.couplet, small = question != null) }
        }
    }
}

/** The couplet of these two, [small] under a question. It turns into the other size where it stands, and what is over it glides along. */
@Composable
private fun StartCouplet(couplet: PoetCouplet?, small: Boolean) {
    val still = LocalReducedMotion.current
    AnimatedContent(
        small,
        transitionSpec = {
            if (still) {
                fadeIn(tween(Motion.REDUCED_MS)) togetherWith fadeOut(tween(Motion.REDUCED_MS)) using null
            } else {
                fadeIn(tween(Motion.MEDIUM_MS)) togetherWith fadeOut(tween(Motion.SHORT_MS)) using SizeTransform(clip = false) { _, _ -> tween(Motion.MEDIUM_MS) }
            }
        },
        contentAlignment = Alignment.TopCenter,
        label = "couplet",
    ) { SharedCoupletCard(couplet, if (it) Modifier.padding(top = Space.md).widthIn(max = smallCouplet()) else Modifier.padding(top = Space.xl)) }
}

/** How wide the couplet is under a question: small, and in large type as wide as a half line of it needs to stay whole. */
@Composable
internal fun smallCouplet(): Dp = StartLayout.smallCouplet * LocalDensity.current.fontScale.coerceAtLeast(1f)

/** What the page opens for, and closes over again. */
@Composable
private fun Comes(shown: Boolean, content: @Composable () -> Unit) {
    val still = LocalReducedMotion.current
    AnimatedVisibility(
        shown,
        enter = if (still) fadeIn(tween(Motion.REDUCED_MS)) else expandVertically(tween(Motion.MEDIUM_MS)) + fadeIn(tween(Motion.MEDIUM_MS)),
        exit = if (still) fadeOut(tween(Motion.REDUCED_MS)) else shrinkVertically(tween(Motion.MEDIUM_MS)) + fadeOut(tween(Motion.SHORT_MS)),
    ) { content() }
}

/**
 * The start of a thread with someone not matched yet: their face, what an
 * answer makes of it, and the way to their profile. It is the oldest line of
 * the thread and scrolls with it.
 */
@Composable
internal fun FirstStart(state: ChatUiState, onProfile: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val first = state.first ?: return
    val photo = state.conversation?.peer?.photo
    Column(modifier.fillMaxWidth().padding(vertical = StartLayout.edge), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.clearAndSetSemantics { }.outerShadow(CircleShape, t.shadows.raisedShadow).background(threadInk().ground, CircleShape).padding(StartLayout.ring)) {
            Avatar(StartLayout.face, photo = photo?.let { { PhotoImage(it, null, Modifier.fillMaxSize(), alignment = AvatarFocus, use = PhotoUse.Face) } })
        }
        Text(
            brandString(R.string.first_not_matched),
            style = t.type.h3,
            color = t.colors.text,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = Space.md).semantics { heading() },
        )
        Text(
            brandString(if (first.theirs) R.string.first_answer_matches else R.string.first_answered_matches),
            style = t.type.body,
            color = t.colors.text2,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = Space.xs),
        )
        TextAction(brandString(R.string.chat_start_profile), onProfile, enabled = !state.profileLoading)
    }
}

/** The reader's photo and theirs, one over the other, with the match's heart where they meet. */
@Composable
internal fun TwoFaces(state: ChatUiState, face: Dp, modifier: Modifier = Modifier) {
    val own = remember(state.own?.photos) { (ownMatchPhoto(state.own?.photos.orEmpty()) { null } as? MatchPhoto.Remote)?.photo }
    Box(modifier.clearAndSetSemantics { }, contentAlignment = Alignment.BottomCenter) {
        Row(horizontalArrangement = Arrangement.spacedBy(-StartLayout.overlap)) {
            for (photo in listOf(own, state.conversation?.peer?.photo)) {
                val ground = threadInk().ground
                Box(Modifier.background(ground, CircleShape).padding(StartLayout.ring)) {
                    Avatar(face, photo = photo?.let { { PhotoImage(it, null, Modifier.fillMaxSize(), alignment = AvatarFocus, use = PhotoUse.Face) } })
                }
            }
        }
        HeartSeal(StartLayout.heart, ring = StartLayout.heartRing)
    }
}

/**
 * First words over the composer of a thread nobody has written in yet: a tap
 * puts one in the composer, to be sent or changed. All of them in a new
 * match, the best two once more when it has been silent for a day, and then
 * none ([FirstWords]). They come from the other's profile as this phone was
 * shown it; when the app has forgotten it since, they are the ones it made
 * of it then. [onOffered] hears of those worth remembering. Over the
 * keyboard of a short page they leave the room to the other's own question,
 * where there is one.
 */
@Composable
internal fun FirstWordsRow(state: ChatUiState, catalog: Catalog, shown: Boolean, onOffered: (List<String>) -> Unit, onPick: (String) -> Unit) {
    val t = AppTheme.template
    val touch = rememberHaptics()
    val words = firstWords(state, catalog)
    val offered by rememberUpdatedState(onOffered)
    LaunchedEffect(words) { if (state.peerCard != null && words.isNotEmpty()) offered(words) }
    val row = lastOf(words.takeIf { it.isNotEmpty() }?.let { if (state.begins.words == FirstWords.Best) it.take(BEST_WORDS) else it })
    val room = state.begins.question == null || roomFor(lines = 8)
    Comes(shown && room && words.isNotEmpty()) {
        HintRow(
            row.orEmpty(),
            HintTones.onPage(threadInk().capsule, t.shadows.segShadow),
            onChoose = {
                touch(Touch.Select)
                onPick(it)
            },
        )
    }
}

/** What the thread of [state] offers to begin with; nothing is read or made for one that has begun. */
@Composable
private fun firstWords(state: ChatUiState, catalog: Catalog): List<String> {
    if (!state.starts || state.begins.words == FirstWords.None) return emptyList()
    val stored = rememberOwnProfileRead()
    val made = rememberHints(state.peerCard, catalog, state.own?.let { OwnProfileRead.Done(it) } ?: stored)
    return if (state.peerCard == null && state.begins.before.isNotEmpty()) state.begins.before.take(made.size) else made
}

/** How many a silent match is offered once more. */
private const val BEST_WORDS = 2

/** One thing two people have in common; [names] at most two of its kind, as the catalogue words them. */
internal data class Shared(val kind: SharedKind, val names: List<String>)

/** What can be said to be shared, in the order it is looked for: what they do comes before what they are. */
internal enum class SharedKind(val field: String?) {
    Interests("interests"), Sports("sports"), Food("food"), Pets("pets"), Languages("languages"), Month("birth_month"), City(null), Aim(null)
}

/**
 * The first thing [own] and [card] share, or null when there is nothing to
 * say. Answers that say "none" or "other" are not shared, nor is the
 * language the catalogue itself is in.
 */
internal fun sharedOf(own: OwnProfile, card: ProfileCard, catalog: Catalog): Shared? = SharedKind.entries.firstNotNullOfOrNull { kind ->
    val names = when (kind) {
        SharedKind.City -> listOfNotNull(card.city?.takeIf { it.id == own.city?.id && !card.traveling && !own.traveling }?.name)
        SharedKind.Aim -> listOfNotNull(card.intention?.takeIf { it == own.intention && it != Intention.Unknown && it != Intention.NotSure }?.wire)
        else -> catalog.fields.firstOrNull { it.key == kind.field && !it.isPrivate }?.let { both(it, own.fields, card.fields) }.orEmpty()
    }.filter { it.isNotBlank() }
    if (names.isEmpty()) null else Shared(kind, names.take(NAMES))
}

/** The options of [field] both chose, by their labels. */
private fun both(field: FieldDef, own: List<ProfileFieldValue>, theirs: List<ProfileFieldValue>): List<String> {
    fun chosen(values: List<ProfileFieldValue>): Set<Int> = values.firstOrNull { it.fieldId == field.id }?.let { it.options.orEmpty() + listOfNotNull(it.option) }.orEmpty().toSet()
    val shared = chosen(own) intersect chosen(theirs)
    return field.options.filter { it.id in shared && it.label !in SAYS_NOTHING }.map { it.label }
}

/** Catalogue answers that are no common ground: "other", "none", and the languages the app itself speaks to its reader. */
private val SAYS_NOTHING = setOf(
    "سایر", "هیچ‌کدام", "ندارم", "دوست دارم داشته باشم", "فارسی",
    "Other", "None", "Would like one", "English",
    "Diğer", "Hiçbiri", "Yok", "Bir tane isterim", "Türkçe",
)

private const val NAMES = 2

/** [shared] as a sentence. */
@Composable
private fun sharedWords(shared: Shared, catalog: Catalog): String {
    val names = if (shared.kind == SharedKind.Aim) {
        intentionLabel(Intention.entries.first { it.wire == shared.names.first() }, catalog).orEmpty()
    } else if (shared.names.size == 2) {
        brandString(R.string.chat_shared_two, shared.names[0], shared.names[1])
    } else {
        shared.names.first()
    }
    val sentence = when (shared.kind) {
        SharedKind.Interests, SharedKind.Sports -> R.string.chat_shared_into
        SharedKind.Food -> R.string.chat_shared_food
        SharedKind.Pets -> R.string.chat_shared_pet
        SharedKind.Languages -> R.string.chat_shared_language
        SharedKind.Month -> R.string.chat_shared_month
        SharedKind.City -> R.string.chat_shared_city
        SharedKind.Aim -> R.string.chat_shared_intention
    }
    return brandString(sentence, names)
}

internal object StartLayout {
    val edge = 16.dp
    /** As wide as the couplet under it. */
    val widest = 360.dp
    /** From this tall on, half of it type, the page holds the faces over a question and the couplet under it. */
    val roomy = 480.dp
    val smallCouplet = 264.dp
    val face = 84.dp
    val overlap = 26.dp
    val ring = 4.dp
    val heart = 34.dp
    val heartRing = 3.dp
}
