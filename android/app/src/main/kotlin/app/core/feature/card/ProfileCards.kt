package app.core.feature.card

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import app.core.R
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.model.Catalog
import app.core.model.City
import app.core.model.DistanceUnit
import app.core.model.FieldDef
import app.core.model.Intention
import app.core.model.ProfileCard
import app.core.ui.components.HeartSeal
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.TemplateTints
import app.core.ui.theme.Tint
import kotlinx.coroutines.flow.drop
import net.engawapg.lib.zoomable.rememberZoomState
import net.engawapg.lib.zoomable.snapBackZoomable

/** The tint of a card on the page, by name: what it is depends on the template. */
internal enum class CardTint { Violet, Rose, Sand, Mint, Sky }

internal fun TemplateTints.of(tint: CardTint): Tint = when (tint) {
    CardTint.Violet -> violet
    CardTint.Rose -> rose
    CardTint.Sand -> sand
    CardTint.Mint -> mint
    CardTint.Sky -> sky
}

/** A card's ground in its tint: the light falls on it from the top end, in the colour of its words. */
internal fun Modifier.tinted(tint: Tint, shape: Shape): Modifier = background(tint.fill, shape).drawWithCache {
    val reach = size.width * 0.75f
    val end = if (layoutDirection == LayoutDirection.Rtl) 0f else size.width
    val light = Brush.radialGradient(listOf(tint.ink.copy(alpha = CardLayout.LIGHT), tint.ink.copy(alpha = 0f)), Offset(end, 0f), reach.coerceAtLeast(1f))
    val outline = shape.createOutline(size, layoutDirection, this)
    onDrawBehind { drawOutline(outline, light) }
}

/** What someone looks for has a colour of its own. */
internal fun goalTint(intention: Intention): CardTint = when (intention) {
    Intention.Serious -> CardTint.Rose
    Intention.Marriage -> CardTint.Sand
    Intention.Friendship -> CardTint.Mint
    Intention.NotSure, Intention.Unknown -> CardTint.Sky
}

/**
 * The tints of the page's cards by their keys: each written answer has the
 * next one round, and no two cards that follow each other share one. Violet
 * is the voice's.
 */
internal fun cardTints(sections: List<ProfileSection>): Map<String, CardTint> {
    val tinted = sections.filter { it is ProfileSection.Goal || it is ProfileSection.PromptBlock }
    val (written, others) = tinted.partition { it is ProfileSection.PromptBlock && !it.voice }
    val tints = others.associate { it.key to if (it is ProfileSection.Goal) goalTint(it.intention) else CardTint.Violet }
    val before = written.firstOrNull()?.let { tinted.getOrNull(tinted.indexOf(it) - 1) }?.let { tints[it.key] }
    return tints + written.map { it.key }.zip(answerTints(before, written.size))
}

/** The tints of [count] written answers one after the other, the first of them after a card in [before]. */
internal fun answerTints(before: CardTint?, count: Int): List<CardTint> {
    val start = if (ANSWER_TINTS.first() == before) 1 else 0
    return List(count) { ANSWER_TINTS[(start + it) % ANSWER_TINTS.size] }
}

private val ANSWER_TINTS = listOf(CardTint.Sand, CardTint.Mint, CardTint.Sky, CardTint.Rose)

/** What they look for: its icon and its words on its own colour, and a line when the reader ([shared]) looks for the same. */
@Composable
internal fun GoalCard(goal: ProfileSection.Goal, catalog: Catalog, shared: Boolean) {
    val t = AppTheme.template
    val tint = t.tints.of(goalTint(goal.intention))
    Row(
        Modifier
            .fillMaxWidth()
            .tinted(tint, RoundedCornerShape(t.radii.xl))
            .padding(CardLayout.pad)
            .semantics(mergeDescendants = true) { },
        horizontalArrangement = Arrangement.spacedBy(CardLayout.goalGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CardSign(intentionIcon(goal.intention), tint)
        Column(Modifier.weight(1f)) {
            Text(brandString(R.string.profile_goal_label), style = t.type.section, color = tint.ink)
            Text(intentionLabel(goal.intention, catalog).orEmpty(), style = t.type.h2, color = t.colors.text)
            if (shared) SharedLine(brandString(R.string.profile_goal_shared), Modifier.padding(top = CardLayout.sharedTop))
        }
    }
}

/** The picture a card starts with, in its own colour. */
@Composable
internal fun CardSign(icon: ImageVector, tint: Tint) {
    Box(Modifier.size(CardLayout.goalIcon).background(tint.ink.copy(alpha = 0.12f), CircleShape), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(CardLayout.goalIcon * 0.52f))
    }
}

