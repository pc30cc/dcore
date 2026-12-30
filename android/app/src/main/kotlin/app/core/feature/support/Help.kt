@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.support

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.i18n.searchFold
import app.core.model.HelpArticle
import app.core.model.HelpDocument
import app.core.model.HelpTopic
import app.core.model.HelpTopicKind
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.components.AppBarTitle
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppTextField
import app.core.ui.components.FailedState
import app.core.ui.components.IconTile
import app.core.ui.components.LocalRowReach
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PrimaryButton
import app.core.ui.components.PushedAppBar
import app.core.ui.components.QuietAction
import app.core.ui.components.QuietActions
import app.core.ui.components.SectionLabel
import app.core.ui.components.SettingsGroup
import app.core.ui.components.SheetBody
import app.core.ui.components.SkeletonLine
import app.core.ui.components.SkeletonSwap
import app.core.ui.components.SkeletonTile
import app.core.ui.components.Unfolding
import app.core.ui.components.evenLines
import app.core.ui.components.pressScale
import app.core.ui.components.reaching
import app.core.ui.components.rowLine
import app.core.ui.components.skeleton
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The help page: the document (the one stored on the phone first, then the server's), or why there is none. */
data class HelpState(
    val document: HelpDocument? = null,
    val failed: Boolean = false,
    val offline: Boolean = false,
)

/**
 * `GET /v1/help`, revalidated each time the page comes to the front; the
 * document stored on the phone shows at once (and offline), the server's
 * answer replaces it.
 */
class HelpModel(private val api: ServerApi, private val locale: String) : ViewModel() {
    private val _state = MutableStateFlow(HelpState())
    val state: StateFlow<HelpState> = _state.asStateFlow()
    private var reading: Job? = null

    fun refresh() {
        if (reading?.isActive == true) return
        // A retry shows its reading again, not the last failure.
        _state.update { it.copy(failed = false, offline = false) }
        reading = viewModelScope.launch {
            if (_state.value.document == null) {
                runCatchingUnlessCancelled { api.cachedHelp(locale) }.getOrNull()?.let { stored ->
                    _state.update { it.copy(document = stored) }
                }
            }
            runCatchingUnlessCancelled { api.help(locale).value }
                .onSuccess { document -> _state.update { HelpState(document = document) } }
                .onFailure { e -> _state.update { it.copy(failed = true, offline = e is ApiError.Network) } }
        }
    }
}

/** Settings → «کمک و پشتیبانی» → «سؤال‌های رایج»; [onContact] writes to the team. */
@Composable
fun HelpRoute(onBack: () -> Unit, onContact: () -> Unit) {
    val graph = LocalAppGraph.current
    val locale = screenLanguage().tag
    val model: HelpModel = viewModel(key = "help:$locale") { HelpModel(graph.api, locale) }
    val state by model.state.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.refresh() }
    HelpScreen(state, onBack = onBack, onRetry = model::refresh, onContact = onContact)
}

/**
 * The help page: what the person is looking for, asked at the top with the
 * search field (it filters on the phone, question and answer, in the page's
 * language); where a long document offers a start, one question of each
 * topic as a card that opens to its answer; then every question under its
 * topic, each opening in its place; and the team, for whoever did not find
 * an answer, also when there is nothing else to show.
 */
@Composable
fun HelpScreen(state: HelpState, onBack: () -> Unit, onRetry: () -> Unit, onContact: () -> Unit) {
    val t = AppTheme.template
    val document = state.document
    val list = rememberLazyListState()
    Box(Modifier.fillMaxSize().background(t.colors.bg).pageWash()) {
        Column(Modifier.fillMaxSize()) {
            PushedAppBar(onBack = onBack, clear = true, under = { list.canScrollBackward }) { AppBarTitle(brandString(R.string.help_title)) }
            SkeletonSwap(loading = document == null && !state.failed, modifier = Modifier.fillMaxSize(), skeleton = { SkeletonHelp() }) {
                if (document == null) {
                    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) { FailedState(state.offline, onRetry) }
                } else {
                    Questions(document, list, onContact)
                }
            }
        }
    }
}

