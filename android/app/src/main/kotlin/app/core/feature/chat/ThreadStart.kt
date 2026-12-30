package app.core.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.intentionLabel
import app.core.feature.match.MatchPhoto
import app.core.feature.match.matchOpeners
import app.core.feature.match.ownMatchPhoto
import app.core.feature.poem.SharedCoupletCard
import app.core.i18n.brandString
import app.core.media.PhotoImage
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
import app.core.ui.theme.Space
import app.core.ui.theme.outerShadow
import java.time.Instant

/**
 * A thread nobody has written in yet: the two of them, when they matched and
 * one true thing they share, as far as this phone knows the other's profile
 * (where it does not, the way to it), and the couplet that is theirs. The
 * first message takes its place; the couplet stays at the head of the thread.
 */
@Composable
internal fun ThreadStart(intro: ChatItem.Intro, state: ChatUiState, catalog: Catalog, room: ThreadRoom, onProfile: () -> Unit, now: Instant = rememberMinuteNow()) {
    val t = AppTheme.template
    val card = state.peerCard
    Box(Modifier.fillMaxSize().padding(remember(room) { room.lines(StartLayout.edge) }), contentAlignment = Alignment.Center) {
        Column(Modifier.verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
            TwoFaces(state, StartLayout.face)
            Text(
                introWords(intro, rememberChatClock(), now),
                style = t.type.h3,
                color = t.colors.text,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = Space.md).semantics { heading() },
            )
            val shared = remember(card, state.own, catalog) { if (card != null && state.own != null) sharedOf(state.own, card, catalog) else null }
            if (shared != null) {
                Text(sharedWords(shared, catalog), style = t.type.body, color = t.colors.text2, textAlign = TextAlign.Center, modifier = Modifier.padding(top = Space.xs))
            }
            if (card == null && !state.ended) TextAction(brandString(R.string.chat_start_profile), onProfile, enabled = !state.profileLoading)
            SharedCoupletCard(state.couplet, Modifier.padding(top = Space.xl))
        }
    }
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
            Avatar(StartLayout.face, photo = photo?.let { { PhotoImage(it, null, Modifier.fillMaxSize(), alignment = AvatarFocus) } })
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
                    Avatar(face, photo = photo?.let { { PhotoImage(it, null, Modifier.fillMaxSize(), alignment = AvatarFocus) } })
                }
            }
        }
        HeartSeal(StartLayout.heart, ring = StartLayout.heartRing)
    }
}

/**
 * First messages to begin with, over the composer: questions out of the
 * other's own answers when their profile is known here, then plain ones. A
 * tap puts one in the composer, to be sent or changed.
 */
@Composable
internal fun openers(card: ProfileCard?, catalog: Catalog): List<String> {
    val plain = listOf(brandString(R.string.match_opener_plain), brandString(R.string.chat_opener_weekend), brandString(R.string.chat_opener_song))
    val own = if (card == null) emptyList() else matchOpeners(card, catalog)
    return (own + plain).distinct().take(OPENERS)
}

private const val OPENERS = 3

@Composable
internal fun Openers(texts: List<String>, onPick: (String) -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val ink = threadInk()
    Row(
        modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = Space.lg),
        horizontalArrangement = Arrangement.spacedBy(Space.sm),
    ) {
        for (text in texts) {
            Box(
                Modifier.clip(CircleShape).clickable(role = Role.Button) { onPick(text) }.heightIn(min = Space.minTouch),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text,
                    style = t.type.bodyStrong.copy(textDirection = TextDirection.Content),
                    color = t.colors.text,
                    maxLines = 1,
                    modifier = Modifier
                        .outerShadow(CircleShape, t.shadows.segShadow)
                        .background(ink.capsule, CircleShape)
                        .padding(horizontal = StartLayout.chipPadH, vertical = StartLayout.chipPadV),
                )
            }
        }
    }
}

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

private object StartLayout {
    val edge = 16.dp
    val face = 84.dp
    val overlap = 26.dp
    val ring = 4.dp
    val heart = 34.dp
    val heartRing = 3.dp

    val chipPadH = 16.dp
    val chipPadV = 9.dp
}