/** What the reader has in common with them, said in violet with a small mark. */
@Composable
private fun SharedLine(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(CardLayout.markGap), verticalAlignment = Alignment.CenterVertically) {
        SharedMark()
        Text(text, style = t.type.captionStrong, color = t.colors.primary)
    }
}

@Composable
private fun SharedMark() {
    val t = AppTheme.template
    Box(Modifier.size(CardLayout.mark).background(t.paints.tagFill, CircleShape), contentAlignment = Alignment.Center) {
        Icon(AppIcons.CheckHeavy, contentDescription = null, tint = t.colors.onPrimary, modifier = Modifier.size(CardLayout.mark * 0.62f))
    }
}

/** «درباره‌ی من», in type that is easy to read. */
@Composable
internal fun AboutBlock(text: String) {
    val t = AppTheme.template
    Column(Modifier.fillMaxWidth().padding(top = CardLayout.openTop)) {
        PartTitle(brandString(R.string.profile_view_about))
        Text(
            text,
            style = aboutType(),
            color = t.colors.text,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** What someone wrote about themselves: large and light, and each text in its own direction (a Persian about in an English page). */
@Composable
@ReadOnlyComposable
internal fun aboutType(): TextStyle = AppTheme.template.type.quote.copy(fontWeight = FontWeight.Normal, textDirection = TextDirection.Content)

/** What a part of the page without a card of its own is. */
@Composable
internal fun PartTitle(text: String, modifier: Modifier = Modifier, icon: ImageVector? = null) {
    val t = AppTheme.template
    Row(modifier.padding(bottom = CardLayout.titleBottom), horizontalArrangement = Arrangement.spacedBy(CardLayout.markGap), verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) Icon(icon, contentDescription = null, tint = t.colors.text2, modifier = Modifier.size(CardLayout.titleIcon))
        Text(text, style = t.type.section, color = t.colors.text2, modifier = Modifier.semantics { heading() })
    }
}

/**
 * One short thing about them on a chip: [label] says what [value] is an
 * answer to where the value alone would not. [said] are words of its own.
 */
@Immutable
internal data class PageFact(val icon: ImageVector, val label: String, val value: String, val plain: Boolean = true, val shared: Boolean = false, val said: String? = null)

/** The facts of [section] as chips: height and education, the job and the city, then the rest as the catalogue orders it. */
@Composable
internal fun pageFacts(card: ProfileCard, catalog: Catalog, section: ProfileSection.Facts, shared: Set<Int>, number: (Int) -> String): List<PageFact> {
    val fields = catalog.fields.associateBy { it.id }
    val numbers = card.fields.associate { it.fieldId to it.number }
    val unit = LocalDistanceUnit.current
    val (first, rest) = section.lines.partition { fields[it.fieldId]?.key in FIRST_FACTS }
    @Composable
    fun fact(line: FieldLine): PageFact {
        val field = fields[line.fieldId]
        val key = field?.key.orEmpty()
        return PageFact(
            fieldIcon(key), line.label, factValue(field, line, numbers[line.fieldId], unit, number), plain = key in PLAIN_FACTS, shared = line.fieldId in shared,
            said = if (key == ORIGIN_KEY && field?.kind == "place") brandString(R.string.profile_fact_from, isolate(line.value)) else null,
        )
    }
    return buildList {
        first.forEach { add(fact(it)) }
        section.job?.let { add(PageFact(ProfileIcons.Job, brandString(R.string.edit_work), it)) }
        placeFact(section.city, section.traveling)?.let(::add)
        rest.forEach { add(fact(it)) }
    }
}

@Composable
private fun placeFact(city: City?, traveling: Boolean): PageFact? =
    cityText(city, traveling)?.let { PageFact(AppIcons.Pin, brandString(R.string.profile_fact_city), it) }

/** A field's value as a chip says it: a height in the reader's words and units, «۱۶۸ سانت» or "5′ 6″". */
@Composable
private fun factValue(field: FieldDef?, line: FieldLine, value: Int?, unit: DistanceUnit, number: (Int) -> String): String {
    val centimetres = field?.kind == "number" && value != null && (field.unit.equals("cm", ignoreCase = true) || (field.unit.isNullOrEmpty() && field.key == HEIGHT_KEY))
    return if (centimetres) heightFact(value, unit, number) else line.value
}

private val FIRST_FACTS = setOf(HEIGHT_KEY, "education")

/** The fields whose answers say what they are about; any other chip says its question too («سیگار: نه»). */
private val PLAIN_FACTS = setOf(HEIGHT_KEY, "education", "workplace", "kids", "family_plans", "personality", "religion", "birth_month")

/** The short things as chips with an icon each; what the reader shares is violet, with a small mark. */
@Composable
internal fun FactChips(facts: List<PageFact>) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(CardLayout.chipGap), verticalArrangement = Arrangement.spacedBy(CardLayout.chipGap)) {
        facts.forEach { fact ->
            val whole = brandString(R.string.profile_fact_labelled, fact.label, fact.value)
            PageChip(fact.said ?: if (fact.plain) fact.value else whole, whole, shared = fact.shared, icon = fact.icon)
        }
    }
}