@Composable
private fun Questions(document: HelpDocument, list: LazyListState, onContact: () -> Unit) {
    val t = AppTheme.template
    var query by rememberSaveable { mutableStateOf("") }
    var open by rememberSaveable { mutableStateOf(emptyList<Int>()) }
    // The question a card opened, read in a sheet.
    var reading by rememberSaveable { mutableStateOf<Int?>(null) }
    val topics = remember(document, query) { document.matching(query) }
    val starts = remember(document) { document.starts() }
    val only = query.isNotBlank() && topics.sumOf { it.articles.size } == 1
    LazyColumn(
        state = list,
        contentPadding = PaddingValues(top = HelpLayout.top, bottom = HelpLayout.bottom),
        modifier = Modifier.fillMaxSize().navigationBarsPadding(),
    ) {
        if (document.topics.isNotEmpty()) {
            item(key = "search") {
                Column(Modifier.padding(horizontal = Space.gutter)) {
                    Text(
                        brandString(R.string.help_ask),
                        style = t.type.h1.evenLines(),
                        color = t.colors.text,
                        modifier = Modifier.padding(bottom = HelpLayout.askBottom).semantics { heading() },
                    )
                    AppTextField(
                        value = query,
                        onValueChange = { query = it },
                        placeholder = brandString(R.string.help_search),
                        icon = AppIcons.Search,
                        clearable = true,
                        maxLength = SEARCH_MAX,
                        counted = false,
                    )
                }
            }
        }
        if (query.isBlank() && starts.isNotEmpty()) {
            item(key = "starts") {
                Column {
                    SectionLabel(brandString(R.string.help_start), Modifier.padding(start = Space.gutter, end = Space.gutter, top = HelpLayout.sectionTop, bottom = HelpLayout.labelBottom))
                    Starts(starts) { reading = it.id }
                }
            }
        }
        if (query.isNotBlank() && topics.isEmpty()) {
            item(key = "none") { NothingFound(query.trim(), Modifier.padding(horizontal = Space.gutter)) }
        }
        // Topics this build does not know all read as Unknown: the position keeps their keys apart.
        itemsIndexed(topics, key = { index, topic -> "${topic.topic.wire}:$index" }) { _, topic ->
            Column(Modifier.padding(horizontal = Space.gutter)) {
                TopicTitle(topic.topic, Modifier.padding(top = HelpLayout.topicTop, bottom = HelpLayout.labelBottom))
                SettingsGroup {
                    topic.articles.forEachIndexed { index, article ->
                        ArticleRow(article, expanded = only || article.id in open, divider = index > 0) {
                            open = if (article.id in open) open - article.id else open + article.id
                        }
                    }
                }
            }
        }
        item(key = "contact") {
            TeamCard(
                title = brandString(R.string.help_not_found),
                line = brandString(R.string.help_write),
                action = brandString(R.string.help_contact),
                onAction = onContact,
                modifier = Modifier.padding(start = Space.gutter, end = Space.gutter, top = HelpLayout.contactTop),
            )
        }
    }
    reading?.let { id ->
        val article = document.topics.firstNotNullOfOrNull { topic -> topic.articles.firstOrNull { it.id == id } }
        if (article == null) reading = null else AnswerSheet(article, onContact, onDismiss = { reading = null })
    }
}

/**
 * Where to start in a long document: the first question of each topic, as
 * the team ordered them. A document that fits a screen or so needs none.
 */
internal fun HelpDocument.starts(): List<Pair<HelpTopicKind, HelpArticle>> =
    if (topics.sumOf { it.articles.size } < LONG_DOCUMENT) emptyList() else topics.mapNotNull { topic -> topic.articles.firstOrNull()?.let { topic.topic to it } }.take(STARTS_MOST)

/** The questions to start with, on cards side by side, each as tall as the tallest. */
@Composable
private fun Starts(starts: List<Pair<HelpTopicKind, HelpArticle>>, onOpen: (HelpArticle) -> Unit) {
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).height(IntrinsicSize.Max).padding(horizontal = Space.gutter),
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        starts.forEach { (topic, article) -> StartCard(topic, article, Modifier.fillMaxHeight()) { onOpen(article) } }
    }
}

