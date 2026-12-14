package app.core.feature.support

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextDirection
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
import app.core.ui.components.AppTextField
import app.core.ui.components.EmptyState
import app.core.ui.components.PushedAppBar
import app.core.ui.components.SectionLabel
import app.core.ui.components.TextAction
import app.core.ui.components.skeleton
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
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
 * The questions under their topics, each opening to its answer; a search
 * field filters them on the phone (question and answer, in the page's
 * language); «جوابت رو پیدا نکردی؟» and the way to write to the team close the
 * page, also when there is nothing to show.
 */
@Composable
fun HelpScreen(state: HelpState, onBack: () -> Unit, onRetry: () -> Unit, onContact: () -> Unit) {
    val t = AppTheme.template
    var query by rememberSaveable { mutableStateOf("") }
    var open by rememberSaveable { mutableStateOf(emptyList<Int>()) }
    val document = state.document
    Box(Modifier.fillMaxSize().background(t.colors.bg)) {
        Column(Modifier.fillMaxSize()) {
            PushedAppBar(onBack = onBack, clear = true) { AppBarTitle(brandString(R.string.help_title)) }
            when {
                document == null && !state.failed -> SkeletonHelp()
                document == null -> Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
                    EmptyState(
                        title = brandString(if (state.offline) R.string.error_offline else R.string.support_load_failed),
                        action = brandString(R.string.action_try_again),
                        onAction = onRetry,
                    )
                }
                else -> {
                    val topics = remember(document, query) { document.matching(query) }
                    LazyColumn(
                        contentPadding = PaddingValues(start = Space.gutter, end = Space.gutter, top = HelpLayout.top, bottom = HelpLayout.bottom),
                        modifier = Modifier.fillMaxSize().navigationBarsPadding(),
                    ) {
                        if (document.topics.isNotEmpty()) {
                            item(key = "search") {
                                AppTextField(
                                    value = query,
                                    onValueChange = { query = it },
                                    placeholder = brandString(R.string.help_search),
                                    clearable = true,
                                    maxLength = SEARCH_MAX,
                                )
                            }
                        }
                        if (query.isNotBlank() && topics.isEmpty()) {
                            item(key = "none") {
                                Text(
                                    brandString(R.string.help_no_match, query.trim()),
                                    style = t.type.bodySm,
                                    color = t.colors.text2,
                                    modifier = Modifier.padding(top = HelpLayout.sectionTop),
                                )
                            }
                        }
                        // Topics this build does not know all read as Unknown: the position keeps their keys apart.
                        itemsIndexed(topics, key = { index, topic -> "${topic.topic.wire}:$index" }) { _, topic ->
                            Column {
                                SectionLabel(brandString(topicName(topic.topic)), Modifier.padding(top = HelpLayout.sectionTop, bottom = HelpLayout.labelBottom))
                                Column(Modifier.fillMaxWidth().templateCard(RoundedCornerShape(t.radii.card)).padding(horizontal = HelpLayout.cardPad)) {
                                    topic.articles.forEachIndexed { index, article ->
                                        if (index > 0) HorizontalDivider(thickness = 1.dp, color = t.colors.line)
                                        val expanded = article.id in open || query.isNotBlank() && topics.sumOf { it.articles.size } == 1
                                        ArticleRow(article, expanded) {
                                            open = if (article.id in open) open - article.id else open + article.id
                                        }
                                    }
                                }
                            }
                        }
                        item(key = "contact") {
                            Column(Modifier.fillMaxWidth().padding(top = HelpLayout.contactTop)) {
                                Text(brandString(R.string.help_not_found), style = t.type.bodyStrong, color = t.colors.text)
                                TextAction(brandString(R.string.help_contact), onContact)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ArticleRow(article: HelpArticle, expanded: Boolean, onToggle: () -> Unit) {
    val t = AppTheme.template
    val state = brandString(if (expanded) R.string.help_expanded else R.string.help_collapsed)
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = HelpLayout.row)
                .clickable(role = Role.Button, onClick = onToggle)
                .semantics { stateDescription = state }
                .padding(vertical = HelpLayout.rowPad),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(HelpLayout.rowGap),
        ) {
            Text(
                article.question,
                style = t.type.bodyStrong.copy(textDirection = TextDirection.Content),
                color = t.colors.text,
                modifier = Modifier.weight(1f),
            )
            Icon(
                if (expanded) AppIcons.ChevronUp else AppIcons.ChevronDown,
                contentDescription = null,
                tint = t.colors.text3,
                modifier = Modifier.size(HelpLayout.chevron),
            )
        }
        if (expanded) {
            val linkStyle = TextLinkStyles(SpanStyle(color = t.colors.primary, textDecoration = TextDecoration.Underline))
            Text(
                remember(article.answer, linkStyle) { linked(article.answer, linkStyle) },
                style = t.type.body.copy(textDirection = TextDirection.Content),
                color = t.colors.text2,
                modifier = Modifier.padding(bottom = HelpLayout.answerBottom),
            )
        }
    }
}

@Composable
private fun SkeletonHelp() {
    val t = AppTheme.template
    val loading = brandString(R.string.help_title)
    Column(
        Modifier
            .fillMaxSize()
            .padding(start = Space.gutter, end = Space.gutter, top = HelpLayout.top)
            .clearAndSetSemantics { contentDescription = loading },
    ) {
        Box(Modifier.fillMaxWidth().height(HelpLayout.row).skeleton(RoundedCornerShape(t.radii.field)))
        Box(Modifier.padding(top = HelpLayout.sectionTop).fillMaxWidth().height(HelpLayout.row * 3).skeleton(RoundedCornerShape(t.radii.card)))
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

/** The page on the design's phone (dp). */
internal object HelpLayout {
    val top = 8.dp
    val bottom = 24.dp
    val sectionTop = 22.dp
    val labelBottom = 10.dp
    val cardPad = 16.dp
    val row = 56.dp
    val rowPad = 12.dp
    val rowGap = 12.dp
    val chevron = 20.dp
    val answerBottom = 14.dp
    val contactTop = 28.dp
}