/** A multiple-choice field: what it is, and its options as chips, the ones the reader chose too ([shared]) first. */
@Composable
internal fun ChoiceChips(section: ProfileSection.Chips, icon: ImageVector, shared: Set<Int>) {
    Column(Modifier.fillMaxWidth().padding(top = CardLayout.openTop)) {
        PartTitle(section.label, icon = icon)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(CardLayout.chipGap), verticalArrangement = Arrangement.spacedBy(CardLayout.chipGap)) {
            section.options.sortedByDescending { it.id in shared }.forEach { PageChip(it.label, spoken = null, shared = it.id in shared) }
        }
    }
}

/** A quiet chip, 40 dp high and higher with larger type. [spoken] where TalkBack needs more than its [text]. */
@Composable
private fun PageChip(text: String, spoken: String?, shared: Boolean, icon: ImageVector? = null) {
    val t = AppTheme.template
    val said = if (shared) brandString(R.string.profile_chip_shared, spoken ?: text) else spoken
    Row(
        Modifier
            .heightIn(min = CardLayout.chip)
            .background(if (shared) t.tints.violet.fill else t.colors.surface2, CircleShape)
            .padding(start = if (icon != null) CardLayout.chipIconPad else CardLayout.chipPad, end = if (shared) CardLayout.chipIconPad else CardLayout.chipPad, top = 6.dp, bottom = 6.dp)
            // One node with the whole sentence: the text's own node would otherwise be what TalkBack stops on.
            .then(if (said != null) Modifier.clearAndSetSemantics { contentDescription = said } else Modifier),
        horizontalArrangement = Arrangement.spacedBy(CardLayout.chipIconGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = if (shared) t.tints.violet.ink else t.colors.text2, modifier = Modifier.size(CardLayout.chipIcon))
        Text(text, style = if (shared) t.type.chipStrong else t.type.labelSm, color = if (shared) t.tints.violet.ink else t.colors.text, modifier = Modifier.weight(1f, fill = false))
        if (shared) SharedMark()
    }
}

/** One written answer as others read it, with the heart that likes exactly this at its corner. */
@Composable
internal fun AnswerCard(question: String?, answer: String, tint: Tint, onLike: (() -> Unit)?) {
    QuoteCard(question, answer, tint) { if (onLike != null) LikeHeart(brandString(R.string.ui_like_answer), onLike) }
}