/** A question to start with, on a card of its own; a tap reads its answer. */
@Composable
private fun StartCard(topic: HelpTopicKind, article: HelpArticle, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val t = AppTheme.template
    val look = helpTopicLook(topic)
    val shape = RoundedCornerShape(t.radii.card)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Column(
        modifier
            .testTag(HELP_START_TAG)
            .width(HelpLayout.start)
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .templateCard(shape)
            .clip(shape)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .padding(Space.lg),
        verticalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            IconTile(look.icon, look.tint, size = HelpLayout.startTile)
            Icon(AppIcons.ChevronEnd, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(HelpLayout.chevron))
        }
        Text(
            article.question,
            style = t.type.bodyStrong.copy(textDirection = TextDirection.Content).evenLines(),
            color = t.colors.text,
            minLines = START_LINES,
            maxLines = START_LINES_MOST,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** A question of a card, read: its answer, and the team for whoever still has one. */
@Composable
private fun AnswerSheet(article: HelpArticle, onContact: () -> Unit, onDismiss: () -> Unit) {
    AppBottomSheet(onDismissRequest = onDismiss) {
        SheetBody(title = article.question) {
            val close = LocalSheetClose.current
            Answer(article.answer)
            QuietActions(Modifier.padding(top = HelpLayout.answerActions)) {
                QuietAction(brandString(R.string.help_contact), { close(onContact) }, icon = AppIcons.Message)
            }
        }
    }
}

/** An answer's words, its web addresses links. */
@Composable
private fun Answer(answer: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val linkStyle = TextLinkStyles(SpanStyle(color = t.colors.primary, textDecoration = TextDecoration.Underline))
    Text(
        remember(answer, linkStyle) { linked(answer, linkStyle) },
        style = t.type.body.copy(textDirection = TextDirection.Content),
        color = t.colors.text2,
        modifier = modifier,
    )
}

/** A topic over its questions: its icon on its own colour, and its name. */
@Composable
private fun TopicTitle(topic: HelpTopicKind, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val look = helpTopicLook(topic)
    Row(
        modifier.fillMaxWidth().semantics(mergeDescendants = true) { heading() },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(HelpLayout.titleGap),
    ) {
        IconTile(look.icon, look.tint, size = HelpLayout.topicTile)
        Text(brandString(topicName(topic)), style = t.type.h3, color = t.colors.text)
    }
}

/** A question that opens to its answer in its place. */
@Composable
private fun ArticleRow(article: HelpArticle, expanded: Boolean, divider: Boolean, onToggle: () -> Unit) {
    val t = AppTheme.template
    val state = brandString(if (expanded) R.string.help_expanded else R.string.help_collapsed)
    val reach = LocalRowReach.current
    val still = LocalReducedMotion.current
    val turn = animateFloatAsState(if (expanded) 180f else 0f, tween(if (still) 0 else Motion.MEDIUM_MS, easing = Motion.Standard), label = "chevron")
    Column(Modifier.fillMaxWidth().then(if (divider) Modifier.rowLine(t.colors.line, 0.dp) else Modifier)) {
        Row(
            Modifier
                .fillMaxWidth()
                .reaching(reach)
                .heightIn(min = HelpLayout.row)
                .clickable(role = Role.Button, onClick = onToggle)
                .semantics { stateDescription = state }
                .padding(horizontal = reach, vertical = HelpLayout.rowPad),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(HelpLayout.rowGap),
        ) {
            Text(
                article.question,
                style = t.type.bodyStrong.copy(textDirection = TextDirection.Content).evenLines(),
                color = t.colors.text,
                modifier = Modifier.weight(1f),
            )
            Icon(AppIcons.ChevronDown, contentDescription = null, tint = t.colors.text3, modifier = Modifier.size(HelpLayout.chevron).graphicsLayer { rotationZ = turn.value })
        }
        Unfolding(expanded) { Answer(article.answer, Modifier.padding(bottom = HelpLayout.answerBottom)) }
    }
}

/** No question holds those words: said as it is; the team stands right under it. */
@Composable
private fun NothingFound(query: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(
        modifier.fillMaxWidth().padding(top = HelpLayout.topicTop),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.md),
    ) {
        IconTile(AppIcons.Search, t.tints.sand)
        Text(brandString(R.string.help_no_match, query), style = t.type.body.evenLines(), color = t.colors.text2, modifier = Modifier.weight(1f))
    }
}

/** The team behind a page of answers: who writes back, a line about it and the button that starts the talk. */
@Composable
internal fun TeamCard(title: String, line: String, action: String, onAction: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.card)
    Column(modifier.fillMaxWidth().templateCard(shape).clip(shape).pageWash().padding(Space.lg), verticalArrangement = Arrangement.spacedBy(Space.lg)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
            TeamAvatar(HelpLayout.team)
            Column(Modifier.weight(1f)) {
                Text(title, style = t.type.h3.evenLines(), color = t.colors.text)
                Text(line, style = t.type.bodySm.evenLines(), color = t.colors.text2)
            }
        }
        PrimaryButton(action, onAction, medium = true)
    }
}

