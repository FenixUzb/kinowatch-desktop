package io.github.fenixuzb.kinowatch.tv.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import io.github.fenixuzb.kinowatch.tv.data.episodeToContinue
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import io.github.fenixuzb.kinowatch.tv.data.*
import io.github.fenixuzb.kinowatch.tv.KinoWatchTvApp
import kotlin.coroutines.cancellation.CancellationException
import io.github.fenixuzb.kinowatch.tv.ui.components.Ambient
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.components.TvPosterCard
import io.github.fenixuzb.kinowatch.tv.ui.components.lifted
import io.github.fenixuzb.kinowatch.tv.ui.components.spotlight
import io.github.fenixuzb.kinowatch.tv.ui.EDGE
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors

@Composable
fun DetailScreen(
    itemId: String,
    api: KinoApi,
    onBack: () -> Unit,
    onOpenItem: (DiscoverItem) -> Unit,
    onPlay: (detail: DiscoverDetail, season: Int, episode: Int) -> Unit,
    onPlayExternal: (title: String, poster: String, season: Int, episode: Int, stream: ExtraStream) -> Unit = { _, _, _, _, _ -> },
) {
    val scope = rememberCoroutineScope()
    var detail by remember(itemId) { mutableStateOf<DiscoverDetail?>(null) }
    var similar by remember(itemId) { mutableStateOf<List<DiscoverItem>>(emptyList()) }
    var series by remember(itemId) { mutableStateOf<List<DiscoverItem>>(emptyList()) }
    var loading by remember(itemId) { mutableStateOf(true) }
    var error by remember(itemId) { mutableStateOf<String?>(null) }
    var selectedSeason by remember(itemId) { mutableIntStateOf(1) }
    var inWatchlist by remember(itemId) { mutableStateOf(false) }
    var liked by remember(itemId) { mutableStateOf(false) }
    var bookmarkDialog by remember(itemId) { mutableStateOf(false) }
    var folders by remember(itemId) { mutableStateOf<List<DiscoverBookmark>>(emptyList()) }
    var memberIds by remember(itemId) { mutableStateOf<Set<String>>(emptySet()) }
    var statusToast by remember(itemId) { mutableStateOf<String?>(null) }
    var extraTarget by remember(itemId) { mutableStateOf<ExtraSourceTarget?>(null) }

    val watchFocus = remember { FocusRequester() }
    val list = remember(itemId) { LazyListState() }

    BackHandler {
        when {
            extraTarget != null -> extraTarget = null
            bookmarkDialog -> bookmarkDialog = false
            else -> onBack()
        }
    }

    LaunchedEffect(itemId) {
        loading = true
        error = null
        try {
            val dDef = async { api.discoverItem(itemId) }
            val sDef = async { attempt { api.discoverSimilar(itemId) }.getOrElse { emptyList() } }
            val bDef = async { attempt { api.itemBookmarks(itemId) }.getOrNull() }
            val d = dDef.await()
            detail = d
            inWatchlist = d.item.inWatchlist
            // Default to the season with the latest watched/in-progress episode, or first season
            val resumeSeason = d.seasons
                .flatMap { it.episodes }
                .lastOrNull { it.watchedTime > 0 || it.watched }
                ?.season ?: d.seasons.firstOrNull()?.number ?: 1
            selectedSeason = resumeSeason
            similar = sDef.await()
            bDef.await()?.let { (f, m) ->
                folders = f
                memberIds = m
            }
        } catch (c: CancellationException) {
            throw c
        } catch (t: Throwable) {
            error = t.message ?: "Ошибка загрузки карточки"
        } finally {
            loading = false
        }
    }

    // On its own: the outside databases may take a while, the card must not wait.
    LaunchedEffect(itemId) {
        attempt { api.discoverSeries(itemId) }.onSuccess { series = it }
    }

    // Back from the player: the marks and the episode to continue have moved.
    val watchEpoch by KinoWatchTvApp.instance.watchEpoch.collectAsState()
    LaunchedEffect(watchEpoch) {
        if (detail != null) attempt { api.discoverItem(itemId) }.onSuccess { detail = it }
        if (series.isNotEmpty()) attempt { api.discoverSeries(itemId) }.onSuccess { if (it.isNotEmpty()) series = it }
    }

    LaunchedEffect(detail?.item?.id) {
        detail?.item?.let { Ambient.show(api.imgUrl(it.widePoster.ifBlank { it.poster })) }
        if (detail != null) {
            runCatching { watchFocus.requestFocus() }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(KwColors.Bg),
    ) {
        val d = detail
        if (d != null) {
            TitleBackdrop(api.imgUrl(d.item.widePoster.ifBlank { d.item.poster }), list)
        }

        if (loading && d == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = KwColors.Accent)
            }
        } else if (error != null && d == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(error!!, color = KwColors.Error, fontSize = 16.sp)
                    Spacer(Modifier.height(16.dp))
                    TvActionButton(text = "Назад", icon = Icons.AutoMirrored.Rounded.ArrowBack, primary = true, onClick = onBack)
                }
            }
        } else if (d != null) {
            // Pick smart resume episode for serials
            val allEps = remember(d) { d.seasons.flatMap { it.episodes } }
            val nextEp = remember(allEps) { episodeToContinue(allEps) }
            val watchLabel = when {
                nextEp != null && nextEp.watchedTime > 10 ->
                    "Продолжить S${nextEp.season}E${nextEp.episode}"
                nextEp != null ->
                    "Смотреть S${nextEp.season}E${nextEp.episode}"
                else -> "Смотреть"
            }

            // The remote scrolls by whole sections here; the rows inside keep the TV's way.
            val inRows = LocalBringIntoViewSpec.current
            val row: @Composable (@Composable () -> Unit) -> Unit = { content ->
                CompositionLocalProvider(LocalBringIntoViewSpec provides inRows, content)
            }
            CompositionLocalProvider(LocalBringIntoViewSpec provides if (PHONE) inRows else JustEnough) {
            LazyColumn(
                state = list,
                modifier = Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.spacedBy(26.dp),
            ) {
                // Header + Hero Card
                item(key = "detail_hero") {
                    if (PHONE) PhonePicture(api.imgUrl(d.item.widePoster.ifBlank { d.item.poster }), onBack)
                    Row(
                        modifier = Modifier
                            .then(if (PHONE) Modifier else Modifier.fillParentMaxHeight())
                            .fillMaxWidth()
                            .padding(horizontal = DETAIL_EDGE)
                            .padding(top = 14.dp, bottom = if (PHONE) 0.dp else 22.dp)
                            // Back to the buttons means back to the whole picture.
                            .onFocusChanged { if (it.hasFocus && !PHONE) scope.launch { list.animateScrollToItem(0) } },
                        horizontalArrangement = Arrangement.spacedBy(48.dp),
                        verticalAlignment = Alignment.Bottom,
                    ) {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            if (PHONE) {
                                TitleFacts(d)
                                TitleName(d, 24.sp)
                                TitleRatings(d)
                            } else {
                                TitleName(d, 38.sp)
                                FactLine(d)
                                Spacer(Modifier.height(6.dp))
                            }

                            // Action Row (Watch gets initial D-Pad focus!)
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                                itemVerticalAlignment = Alignment.CenterVertically,
                            ) {
                                TvActionButton(
                                    text = watchLabel,
                                    icon = Icons.Rounded.PlayArrow,
                                    primary = true,
                                    modifier = Modifier.focusRequester(watchFocus),
                                    onClick = {
                                        onPlay(d, nextEp?.season ?: 0, nextEp?.episode ?: 0)
                                    },
                                )
                                TvActionButton(
                                    text = if (memberIds.isNotEmpty()) "В закладках (${memberIds.size})" else "Закладки",
                                    icon = if (memberIds.isNotEmpty()) Icons.Rounded.BookmarkAdded else Icons.Rounded.BookmarkBorder,
                                    active = memberIds.isNotEmpty(),
                                    quiet = !PHONE,
                                    onClick = { bookmarkDialog = true },
                                )
                                if (d.seasons.isNotEmpty()) {
                                    TvActionButton(
                                        text = if (inWatchlist) "Я смотрю ✓" else "Я смотрю",
                                        icon = if (inWatchlist) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
                                        active = inWatchlist,
                                        quiet = !PHONE,
                                        onClick = {
                                            scope.launch {
                                                runCatching { api.toggleWatchlist(d.item.id) }
                                                    .onSuccess {
                                                        inWatchlist = it
                                                        statusToast = if (it) "Добавлено в «Я смотрю»" else "Убрано из «Я смотрю»"
                                                    }
                                            }
                                        },
                                    )
                                }
                                TvActionButton(
                                    text = if (liked) "Нравится ✓" else "Оценить",
                                    icon = Icons.Rounded.ThumbUp,
                                    active = liked,
                                    quiet = !PHONE,
                                    onClick = {
                                        scope.launch {
                                            runCatching { api.voteItem(d.item.id, 1) }
                                                .onSuccess {
                                                    liked = true
                                                    statusToast = "Оценка отправлена"
                                                }
                                        }
                                    },
                                )
                                TvActionButton(
                                    text = "Доп. серверы",
                                    icon = Icons.Rounded.Dns,
                                    quiet = !PHONE,
                                    onClick = {
                                        extraTarget = ExtraSourceTarget(
                                            title = d.item.title,
                                            originalTitle = d.item.originalTitle,
                                            year = d.item.year,
                                            imdbId = d.item.imdbId,
                                            kinopoiskId = d.item.kinopoiskId,
                                            poster = d.item.poster,
                                            isSerial = d.seasons.isNotEmpty() || d.item.isSerial,
                                            season = nextEp?.season ?: d.seasons.firstOrNull()?.number ?: 0,
                                            episode = nextEp?.episode ?: d.seasons.firstOrNull()?.episodes?.firstOrNull()?.episode ?: 0,
                                        )
                                    },
                                )
                            }
                            if (!PHONE) {
                                Spacer(Modifier.height(4.dp))
                                TitleRatings(d)
                            }
                            // On a phone the buttons come first, under the thumb.
                            About(d)
                        }
                        if (!PHONE) TitlePoster(d, api.imgUrl(d.item.poster), hasMore = d.seasons.isNotEmpty() || series.isNotEmpty() || similar.isNotEmpty())
                    }
                }

                // Seasons & Episodes Shelf (for Serials / Anime / Docuserials)
                if (d.seasons.isNotEmpty()) {
                    item(key = "seasons_tabs") {
                        WholeSection(14.dp) {
                            row { LazyRow(
                                contentPadding = PaddingValues(horizontal = DETAIL_EDGE),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                items(d.seasons, key = { it.number }) { s ->
                                    TvActionButton(
                                        text = "Сезон ${s.number} (${s.episodes.size})",
                                        active = selectedSeason == s.number,
                                        onClick = { selectedSeason = s.number },
                                    )
                                }
                            } }

                            val curSeason = d.seasons.find { it.number == selectedSeason } ?: d.seasons.first()
                            row { LazyRow(
                                contentPadding = PaddingValues(horizontal = DETAIL_EDGE, vertical = 10.dp),
                                horizontalArrangement = Arrangement.spacedBy(16.dp),
                            ) {
                                items(curSeason.episodes, key = { "${it.season}_${it.episode}" }) { ep ->
                                    EpisodeCard(
                                        ep = ep,
                                        thumbUrl = api.imgUrl(ep.thumbnail.ifBlank { d.item.widePoster.ifBlank { d.item.poster } }),
                                        onClick = { onPlay(d, ep.season, ep.episode) },
                                    )
                                }
                            } }
                        }
                    }
                }

                if (series.size > 1) {
                    item(key = "series_shelf") {
                        WholeSection(12.dp) {
                            Text(
                                text = "Из этой серии, по годам",
                                color = KwColors.TextPrimary,
                                fontSize = 19.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = DETAIL_EDGE),
                            )
                            val next = series.nextPart()
                            val row = remember(itemId) {
                                // Starts with the part before this one in sight.
                                LazyListState((series.indexOfFirst { it.current } - 1).coerceAtLeast(0))
                            }
                            row { LazyRow(
                                state = row,
                                contentPadding = PaddingValues(horizontal = DETAIL_EDGE, vertical = 10.dp),
                                horizontalArrangement = Arrangement.spacedBy(16.dp),
                            ) {
                                itemsIndexed(series, key = { i, it -> it.id.ifEmpty { "missing$i" } }) { _, part ->
                                    TvPosterCard(
                                        item = part.copy(
                                            subtitle = when {
                                                part.current -> "Вы здесь"
                                                part === next -> "Следующая"
                                                else -> ""
                                            },
                                        ),
                                        imgUrl = if (part.missing) "" else api.imgUrl(part.poster),
                                        onClick = {
                                            if (part.missing) {
                                                extraTarget = ExtraSourceTarget(
                                                    title = part.title,
                                                    originalTitle = part.originalTitle,
                                                    year = part.year,
                                                    imdbId = part.imdbId,
                                                    kinopoiskId = part.kinopoiskId,
                                                    isSerial = part.isSerial,
                                                    season = if (part.isSerial) 1 else 0,
                                                    episode = if (part.isSerial) 1 else 0,
                                                    missing = true,
                                                )
                                            } else if (!part.current) {
                                                onOpenItem(part)
                                            }
                                        },
                                    )
                                }
                            } }
                        }
                    }
                }

                if (!PHONE && (d.director.isNotBlank() || d.cast.isNotBlank())) item(key = "people") { People(d) }

                // Similar Titles Shelf
                if (similar.isNotEmpty()) {
                    item(key = "similar_shelf") {
                        WholeSection(12.dp) {
                            Text(
                                text = "Похожие фильмы и сериалы",
                                color = KwColors.TextPrimary,
                                fontSize = 19.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = DETAIL_EDGE),
                            )
                            row { LazyRow(
                                contentPadding = PaddingValues(horizontal = DETAIL_EDGE, vertical = 10.dp),
                                horizontalArrangement = Arrangement.spacedBy(16.dp),
                            ) {
                                items(similar, key = { it.id }) { sim ->
                                    TvPosterCard(
                                        item = sim,
                                        imgUrl = api.imgUrl(sim.poster),
                                        onClick = { onOpenItem(sim) },
                                    )
                                }
                            } }
                        }
                    }
                }
                item(key = "end") { Spacer(Modifier.height(14.dp)) }
            }
            }

            // Bookmark folder picker
            if (bookmarkDialog) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(Color(0xB8000000))
                        // A touch beside the list must not reach the card below.
                        .pointerInput(Unit) { detectTapGestures { bookmarkDialog = false } }
                        .padding(16.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        modifier = Modifier
                            .width(440.dp)
                            .pointerInput(Unit) { detectTapGestures { } }
                            .clip(RoundedCornerShape(24.dp))
                            .background(KwColors.PanelDeep)
                            .border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(24.dp))
                            .verticalScroll(rememberScrollState())
                            .padding(24.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text("Закладки", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        if (folders.isEmpty()) {
                            Text("Папки закладок не найдены", color = KwColors.TextSecondary, fontSize = 14.sp)
                        } else {
                            folders.forEach { folder ->
                                val inFolder = folder.id in memberIds
                                TvActionButton(
                                    text = "${folder.title} (${folder.count})${if (inFolder) "  ✓" else ""}",
                                    active = inFolder,
                                    modifier = Modifier.fillMaxWidth(),
                                    onClick = {
                                        scope.launch {
                                            runCatching { api.toggleBookmark(d.item.id, folder.id) }
                                                .onSuccess { exists ->
                                                    memberIds = if (exists) memberIds + folder.id else memberIds - folder.id
                                                }
                                        }
                                    },
                                )
                            }
                        }
                        Spacer(Modifier.height(6.dp))
                        TvActionButton(
                            text = "Готово",
                            primary = true,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = { bookmarkDialog = false },
                        )
                    }
                }
            }

            extraTarget?.let { target ->
                ExtraSourcesDialog(
                    target = target,
                    api = api,
                    onDismiss = { extraTarget = null },
                    onPlayStream = onPlayExternal,
                )
            }

            // Transient toast banner
            if (!statusToast.isNullOrBlank()) {
                LaunchedEffect(statusToast) {
                    kotlinx.coroutines.delay(2200)
                    statusToast = null
                }
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 28.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(KwColors.PanelDeep)
                        .border(1.dp, KwColors.Accent.copy(alpha = 0.6f), RoundedCornerShape(999.dp))
                        .padding(horizontal = 22.dp, vertical = 10.dp),
                ) {
                    Text(statusToast!!, color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

private val DETAIL_EDGE = if (PHONE) EDGE else 56.dp

/** The phone's card starts with a wide picture and the way back over it. */
@Composable
private fun PhonePicture(url: String, onBack: () -> Unit) {
    Box(Modifier.fillMaxWidth().height(220.dp)) {
        AsyncImage(url, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.5f to Color.Transparent, 1f to KwColors.Bg)))
        Icon(
            Icons.AutoMirrored.Rounded.ArrowBack,
            contentDescription = "Назад",
            tint = Color.White,
            modifier = Modifier
                .padding(12.dp)
                .size(44.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(Color(0x99000000))
                .clickable(onClick = onBack)
                .padding(10.dp),
        )
    }
}

@Composable
private fun About(d: DiscoverDetail) {
    if (d.item.plot.isNotBlank()) {
        Text(
            text = d.item.plot,
            color = Color(0xFFD9DCE2),
            fontSize = 14.5.sp,
            lineHeight = 21.sp,
            maxLines = if (PHONE) Int.MAX_VALUE else 3,
            overflow = TextOverflow.Ellipsis,
        )
    }

    if (PHONE && (d.director.isNotBlank() || d.cast.isNotBlank())) {
        val credits = buildString {
            if (d.director.isNotBlank()) append("Режиссёр: ${d.director}")
            if (d.director.isNotBlank() && d.cast.isNotBlank()) append("   ·   ")
            if (d.cast.isNotBlank()) append("В ролях: ${d.cast}")
        }
        Text(
            text = credits,
            color = KwColors.TextMuted,
            fontSize = 12.5.sp,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun EpisodeCard(
    ep: DiscoverEpisode,
    thumbUrl: String,
    onClick: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(18.dp)
    Column(
        modifier = Modifier
            .width(if (PHONE) 220.dp else 248.dp)
            .lifted(focused, 1.05f)
            .spotlight(focused, shape)
            .clip(shape)
            .background(if (focused) KwColors.CardHover else Color(0xD917191D))
            .onFocusChanged { focused = it.isFocused }
            .clickable(onClick = onClick),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
                .background(KwColors.BgRaised),
        ) {
            AsyncImage(
                model = thumbUrl,
                contentDescription = ep.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
            Box(
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(8.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(Color(0xCC06080C))
                    .padding(horizontal = 8.dp, vertical = 3.dp),
            ) {
                Text("Серия ${ep.episode}", color = Color.White, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
            }
            if (ep.watched) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(8.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(Color(0xCC113820))
                        .padding(horizontal = 7.dp, vertical = 3.dp),
                ) {
                    Text("✓", color = KwColors.Success, fontSize = 12.sp, fontWeight = FontWeight.ExtraBold)
                }
            }
            if (ep.duration > 0 && ep.watchedTime > 0 && !ep.watched) {
                val pct = (ep.watchedTime.toFloat() / ep.duration.toFloat()).coerceIn(0f, 1f)
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(4.dp)
                        .align(Alignment.BottomCenter)
                        .background(Color(0x55FFFFFF)),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .fillMaxWidth(pct)
                            .background(KwColors.Accent),
                    )
                }
            }
        }
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
            val cleanTitle = ep.title.trim().takeIf {
                it.isNotEmpty() && !it.equals("Серия ${ep.episode}", ignoreCase = true)
            } ?: "Серия ${ep.episode}"
            Text(
                text = cleanTitle,
                color = Color.White,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (ep.duration > 0) {
                val mins = ep.duration / 60
                Text(
                    text = if (ep.watchedTime > 10 && !ep.watched) {
                        "Остановлено на ${ep.watchedTime / 60} мин · $mins мин"
                    } else "$mins мин",
                    color = KwColors.TextMuted,
                    fontSize = 11.5.sp,
                )
            }
        }
    }
}
