package io.github.fenixuzb.kinowatch.tv.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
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
import androidx.compose.ui.draw.scale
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
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.components.TvPosterCard
import io.github.fenixuzb.kinowatch.tv.ui.components.TvRatingRow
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
) {
    val scope = rememberCoroutineScope()
    var detail by remember(itemId) { mutableStateOf<DiscoverDetail?>(null) }
    var similar by remember(itemId) { mutableStateOf<List<DiscoverItem>>(emptyList()) }
    var loading by remember(itemId) { mutableStateOf(true) }
    var error by remember(itemId) { mutableStateOf<String?>(null) }
    var selectedSeason by remember(itemId) { mutableIntStateOf(1) }
    var inWatchlist by remember(itemId) { mutableStateOf(false) }
    var liked by remember(itemId) { mutableStateOf(false) }
    var bookmarkDialog by remember(itemId) { mutableStateOf(false) }
    var folders by remember(itemId) { mutableStateOf<List<DiscoverBookmark>>(emptyList()) }
    var memberIds by remember(itemId) { mutableStateOf<Set<String>>(emptySet()) }
    var statusToast by remember(itemId) { mutableStateOf<String?>(null) }

    val watchFocus = remember { FocusRequester() }

    BackHandler {
        if (bookmarkDialog) bookmarkDialog = false else onBack()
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

    // Back from the player: the marks and the episode to continue have moved.
    val watchEpoch by KinoWatchTvApp.instance.watchEpoch.collectAsState()
    LaunchedEffect(watchEpoch) {
        if (detail != null) attempt { api.discoverItem(itemId) }.onSuccess { detail = it }
    }

    LaunchedEffect(detail?.item?.id) {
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
            // Full-bleed darkened cinema backdrop
            val bgImg = d.item.widePoster.ifBlank { d.item.poster }
            AsyncImage(
                model = api.imgUrl(bgImg),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                alpha = 0.28f,
                modifier = Modifier.fillMaxSize(),
            )
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            0.0f to Color(0xAA06080C),
                            0.55f to Color(0xE806080C),
                            1.0f to KwColors.Bg,
                        ),
                    ),
            )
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

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(top = if (PHONE) 0.dp else 28.dp, bottom = 52.dp),
                verticalArrangement = Arrangement.spacedBy(26.dp),
            ) {
                // Header + Hero Card
                item(key = "detail_hero") {
                    if (PHONE) PhonePicture(api.imgUrl(d.item.widePoster.ifBlank { d.item.poster }), onBack)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = DETAIL_EDGE)
                            .padding(top = if (PHONE) 14.dp else 0.dp),
                        horizontalArrangement = Arrangement.spacedBy(32.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        // Crisp 2:3 poster
                        if (!PHONE) AsyncImage(
                            model = api.imgUrl(d.item.poster),
                            contentDescription = d.item.title,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier
                                .width(196.dp)
                                .height(294.dp)
                                .clip(RoundedCornerShape(18.dp))
                                .border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(18.dp)),
                        )

                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            // Top meta line
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                                itemVerticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (d.item.year > 0) {
                                    MetaPill(d.item.year.toString())
                                }
                                if (d.durationMin > 0) {
                                    MetaPill("${d.durationMin} мин")
                                }
                                if (d.qualities.any { it.contains("2160") || it.contains("4K", true) } || d.item.quality >= 2160) {
                                    MetaPill("4K HDR", accent = true)
                                } else if (d.qualities.isNotEmpty()) {
                                    MetaPill(d.qualities.first())
                                }
                                if (d.countries.isNotEmpty()) {
                                    Text(d.countries.take(2).joinToString(", "), color = KwColors.TextSecondary, fontSize = 13.sp)
                                }
                            }

                            Text(
                                text = d.item.title,
                                color = Color.White,
                                fontSize = if (PHONE) 24.sp else 34.sp,
                                fontWeight = FontWeight.ExtraBold,
                                maxLines = if (PHONE) 3 else 2,
                                overflow = TextOverflow.Ellipsis,
                            )

                            if (d.item.originalTitle.isNotBlank()) {
                                Text(
                                    text = d.item.originalTitle,
                                    color = KwColors.TextSecondary,
                                    fontSize = 15.sp,
                                )
                            }

                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                                itemVerticalAlignment = Alignment.CenterVertically,
                            ) {
                                TvRatingRow(item = d.item)
                                if (d.item.genres.isNotEmpty()) {
                                    Text(
                                        text = d.item.genres.take(4).joinToString(" · "),
                                        color = KwColors.TextSecondary,
                                        fontSize = 13.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }

                            if (!PHONE) About(d)

                            Spacer(Modifier.height(6.dp))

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
                                    onClick = { bookmarkDialog = true },
                                )
                                if (d.seasons.isNotEmpty()) {
                                    TvActionButton(
                                        text = if (inWatchlist) "Я смотрю ✓" else "Я смотрю",
                                        icon = if (inWatchlist) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
                                        active = inWatchlist,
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
                                if (!PHONE) TvActionButton(
                                    text = "Назад",
                                    icon = Icons.AutoMirrored.Rounded.ArrowBack,
                                    onClick = onBack,
                                )
                            }
                            // On a phone the buttons come first, under the thumb.
                            if (PHONE) About(d)
                        }
                    }
                }

                // Seasons & Episodes Shelf (for Serials / Anime / Docuserials)
                if (d.seasons.isNotEmpty()) {
                    item(key = "seasons_tabs") {
                        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                            LazyRow(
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
                            }

                            val curSeason = d.seasons.find { it.number == selectedSeason } ?: d.seasons.first()
                            LazyRow(
                                contentPadding = PaddingValues(horizontal = DETAIL_EDGE, vertical = 6.dp),
                                horizontalArrangement = Arrangement.spacedBy(16.dp),
                            ) {
                                items(curSeason.episodes, key = { "${it.season}_${it.episode}" }) { ep ->
                                    EpisodeCard(
                                        ep = ep,
                                        thumbUrl = api.imgUrl(ep.thumbnail.ifBlank { d.item.widePoster.ifBlank { d.item.poster } }),
                                        onClick = { onPlay(d, ep.season, ep.episode) },
                                    )
                                }
                            }
                        }
                    }
                }

                // Similar Titles Shelf
                if (similar.isNotEmpty()) {
                    item(key = "similar_shelf") {
                        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            Text(
                                text = "Похожие фильмы и сериалы",
                                color = KwColors.TextPrimary,
                                fontSize = 19.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = DETAIL_EDGE),
                            )
                            LazyRow(
                                contentPadding = PaddingValues(horizontal = DETAIL_EDGE, vertical = 6.dp),
                                horizontalArrangement = Arrangement.spacedBy(16.dp),
                            ) {
                                items(similar, key = { it.id }) { sim ->
                                    TvPosterCard(
                                        item = sim,
                                        imgUrl = api.imgUrl(sim.poster),
                                        onClick = { onOpenItem(sim) },
                                    )
                                }
                            }
                        }
                    }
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