@Composable
private fun SkeletonHelp() {
    val t = AppTheme.template
    val title = brandString(R.string.help_title)
    val card = RoundedCornerShape(t.radii.card)
    Column(Modifier.fillMaxSize().padding(top = HelpLayout.top).clearAndSetSemantics { contentDescription = title }) {
        Column(Modifier.padding(horizontal = Space.gutter)) {
            SkeletonLine(HelpLayout.askWait, Modifier.padding(vertical = HelpLayout.lineGapWait), height = HelpLayout.askHeight)
            Box(Modifier.padding(top = HelpLayout.askBottom).fillMaxWidth().height(HelpLayout.searchWait).skeleton(RoundedCornerShape(t.radii.field)))
            SkeletonLine(HelpLayout.startLabelWait, Modifier.padding(top = HelpLayout.sectionTop + HelpLayout.labelEdgeWait, bottom = HelpLayout.labelBottom + HelpLayout.labelEdgeWait), height = HelpLayout.smallWait)
        }
        // As wide as the cards themselves, so the next one looks in at the edge here too.
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState(), enabled = false).padding(horizontal = Space.gutter),
            horizontalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            repeat(3) {
                Column(
                    Modifier.size(HelpLayout.start, HelpLayout.startWait).templateCard(card).padding(Space.lg),
                    verticalArrangement = Arrangement.spacedBy(HelpLayout.lineGapWait),
                ) {
                    SkeletonTile(HelpLayout.startTile, Modifier.padding(bottom = HelpLayout.lineGapWait))
                    SkeletonLine(HelpLayout.questionWait)
                    SkeletonLine(HelpLayout.questionEndWait)
                }
            }
        }
        Column(Modifier.padding(horizontal = Space.gutter)) {
            Row(
                Modifier.padding(top = HelpLayout.topicTop, bottom = HelpLayout.labelBottom),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(HelpLayout.titleGap),
            ) {
                SkeletonTile(HelpLayout.topicTile)
                SkeletonLine(HelpLayout.topicWait)
            }
            SettingsGroup {
                for (question in listOf(HelpLayout.rowWait, HelpLayout.rowLongWait, HelpLayout.rowWait)) {
                    Box(Modifier.height(HelpLayout.row), contentAlignment = Alignment.CenterStart) { SkeletonLine(question) }
                }
            }
        }
    }
}

private fun topicName(topic: HelpTopicKind): Int = when (topic) {
    HelpTopicKind.Account -> R.string.help_topic_account
    HelpTopicKind.Profile -> R.string.help_topic_profile
    HelpTopicKind.Matching -> R.string.help_topic_matching
    HelpTopicKind.ChatCalls -> R.string.help_topic_chat_calls
    HelpTopicKind.Safety -> R.string.help_topic_safety
    HelpTopicKind.Subscriptions -> R.string.help_topic_subscriptions
    HelpTopicKind.Privacy -> R.string.help_topic_privacy
    HelpTopicKind.SignIn -> R.string.help_topic_sign_in
    HelpTopicKind.Unknown -> R.string.help_topic_other
}

/** The topics whose questions or answers hold every word of [query] (case, accents, the dotless i, Arabic letter forms and ZWNJ aside); all of them for a blank one. */
internal fun HelpDocument.matching(query: String): List<HelpTopic> {
    val words = searchable(query).split(' ').filter { it.isNotEmpty() }
    val shown = topics.filter { it.articles.isNotEmpty() }
    if (words.isEmpty()) return shown
    return shown.mapNotNull { topic ->
        val hits = topic.articles.filter { article ->
            val text = searchable(article.question + " " + article.answer)
            words.all { it in text }
        }
        if (hits.isEmpty()) null else topic.copy(articles = hits)
    }
}

private fun searchable(text: String): String = searchFold(text, joiner = "").trim()

private val ADDRESS = Regex("https?://[^\\s]+")

/** [text] with each web address a link (a trailing full stop, comma or bracket stays text). */
internal fun linked(text: String, style: TextLinkStyles): AnnotatedString = buildAnnotatedString {
    var at = 0
    for (match in ADDRESS.findAll(text)) {
        val url = match.value.trimEnd('.', ',', ')', '»', '!', '?', '؟', '،')
        append(text.substring(at, match.range.first))
        withLink(LinkAnnotation.Url(url, style)) { append(url) }
        at = match.range.first + url.length
    }
    append(text.substring(at))
}

private const val SEARCH_MAX = 80

/** From this many questions on, the page offers a few to start with, at most this many. */
private const val LONG_DOCUMENT = 7
private const val STARTS_MOST = 5
private const val START_LINES = 2
private const val START_LINES_MOST = 3

/** A question's card at the page's start, for tests. */
internal const val HELP_START_TAG = "help.start"

/** The page on the design's phone (dp). */
internal object HelpLayout {
    val top = 4.dp
    val bottom = 24.dp
    val askBottom = 14.dp
    val askWait = 210.dp
    val askHeight = 28.dp
    val sectionTop = 22.dp
    val topicTop = 26.dp
    val labelBottom = 10.dp
    val topicTile = 28.dp
    val titleGap = 10.dp
    val row = 56.dp
    val rowPad = 12.dp
    val rowGap = 12.dp
    val chevron = 20.dp
    val answerBottom = 16.dp
    val answerActions = 14.dp
    val contactTop = 28.dp
    val start = 178.dp
    val startTile = 36.dp
    val startWait = 128.dp
    val team = 48.dp

    /** The shapes of a page that is not here yet. */
    val searchWait = 60.dp
    val smallWait = 12.dp
    val lineGapWait = 8.dp
    val labelEdgeWait = 4.dp
    val startLabelWait = 92.dp
    val questionWait = 112.dp
    val questionEndWait = 72.dp
    val topicWait = 64.dp
    val rowWait = 156.dp
    val rowLongWait = 196.dp
}
