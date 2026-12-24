package io.github.fenixuzb.kinowatch.tv.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fenixuzb.kinowatch.tv.data.DiscoverItem
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import io.github.fenixuzb.kinowatch.tv.data.Page
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.data.failureText
import io.github.fenixuzb.kinowatch.tv.ui.EDGE
import io.github.fenixuzb.kinowatch.tv.ui.GRID_GAP
import io.github.fenixuzb.kinowatch.tv.ui.GRID_POSTER
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** A list that loads its next page as the viewer gets near the end. */
@Stable
class Feed<T>(private val id: (T) -> String, private val load: suspend (Int) -> Page<T>) {
    var items by mutableStateOf<List<T>>(emptyList())
        private set
    var loading by mutableStateOf(true)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var hasMore by mutableStateOf(false)
        private set
    private var page = 0

    /** Reads the first page again. What is on screen stays, and the focus with it. */
    suspend fun refresh() {
        error = null
        loading = items.isEmpty()
        attempt { load(1) }
            .onSuccess {
                if (page <= 1) {
                    page = 1
                    items = it.items.distinctBy(id)
                    hasMore = it.hasMore
                } else {
                    items = (it.items + items).distinctBy(id)
                }
            }
            .onFailure { if (items.isEmpty()) error = failureText(it) }
        loading = false
    }

    /** False when the page did not come. */
    suspend fun more(): Boolean = attempt { load(page + 1) }
        .onSuccess {
            page++
            // Pages overlap when something was added at the top meanwhile.
            items = (items + it.items).distinctBy(id)
            hasMore = it.hasMore && it.items.isNotEmpty()
        }.isSuccess
}

/** [key] names the list, a new [refresh] asks for it again. */
@Composable
fun <T> rememberFeed(key: Any?, id: (T) -> String, refresh: Any? = null, load: suspend (Int) -> Page<T>): Feed<T> {
    val feed = remember(key) { Feed(id, load) }
    LaunchedEffect(feed, refresh) { feed.refresh() }
    return feed
}

@Composable
fun rememberItems(key: Any?, refresh: Any? = null, load: suspend (Int) -> Page<DiscoverItem>): Feed<DiscoverItem> =
    rememberFeed(key, { it.id }, refresh, load)

/** Loads on when the end of the grid comes near. */
@Composable
private fun LoadMore(feed: Feed<*>, state: LazyGridState) {
    LaunchedEffect(feed, state) {
        while (true) {
            snapshotFlow {
                val seen = state.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: -1
                feed.hasMore && seen >= state.layoutInfo.totalItemsCount - 12
            }.first { it }
            if (!feed.more()) delay(4000)
            // The grid has to measure the new items before it is asked again.
            repeat(2) { withFrameNanos { } }
        }
    }
}

/** A scrolling grid with the section's own controls on top, which stay while a list loads. */
@Composable
fun <T> FeedGrid(
    feed: Feed<T>,
    empty: String,
    minSize: Dp = GRID_POSTER,
    header: (@Composable () -> Unit)? = null,
    content: LazyGridScope.(List<T>) -> Unit,
) {
    val state = rememberLazyGridState()
    val scope = rememberCoroutineScope()
    LoadMore(feed, state)
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize),
        state = state,
        horizontalArrangement = Arrangement.spacedBy(GRID_GAP),
        verticalArrangement = Arrangement.spacedBy(20.dp),
        contentPadding = PaddingValues(start = EDGE, end = EDGE, top = 12.dp, bottom = 40.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        if (header != null) wide("header") { header() }
        when {
            feed.items.isNotEmpty() -> {
                content(feed.items)
                if (feed.hasMore) wide("more") { Spinner(60.dp) }
            }
            feed.loading -> wide("state") { Spinner(260.dp) }
            feed.error != null -> wide("state") {
                Column(
                    Modifier.fillMaxWidth().padding(vertical = 70.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Text(feed.error.orEmpty(), color = KwColors.Error, fontSize = 16.sp)
                    TvActionButton("Повторить", icon = Icons.Rounded.Refresh, primary = true, onClick = { scope.launch { feed.refresh() } })
                }
            }
            else -> wide("state") {
                Box(Modifier.fillMaxWidth().padding(vertical = 90.dp), contentAlignment = Alignment.Center) {
                    Text(empty, color = KwColors.TextMuted, fontSize = 16.sp)
                }
            }
        }
    }
}

/** The usual grid of titles; with [byDay] they are grouped by the day they were watched. */
@Composable
fun PosterGrid(
    feed: Feed<DiscoverItem>,
    api: KinoApi,
    empty: String,
    onOpen: (DiscoverItem) -> Unit,
    byDay: Boolean = false,
    header: (@Composable () -> Unit)? = null,
) {
    FeedGrid(feed, empty, header = header) { all ->
        fun posters(list: List<DiscoverItem>) = items(list, key = { it.id }) { item ->
            TvPosterCard(item = item, imgUrl = api.imgUrl(item.poster), onClick = { onOpen(item) })
        }
        if (!byDay) {
            posters(all)
        } else {
            daysOf(all).forEachIndexed { i, (day, list) ->
                if (day.isNotEmpty()) wide("day$i") {
                    Text(day, color = KwColors.TextSecondary, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                }
                posters(list)
            }
        }
    }
}

/** The history comes newest first, so a new day is simply a change of the date. */
internal fun daysOf(items: List<DiscoverItem>): List<Pair<String, List<DiscoverItem>>> {
    val format = SimpleDateFormat("d MMMM yyyy", Locale.forLanguageTag("ru"))
    val days = mutableListOf<Pair<String, MutableList<DiscoverItem>>>()
    for (item in items) {
        val day = if (item.watchedAt > 0) format.format(Date(item.watchedAt * 1000)) else ""
        if (days.lastOrNull()?.first != day) days += day to mutableListOf()
        days.last().second += item
    }
    return days
}

private fun LazyGridScope.wide(key: String, content: @Composable () -> Unit) =
    item(key = key, span = { GridItemSpan(maxLineSpan) }) { content() }

@Composable
private fun Spinner(height: Dp) {
    Box(Modifier.fillMaxWidth().height(height), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(color = KwColors.Accent)
    }
}