/**
 * A question and its answer on a card of its own colour: the question small,
 * the answer large, [below] it a line of its own, and at the [corner] what
 * can be done with it.
 */
@Composable
internal fun QuoteCard(
    question: String?,
    answer: String,
    tint: Tint,
    modifier: Modifier = Modifier,
    style: TextStyle = answerStyle(answer),
    below: (@Composable () -> Unit)? = null,
    corner: @Composable () -> Unit,
) {
    val t = AppTheme.template
    Box(modifier.fillMaxWidth().tinted(tint, RoundedCornerShape(t.radii.xl))) {
        Icon(
            AppIcons.Quote,
            contentDescription = null,
            tint = tint.ink.copy(alpha = CardLayout.QUOTE_ALPHA),
            modifier = Modifier.align(Alignment.TopEnd).padding(top = CardLayout.quoteTop, end = CardLayout.quoteEnd).size(CardLayout.quote),
        )
        Column(Modifier.fillMaxWidth().padding(CardLayout.pad)) {
            if (question != null) Text(question, style = t.type.section, color = tint.ink, modifier = Modifier.padding(end = CardLayout.quote))
            Row(Modifier.padding(top = CardLayout.answerTop), horizontalArrangement = Arrangement.spacedBy(CardLayout.answerGap), verticalAlignment = Alignment.Bottom) {
                Text(
                    answer,
                    style = style.copy(textDirection = TextDirection.Content),
                    color = t.colors.text,
                    // The whole width, so a Persian answer in an English page starts at the right, as it reads.
                    modifier = Modifier.weight(1f).heightIn(min = CardLayout.heart),
                )
                corner()
            }
            below?.invoke()
        }
    }
}

/** A few words are said large, a story in type that reads on. */
@Composable
internal fun answerStyle(answer: String): TextStyle {
    val type = AppTheme.template.type
    return when {
        answer.length <= CardLayout.FEW -> type.h1
        answer.length <= CardLayout.SOME -> type.quote.copy(fontSize = type.h2.fontSize * 1.1f, lineHeight = type.h2.fontSize * 1.1f * 1.55f)
        else -> type.quote
    }
}

/** The heart that likes one thing on the page: a 44 dp seal in a 52 dp target, with a beat when it is touched. */
@Composable
internal fun LikeHeart(description: String, onClick: () -> Unit, modifier: Modifier = Modifier, onPhoto: Boolean = false) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed, 0.82f)
    Box(
        modifier
            // Its round edge, not its target's, stands on the card's own margin.
            .offset(x = CardLayout.heartInset, y = CardLayout.heartInset)
            .size(CardLayout.heartTarget)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .clearAndSetSemantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        HeartSeal(CardLayout.heart + if (onPhoto) CardLayout.heartRing * 2 else 0.dp, ring = if (onPhoto) CardLayout.heartRing else 0.dp)
    }
}

/** One more photo, or two side by side. [onCloser] says when one of them is looked at closer, and when no more. */
@Composable
internal fun PagePhotos(section: ProfileSection.Photos, number: (Int) -> String, onLike: ((Int) -> Unit)?, onCloser: (Boolean) -> Unit) {
    val alone = section.photos.size == 1
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(CardLayout.gap)) {
        section.photos.forEach { photo ->
            PagePhoto(photo, section.count, if (alone) alonePhotoRatio(photo) else CardLayout.PAIR_RATIO, number, onLike, onCloser, Modifier.weight(1f))
        }
    }
}

private fun alonePhotoRatio(photo: PhotoAt): Float =
    if (photo.photo.w > 0 && photo.photo.h > 0) (photo.photo.w.toFloat() / photo.photo.h).coerceIn(CardLayout.TALLEST, CardLayout.WIDEST) else CardLayout.PAIR_RATIO

