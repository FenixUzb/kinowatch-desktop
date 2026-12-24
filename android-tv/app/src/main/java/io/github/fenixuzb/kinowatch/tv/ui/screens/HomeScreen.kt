package io.github.fenixuzb.kinowatch.tv.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import io.github.fenixuzb.kinowatch.tv.data.DiscoverItem
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import io.github.fenixuzb.kinowatch.tv.data.Page
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.data.failureText
import io.github.fenixuzb.kinowatch.tv.KinoWatchTvApp
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.components.TvPosterCard
import io.github.fenixuzb.kinowatch.tv.ui.components.TvRatingRow
import io.github.fenixuzb.kinowatch.tv.ui.EDGE
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors

data class ShelfData(
    val key: String,
    val title: String,
    val items: List<DiscoverItem>,
    val isContinue: Boolean = false,
)

enum class HomeCategory(val label: String) {
    MOVIES("Фильмы"),
    SERIALS("Сериалы"),
    UHD_4K("4K"),
    CARTOONS("Мультфильмы"),
    ANIME("Аниме"),
    DOCS("Документальные"),
    SHOWS("ТВ шоу"),
    CONCERTS("Концерты"),
}

@Composable
fun HomeScreen(
    api: KinoApi,
    category: HomeCategory,
    cache: MutableMap<HomeCategory, List<ShelfData>>,
    onOpenDetail: (DiscoverItem) -> Unit,
    onQuickPlay: (DiscoverItem) -> Unit,
) {
    var shelves by remember(category) { mutableStateOf(cache[category] ?: emptyList()) }
    var loading by remember(category) { mutableStateOf(shelves.isEmpty()) }
    var error by remember(category) { mutableStateOf<String?>(null) }
    var reloadNonce by remember { mutableIntStateOf(0) }
    val watchEpoch by KinoWatchTvApp.instance.watchEpoch.collectAsState()
    var focusedHero by remember(category) {
        mutableStateOf(shelves.firstOrNull()?.items?.firstOrNull())
    }

    LaunchedEffect(category, reloadNonce, watchEpoch) {
        val cached = if (reloadNonce == 0) cache[category] else null
        if (cached != null && cached.isNotEmpty()) {
            shelves = cached
            if (focusedHero == null) focusedHero = cached.first().items.firstOrNull()
            loading = false
            // Something was watched since: refresh in place, keep what is shown.
            if (shelfEpochs[category] == watchEpoch) return@LaunchedEffect
        } else {
            loading = true
            error = null
        }
        attempt { loadCategoryShelves(api, category) }
            .onSuccess { (loaded, complete) ->
                if (complete || shelves.isEmpty()) {
                    shelves = loaded
                    if (focusedHero == null) focusedHero = loaded.firstOrNull()?.items?.firstOrNull()
                }
                // A partial result is shown but fetched again next time.
                if (complete) {
                    cache[category] = loaded
                    shelfEpochs[category] = watchEpoch
                }
            }
            .onFailure { if (shelves.isEmpty()) error = failureText(it) }
        loading = false
    }

    if (loading && shelves.isEmpty()) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                CircularProgressIndicator(color = KwColors.Accent)
                Spacer(Modifier.height(14.dp))
                Text("Загрузка витрины ${category.label}…", color = KwColors.TextSecondary, fontSize = 15.sp)
            }
        }
        return
    }

    if (error != null && shelves.isEmpty()) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(error!!, color = KwColors.Error, fontSize = 16.sp)
                Spacer(Modifier.height(16.dp))
                TvActionButton(
                    text = "Повторить",
                    icon = Icons.Rounded.Refresh,
                    primary = true,
                    onClick = { reloadNonce++ },
                )
            }
        }
        return
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(bottom = 44.dp),
        verticalArrangement = Arrangement.spacedBy(24.dp),
    ) {
        // 4K Hero Stage (kino.home.HeroRail + Backdrop)
        item(key = "hero_${category.name}") {
            val hero = focusedHero ?: shelves.firstOrNull()?.items?.firstOrNull()
            if (hero != null) {
                HeroBanner(
                    item = hero,
                    api = api,
                    badgeTitle = category.label.uppercase(),
                    onWatch = { onQuickPlay(hero) },
                    onDetails = { onOpenDetail(hero) },
                )
            }
        }

        // Horizontal Poster Shelves (100% D-Pad focusable)
        items(shelves, key = { it.key }) { shelf ->
            if (shelf.items.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(
                        text = shelf.title,
                        color = KwColors.TextPrimary,
                        fontSize = 19.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = EDGE),
                    )
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = EDGE, vertical = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        items(shelf.items, key = { "${shelf.key}_${it.id}" }) { item ->
                            TvPosterCard(
                                item = item,
                                imgUrl = api.imgUrl(item.poster),
                                onFocused = { focusedHero = item },
                                onClick = {
                                    if (shelf.isContinue) onQuickPlay(item) else onOpenDetail(item)
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HeroBanner(
    item: DiscoverItem,
    api: KinoApi,
    badgeTitle: String,
    onWatch: () -> Unit,
    onDetails: () -> Unit,
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = EDGE)
            .height(if (PHONE) 250.dp else 295.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(KwColors.BgRaised)
            .border(1.dp, KwColors.Hairline, RoundedCornerShape(24.dp)),
    ) {
        val backdrop = item.widePoster.ifBlank { item.poster }
        AsyncImage(
            model = api.imgUrl(backdrop),
            contentDescription = item.title,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )

        // Cinema vignettes (left + bottom)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.horizontalGradient(
                        0.0f to Color(0xF506080C),
                        0.52f to Color(0xCC06080C),
                        1.0f to Color(0x2806080C),
                    ),
                ),
        )
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        0.0f to Color(0x2506080C),
                        0.68f to Color.Transparent,
                        1.0f to Color(0xEE06080C),
                    ),
                ),
        )

        Row(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = if (PHONE) 16.dp else 32.dp, vertical = if (PHONE) 16.dp else 24.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(
                modifier = Modifier.weight(1f).padding(end = if (PHONE) 0.dp else 28.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(Color(0x22FFFFFF))
                            .border(1.dp, KwColors.Hairline, RoundedCornerShape(999.dp))
                            .padding(horizontal = 10.dp, vertical = 3.dp),
                    ) {
                        Text(badgeTitle, color = Color.White, fontSize = 10.5.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.sp)
                    }
                    if (item.year > 0) {
                        Text(item.year.toString(), color = KwColors.TextSecondary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                    if (item.quality >= 2160) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(KwColors.AccentSurface)
                                .border(1.dp, KwColors.Accent.copy(alpha = 0.6f), RoundedCornerShape(6.dp))
                                .padding(horizontal = 7.dp, vertical = 2.dp),
                        ) {
                            Text("4K UHD", color = KwColors.AccentBright, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    }
                    if (item.genres.isNotEmpty()) {
                        Text(
                            text = item.genres.take(3).joinToString(" · "),
                            color = KwColors.TextSecondary,
                            fontSize = 12.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                Text(
                    text = item.title,
                    color = Color.White,
                    fontSize = if (PHONE) 22.sp else 31.sp,
                    fontWeight = FontWeight.ExtraBold,
                    maxLines = if (PHONE) 2 else 1,
                    overflow = TextOverflow.Ellipsis,
                )

                TvRatingRow(item = item)

                if (item.plot.isNotBlank() && !PHONE) {
                    Text(
                        text = item.plot,
                        color = Color(0xFFD0DAE8),
                        fontSize = 13.5.sp,
                        lineHeight = 19.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Spacer(Modifier.height(4.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    TvActionButton(
                        text = "Смотреть",
                        icon = Icons.Rounded.PlayArrow,
                        primary = true,
                        onClick = onWatch,
                    )
                    TvActionButton(
                        text = "Подробнее",
                        icon = Icons.Rounded.Info,
                        onClick = onDetails,
                    )
                }
            }

            // Crisp right-side poster thumbnail on 4K TV
            if (!PHONE) AsyncImage(
                model = api.imgUrl(item.poster),
                contentDescription = item.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .width(152.dp)
                    .height(226.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(16.dp)),
            )
        }
    }
}

private val shelfEpochs = mutableMapOf<HomeCategory, Int>()

/** The shelves, and whether every one of them loaded. */
private suspend fun loadCategoryShelves(api: KinoApi, cat: HomeCategory): Pair<List<ShelfData>, Boolean> = coroutineScope {
    var failure: Throwable? = null
    suspend fun safe(block: suspend () -> Page<DiscoverItem>): List<DiscoverItem> =
        attempt { block().items }.getOrElse {
            failure = it
            emptyList()
        }

    suspend fun continueWatching(): List<DiscoverItem> {
        val hist = safe { api.discoverHistory(1) }
        val watch = safe { api.discoverWatching(true, "serials", 1) }
        val seen = HashSet<String>()
        return buildList {
            for (it in hist + watch) {
                if (seen.add(it.id)) add(it)
                if (size >= 14) break
            }
        }
    }

    suspend fun charts(type: String, name: String): List<ShelfData> {
        val hot = async { safe { api.discoverTop("hot", type) } }
        val fresh = async { safe { api.discoverTop("fresh", type) } }
        val popular = async { safe { api.discoverTop("popular", type) } }
        val best = async { safe { api.discoverItems(type = type, sort = "rating-") } }
        return listOf(
            ShelfData("hot_$type", "Сейчас в тренде", hot.await()),
            ShelfData("fresh_$type", "Новые $name", fresh.await()),
            ShelfData("popular_$type", "Популярные $name", popular.await()),
            ShelfData("best_$type", "Лучшие $name", best.await()),
        )
    }

    val shelves = when (cat) {
        HomeCategory.MOVIES -> {
            val hot = async { safe { api.discoverTop("hot", "movie", 1) } }
            val fresh = async { safe { api.discoverTop("fresh", "movie", 1) } }
            val popular = async { safe { api.discoverTop("popular", "movie", 1) } }
            val uhd = async { safe { api.discoverItems(type = "4k", sort = "updated-") } }
            val kp = async { safe { api.discoverItems(type = "movie", kpFrom = 7.5, sort = "rating-") } }
            val imdb = async { safe { api.discoverItems(type = "movie", imdbFrom = 7.5, sort = "rating-") } }
            val seen = async { continueWatching() }
            listOf(
                ShelfData("hot_movies", "Сейчас в тренде", hot.await()),
                ShelfData("continue_movies", "Продолжить просмотр", seen.await(), isContinue = true),
                ShelfData("fresh_movies", "Новые фильмы", fresh.await()),
                ShelfData("popular_movies", "Популярные фильмы", popular.await()),
                ShelfData("4k_movies", "Фильмы 4K UHD", uhd.await()),
                ShelfData("kp_movies", "Лучшие по КиноПоиску", kp.await()),
                ShelfData("imdb_movies", "Лучшие по IMDb", imdb.await()),
            )
        }

        HomeCategory.SERIALS -> {
            val hot = async { safe { api.discoverTop("hot", "serial", 1) } }
            val fresh = async { safe { api.discoverTop("fresh", "serial", 1) } }
            val popular = async { safe { api.discoverTop("popular", "serial", 1) } }
            val kp = async { safe { api.discoverItems(type = "serial", kpFrom = 7.5, sort = "rating-") } }
            val imdb = async { safe { api.discoverItems(type = "serial", imdbFrom = 7.5, sort = "rating-") } }
            val seen = async { continueWatching() }
            listOf(
                ShelfData("hot_serials", "Сериалы в тренде", hot.await()),
                ShelfData("continue_serials", "Продолжить просмотр", seen.await(), isContinue = true),
                ShelfData("fresh_serials", "Новые сериалы", fresh.await()),
                ShelfData("popular_serials", "Популярные сериалы", popular.await()),
                ShelfData("kp_serials", "Лучшие по КиноПоиску", kp.await()),
                ShelfData("imdb_serials", "Лучшие по IMDb", imdb.await()),
            )
        }

        HomeCategory.UHD_4K -> {
            val hot = async { safe { api.discoverTop("hot", "4k", 1) } }
            val fresh = async { safe { api.discoverItems(type = "4k", sort = "created-") } }
            val pop = async { safe { api.discoverItems(type = "4k", sort = "views-") } }
            val best = async { safe { api.discoverItems(type = "4k", sort = "rating-") } }
            listOf(
                ShelfData("hot_4k", "4K UHD в тренде", hot.await()),
                ShelfData("fresh_4k", "Новинки в 4K", fresh.await()),
                ShelfData("pop_4k", "Популярное в 4K", pop.await()),
                ShelfData("best_4k", "Лучшее в 4K", best.await()),
            )
        }

        HomeCategory.CARTOONS -> {
            val hot = async { safe { api.discoverItems(type = "movie", genre = "23", sort = "views-") } }
            val fresh = async { safe { api.discoverItems(type = "movie", genre = "23", sort = "created-") } }
            val serials = async { safe { api.discoverItems(type = "serial", genre = "23", sort = "views-") } }
            val best = async { safe { api.discoverItems(type = "movie", genre = "23", sort = "rating-") } }
            listOf(
                ShelfData("hot_cartoons", "Популярные мультфильмы", hot.await()),
                ShelfData("fresh_cartoons", "Новые мультфильмы", fresh.await()),
                ShelfData("serial_cartoons", "Мультсериалы", serials.await()),
                ShelfData("best_cartoons", "Лучшие мультфильмы", best.await()),
            )
        }

        HomeCategory.ANIME -> {
            val hotS = async { safe { api.discoverItems(type = "serial", genre = "25", sort = "views-") } }
            val freshS = async { safe { api.discoverItems(type = "serial", genre = "25", sort = "created-") } }
            val movies = async { safe { api.discoverItems(type = "movie", genre = "25", sort = "views-") } }
            val best = async { safe { api.discoverItems(type = "serial", genre = "25", sort = "rating-") } }
            listOf(
                ShelfData("hot_anime", "Популярное аниме", hotS.await()),
                ShelfData("fresh_anime", "Новые серии аниме", freshS.await()),
                ShelfData("movies_anime", "Аниме-фильмы", movies.await()),
                ShelfData("best_anime", "Лучшее аниме", best.await()),
            )
        }

        HomeCategory.DOCS -> {
            val hot = async { safe { api.discoverTop("hot", "documovie", 1) } }
            val serials = async { safe { api.discoverTop("hot", "docuserial", 1) } }
            val best = async { safe { api.discoverItems(type = "documovie", sort = "rating-") } }
            listOf(
                ShelfData("hot_docs", "Документальные фильмы", hot.await()),
                ShelfData("serial_docs", "Документальные сериалы", serials.await()),
                ShelfData("best_docs", "Лучшие документальные", best.await()),
            )
        }

        HomeCategory.SHOWS -> charts("tvshow", "ТВ шоу")
        HomeCategory.CONCERTS -> charts("concert", "концерты")
    }.filter { it.items.isNotEmpty() }
    failure?.let { if (shelves.isEmpty()) throw it }
    shelves to (failure == null)
}
