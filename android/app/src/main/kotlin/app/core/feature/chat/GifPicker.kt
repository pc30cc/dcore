@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package app.core.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.staggeredgrid.LazyVerticalStaggeredGrid
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridCells
import androidx.compose.foundation.lazy.staggeredgrid.items
import androidx.compose.foundation.lazy.staggeredgrid.rememberLazyStaggeredGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.i18n.brandString
import app.core.media.ImageLoading
import app.core.media.LocalRemoteImages
import app.core.model.GifItem
import app.core.model.GifLimits
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.SoftSearch
import app.core.ui.components.TextAction
import app.core.ui.components.skeleton
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Space
import coil3.compose.AsyncImage
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the picker shows: trending without a query, the results of [query] once typing pauses. */
data class GifSearchState(
    val query: String = "",
    val items: List<GifItem> = emptyList(),
    val nextCursor: String? = null,
    val status: Status = Status.Loading,
    val loadingMore: Boolean = false,
    /** Moves at each refusal by the plan (`chat_media_not_allowed`): an open picker closes and says so. */
    val refusals: Int = 0,
) {
    /** [NotInPlan]: the plan does not give GIFs. */
    enum class Status { Loading, Ready, Failed, Unavailable, NotInPlan }
}

/** The GIF picker's search: one request at a time, the newest query wins, more on scroll. */
class GifSearch(private val api: ServerApi) : ViewModel() {
    private val _state = MutableStateFlow(GifSearchState())
    val state: StateFlow<GifSearchState> = _state.asStateFlow()
    private var job: Job? = null

    init {
        load("", settle = false)
    }

    fun query(text: String) {
        val query = text.take(GifLimits.QUERY_MAX)
        if (query == _state.value.query) return
        _state.update { it.copy(query = query) }
        load(query, settle = true)
    }

    fun retry() = load(_state.value.query, settle = false)

    /** The picker opens again: a search the plan refused before is asked again (the plan may give GIFs now). */
    fun reopened() {
        if (_state.value.status == GifSearchState.Status.NotInPlan) retry()
    }

    fun more() {
        val now = _state.value
        val cursor = now.nextCursor ?: return
        if (now.loadingMore || now.status != GifSearchState.Status.Ready) return
        _state.update { it.copy(loadingMore = true) }
        job = viewModelScope.launch {
            runCatchingUnlessCancelled { api.gifs(now.query.trim().ifEmpty { null }, cursor) }
                .onSuccess { page ->
                    _state.update { state ->
                        val seen = state.items.mapTo(HashSet()) { it.id }
                        state.copy(items = state.items + page.items.filter { it.usable() && seen.add(it.id) }, nextCursor = page.nextCursor, loadingMore = false)
                    }
                }
                .onFailure { failure ->
                    _state.update { if (failure.notInPlan()) it.refused() else it.copy(loadingMore = false) }
                }
        }
    }

    private fun load(query: String, settle: Boolean) {
        job?.cancel()
        job = viewModelScope.launch {
            if (settle) delay(SETTLE_MS)
            _state.update { it.copy(status = GifSearchState.Status.Loading, items = emptyList(), nextCursor = null, loadingMore = false) }
            runCatchingUnlessCancelled { api.gifs(query.trim().ifEmpty { null }, null) }
                .onSuccess { page ->
                    _state.update { it.copy(items = page.items.filter { item -> item.usable() }.distinctBy { item -> item.id }, nextCursor = page.nextCursor, status = GifSearchState.Status.Ready) }
                }
                .onFailure { failure ->
                    val code = (failure as? ApiError.Http)?.problem?.code
                    _state.update {
                        when {
                            failure.notInPlan() -> it.refused()
                            code == GIF_UNAVAILABLE -> it.copy(status = GifSearchState.Status.Unavailable)
                            else -> it.copy(status = GifSearchState.Status.Failed)
                        }
                    }
                }
        }
    }

    private fun Throwable.notInPlan(): Boolean = (this as? ApiError.Http)?.problem?.code == NOT_IN_PLAN

    private fun GifSearchState.refused() =
        copy(status = GifSearchState.Status.NotInPlan, items = emptyList(), nextCursor = null, loadingMore = false, refusals = refusals + 1)

    private fun GifItem.usable(): Boolean = GifLimits.ID.matches(id) && still.startsWith("https://") && anim.startsWith("https://")

    companion object {
        const val SETTLE_MS = 400L
        const val GIF_UNAVAILABLE = ProblemCodes.GIF_UNAVAILABLE
        const val NOT_IN_PLAN = ProblemCodes.CHAT_MEDIA_NOT_ALLOWED
    }
}

/**
 * The picker: a search field over a two-column grid; a tap sends that GIF
 * ([onPick]) at once, and the sheet slides off it. A search the plan refuses
 * closes it ([onNotInPlan]).
 */