/** A photo on the page with its own heart; two fingers look closer, and it goes back when they let go. */
@Composable
private fun PagePhoto(photo: PhotoAt, count: Int, ratio: Float, number: (Int) -> String, onLike: ((Int) -> Unit)?, onCloser: (Boolean) -> Unit, modifier: Modifier) {
    val t = AppTheme.template
    val description = brandString(R.string.profile_view_photo, number(photo.index + 1), number(count))
    val shape = RoundedCornerShape(t.radii.xl)
    val zoom = rememberZoomState()
    val closer by remember(zoom) { derivedStateOf { zoom.scale > 1f } }
    val tell by rememberUpdatedState(onCloser)
    LaunchedEffect(zoom) { snapshotFlow { closer }.drop(1).collect { tell(it) } }
    Box(modifier.zIndex(if (closer) 1f else 0f)) {
        PhotoImage(
            photo.photo,
            contentDescription = null,
            alignment = HeroLayout.cut,
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(ratio)
                // Said here, not by the picture: one that is still on its way is a photo of theirs too.
                .semantics {
                    contentDescription = description
                    role = Role.Image
                }
                .snapBackZoomable(zoom)
                .clip(shape)
                .background(t.colors.photoPlaceholder)
                .photoEdge(shape),
        )
        if (onLike != null) {
            LikeHeart(brandString(R.string.like_photo), { onLike(photo.index) }, Modifier.align(Alignment.BottomEnd).padding(CardLayout.photoHeart).alpha(if (closer) 0f else 1f), onPhoto = true)
        }
    }
}

/** A hair of the page's ink round a photo: a white sky on a white page keeps its edge. */
@Composable
@ReadOnlyComposable
internal fun Modifier.photoEdge(shape: Shape): Modifier = border(CardLayout.photoEdge, AppTheme.template.colors.text.copy(alpha = CardLayout.PHOTO_EDGE), shape)

/** Report and block as one quiet row at the page's end. */
@Composable
internal fun SafetyRow(card: ProfileCard, onReport: (() -> Unit)?, onBlock: (() -> Unit)?) {
    FlowRow(Modifier.fillMaxWidth().padding(top = CardLayout.safetyTop), horizontalArrangement = Arrangement.Center) {
        if (onReport != null) TextAction(brandString(R.string.profile_report, isolate(card.name)), onReport, kind = TextActionKind.Neutral)
        if (onReport != null && onBlock != null) {
            val dot = AppTheme.template.colors.text3
            Box(Modifier.align(Alignment.CenterVertically).size(CardLayout.safetyDot).background(dot, CircleShape))
        }
        if (onBlock != null) TextAction(brandString(R.string.profile_block), onBlock, kind = TextActionKind.Neutral)
    }
}

/** The page's cards: what is inside them and what is between them. */
internal object CardLayout {
    /** Between two cards, and above a part with no card of its own. */
    val gap = 12.dp
    val openTop = 12.dp
    val pad = 20.dp

    val goalIcon = 52.dp
    val goalGap = 16.dp
    val sharedTop = 6.dp
    val mark = 16.dp
    val markGap = 6.dp

    val titleBottom = 10.dp
    val titleIcon = 18.dp

    val photoEdge = 1.dp
    const val PHOTO_EDGE = 0.07f

    val chip = 40.dp
    val chipGap = 8.dp
    val chipPad = 16.dp
    val chipIconPad = 12.dp
    val chipIconGap = 8.dp
    val chipIcon = 20.dp

    /** How much of a tint's ink lights its card's corner. */
    const val LIGHT = 0.12f

    val quote = 56.dp
    val quoteTop = 10.dp
    val quoteEnd = 12.dp
    const val QUOTE_ALPHA = 0.13f
    val answerTop = 10.dp
    val answerGap = 10.dp
    const val FEW = 34
    const val SOME = 100

    val heart = 44.dp
    val heartRing = 3.dp
    val heartTarget = 52.dp
    val heartInset = 8.dp
    val photoHeart = 12.dp

    const val PAIR_RATIO = 0.8f
    const val TALLEST = 0.72f
    const val WIDEST = 1.25f

    val safetyTop = 20.dp
    val safetyDot = 3.dp
}