private val DETAIL_EDGE = if (PHONE) EDGE else 48.dp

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
            color = Color(0xFFD5DFED),
            fontSize = 14.5.sp,
            lineHeight = 21.sp,
            maxLines = if (PHONE) Int.MAX_VALUE else 4,
            overflow = TextOverflow.Ellipsis,
        )
    }

    if (d.director.isNotBlank() || d.cast.isNotBlank()) {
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
    val scale by animateFloatAsState(
        targetValue = if (focused) 1.06f else 1f,
        animationSpec = tween(140),
        label = "epScale",
    )

    Column(
        modifier = Modifier
            .width(if (PHONE) 220.dp else 248.dp)
            .scale(scale)
            .clip(RoundedCornerShape(16.dp))
            .background(if (focused) KwColors.CardHover else KwColors.Card)
            .border(
                width = if (focused) 2.5.dp else 1.dp,
                color = if (focused) KwColors.Accent else KwColors.Hairline,
                shape = RoundedCornerShape(16.dp),
            )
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

@Composable
private fun MetaPill(text: String, accent: Boolean = false) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(if (accent) KwColors.AccentSurface else Color(0x1EFFFFFF))
            .border(
                1.dp,
                if (accent) KwColors.Accent.copy(alpha = 0.7f) else KwColors.Hairline,
                RoundedCornerShape(8.dp),
            )
            .padding(horizontal = 9.dp, vertical = 3.dp),
    ) {
        Text(
            text = text,
            color = if (accent) KwColors.AccentBright else Color.White,
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold,
        )
    }
}