@Composable
internal fun GifSheet(attribution: String?, onPick: (GifItem) -> Unit, onDismiss: () -> Unit, onNotInPlan: () -> Unit = {}) {
    val graph = LocalAppGraph.current
    val search: GifSearch = viewModel(key = "gif-search") { GifSearch(graph.api) }
    val state by search.state.collectAsStateWithLifecycle()
    val t = AppTheme.template
    // Only a refusal of this opening closes it; one from an earlier opening is asked again.
    val refusedBefore = remember(search) { search.state.value.refusals }
    LaunchedEffect(search) { search.reopened() }
    LaunchedEffect(state.refusals) { if (state.refusals != refusedBefore) onNotInPlan() }
    AppBottomSheet(onDismissRequest = onDismiss) {
        val leave = LocalSheetClose.current
        var picked by remember { mutableStateOf(false) }
        val pick = { item: GifItem ->
            if (!picked) {
                picked = true
                onPick(item)
                leave { }
            }
        }
        Column(Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, bottom = Space.md), verticalArrangement = Arrangement.spacedBy(GifLayout.gap)) {
            SoftSearch(state.query, search::query, brandString(R.string.chat_gif_search), Modifier.fillMaxWidth().testTag(GIF_SEARCH_TAG), clearable = true)
            Box(Modifier.fillMaxWidth().height(GifLayout.grid)) {
                when {
                    state.status == GifSearchState.Status.Loading -> GifGridSkeleton()
                    state.status == GifSearchState.Status.Unavailable ->
                        GifMessage(brandString(R.string.chat_gif_unavailable), Modifier.align(Alignment.Center))
                    state.status == GifSearchState.Status.NotInPlan ->
                        GifMessage(brandString(R.string.chat_gif_not_in_plan), Modifier.align(Alignment.Center))
                    state.status == GifSearchState.Status.Failed ->
                        Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                            GifMessage(brandString(R.string.chat_gif_failed))
                            TextAction(brandString(R.string.action_try_again), onClick = search::retry)
                        }
                    state.items.isEmpty() -> GifMessage(brandString(R.string.chat_gif_empty), Modifier.align(Alignment.Center))
                    else -> GifGrid(state, onMore = search::more, onPick = pick)
                }
            }
            attribution?.takeIf { it.isNotBlank() }?.let {
                Text(it, style = t.type.caption, color = t.colors.text3, modifier = Modifier.align(Alignment.CenterHorizontally))
            }
        }
    }
}

/** The grid before it is read: tiles of its own kind, the last ones cut by its edge as they will be. */
@Composable
private fun GifGridSkeleton() {
    val t = AppTheme.template
    val loading = brandString(R.string.ui_loading)
    Row(
        Modifier.fillMaxSize().clipToBounds().clearAndSetSemantics { contentDescription = loading },
        horizontalArrangement = Arrangement.spacedBy(GifLayout.tileGap),
    ) {
        for (tiles in GifLayout.waiting) {
            Column(Modifier.weight(1f).wrapContentHeight(Alignment.Top, unbounded = true), verticalArrangement = Arrangement.spacedBy(GifLayout.tileGap)) {
                for (tall in tiles) Box(Modifier.fillMaxWidth().height(tall).skeleton(RoundedCornerShape(t.radii.md)))
            }
        }
    }
}

@Composable
private fun GifMessage(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Text(text, style = t.type.body, color = t.colors.text2, textAlign = TextAlign.Center, modifier = modifier.padding(Space.gutter))
}

@Composable
private fun GifGrid(state: GifSearchState, onMore: () -> Unit, onPick: (GifItem) -> Unit) {
    val grid = rememberLazyStaggeredGridState()
    LaunchedEffect(grid, state.nextCursor) {
        snapshotFlow {
            // Before its first layout the grid shows nothing: that is not the end of the page.
            val info = grid.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: return@snapshotFlow false
            last >= info.totalItemsCount - MORE_AHEAD
        }.distinctUntilChanged().collect { near -> if (near) onMore() }
    }
    LazyVerticalStaggeredGrid(
        columns = StaggeredGridCells.Fixed(2),
        state = grid,
        horizontalArrangement = Arrangement.spacedBy(GifLayout.tileGap),
        verticalItemSpacing = GifLayout.tileGap,
        modifier = Modifier.fillMaxSize(),
    ) {
        items(state.items, key = { it.id }) { item -> GifTile(item, onPick) }
    }
}

@Composable
private fun GifTile(item: GifItem, onPick: (GifItem) -> Unit) {
    val t = AppTheme.template
    val context = LocalContext.current
    val remote = LocalRemoteImages.current
    val reduced = LocalReducedMotion.current
    val label = brandString(R.string.chat_gif)
    val ratio = if (item.w > 0 && item.h > 0) (item.w.toFloat() / item.h).coerceIn(0.5f, 2f) else 1f
    Box(
        Modifier
            .fillMaxWidth()
            .aspectRatio(ratio)
            .clip(RoundedCornerShape(t.radii.md))
            .background(t.colors.surface2)
            .clickable(role = Role.Button) { onPick(item) }
            .semantics { contentDescription = label }
            .testTag(GIF_TILE_PREFIX + item.id),
    ) {
        if (remote) {
            val url = if (reduced) item.still else item.anim
            val request = remember(url) { ImageLoading.request(context, url) }
            AsyncImage(
                model = request,
                contentDescription = null,
                imageLoader = ImageLoading.loader(context),
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
}

/** The still of a GIF message's animated file (`/gif/<id>/anim` → `/gif/<id>/still`), for reduced motion. */
internal fun gifStill(url: String): String = if (url.endsWith("/anim")) url.removeSuffix("anim") + "still" else url

private object GifLayout {
    val gap = 12.dp
    val grid = 380.dp
    val tileGap = 6.dp

    /** The heights of the tiles that wait, by column. */
    val waiting = listOf(listOf(132.dp, 176.dp, 120.dp), listOf(184.dp, 116.dp, 150.dp))
}

/** Ask for the next page when this close to the end. */
private const val MORE_AHEAD = 6

internal const val GIF_TAG = "chat.gif"
internal const val GIF_SEARCH_TAG = "chat.gif.search"
internal const val GIF_TILE_PREFIX = "chat.gif.item."
