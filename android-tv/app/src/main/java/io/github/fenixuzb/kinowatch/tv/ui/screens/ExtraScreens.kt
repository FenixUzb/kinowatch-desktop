package io.github.fenixuzb.kinowatch.tv.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import io.github.fenixuzb.kinowatch.tv.ui.components.rememberedFocus
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import io.github.fenixuzb.kinowatch.tv.core.TvPrefs
import io.github.fenixuzb.kinowatch.tv.data.*
import io.github.fenixuzb.kinowatch.tv.KinoWatchTvApp
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.components.TvPosterCard
import io.github.fenixuzb.kinowatch.tv.ui.EDGE
import io.github.fenixuzb.kinowatch.tv.ui.GRID_GAP
import io.github.fenixuzb.kinowatch.tv.ui.GRID_POSTER
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import java.util.Locale

@Composable
fun SearchScreen(
    api: KinoApi,
    onOpenDetail: (DiscoverItem) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    val keyboard = LocalSoftwareKeyboardController.current
    var results by remember { mutableStateOf<List<DiscoverItem>>(emptyList()) }
    var searching by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(query) {
        val q = query.trim()
        if (q.length < 2) {
            results = emptyList()
            error = null
            return@LaunchedEffect
        }
        delay(380)
        searching = true
        error = null
        attempt { api.discoverSearch(q, 1) }
            .onSuccess { results = it }
            .onFailure { error = failureText(it) }
        searching = false
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = EDGE, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            singleLine = true,
            placeholder = { Text(if (PHONE) "Фильм, сериал или актёр" else "Введите название фильма, сериала или актёра…", color = KwColors.TextMuted) },
            leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = KwColors.Accent) },
            trailingIcon = {
                if (query.isNotEmpty()) {
                    IconButton(onClick = { query = "" }) {
                        Icon(Icons.Rounded.Close, contentDescription = "Очистить", tint = KwColors.TextSecondary)
                    }
                }
            },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { if (PHONE) keyboard?.hide() }),
            shape = RoundedCornerShape(16.dp),
            colors = OutlinedTextFieldDefaults.colors(
                focusedTextColor = Color.White,
                unfocusedTextColor = Color.White,
                focusedContainerColor = KwColors.Card,
                unfocusedContainerColor = KwColors.BgRaised,
                focusedBorderColor = KwColors.Accent,
                unfocusedBorderColor = KwColors.HairlineStrong,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        when {
            searching -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = KwColors.Accent)
            }
            error != null -> Text(error!!, color = KwColors.Error, fontSize = 15.sp)
            query.trim().length < 2 -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(if (PHONE) "Введите хотя бы две буквы" else "Нажмите OK на строке поиска или используйте голосовой ввод пульта", color = KwColors.TextMuted, fontSize = 16.sp)
            }
            results.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("Ничего не найдено по запросу «$query»", color = KwColors.TextSecondary, fontSize = 16.sp)
            }
            else -> LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = GRID_POSTER),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
                contentPadding = PaddingValues(bottom = 40.dp, top = 4.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                items(results, key = { it.id }) { item ->
                    TvPosterCard(
                        item = item,
                        imgUrl = api.imgUrl(item.poster),
                        onClick = { onOpenDetail(item) },
                    )
                }
            }
        }
    }
}

@Composable
fun WatchingScreen(
    api: KinoApi,
    onOpenDetail: (DiscoverItem) -> Unit,
    onQuickPlay: (DiscoverItem) -> Unit,
) {
    var mode by remember { mutableStateOf("serials") } // "serials" | "history"
    var items by remember { mutableStateOf<List<DiscoverItem>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var shown by remember { mutableStateOf("") }
    var retry by remember { mutableIntStateOf(0) }
    val watchEpoch by KinoWatchTvApp.instance.watchEpoch.collectAsState()

    LaunchedEffect(mode, watchEpoch, retry) {
        // Refreshing the same list keeps it, and the focus, on screen.
        if (shown != mode) {
            items = emptyList()
            loading = true
        }
        error = null
        attempt {
            if (mode == "serials") api.discoverWatching(true, "serials", 1)
            else api.discoverHistory(1)
        }.onSuccess {
            items = it
            shown = mode
        }.onFailure { if (items.isEmpty()) error = failureText(it) }
        loading = false
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = EDGE),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            TvActionButton(if (PHONE) "Сериалы" else "Я смотрю (Сериалы)", active = mode == "serials", onClick = { mode = "serials" })
            TvActionButton(if (PHONE) "История" else "История просмотров", active = mode == "history", onClick = { mode = "history" })
        }

        if (loading) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = KwColors.Accent)
            }
        } else if (error != null) {
            ListError(error!!) { retry++ }
        } else if (items.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("Список пока пуст", color = KwColors.TextMuted, fontSize = 16.sp)
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = GRID_POSTER),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
                contentPadding = PaddingValues(bottom = 40.dp, top = 4.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                items(items, key = { "${mode}_${it.id}" }) { item ->
                    TvPosterCard(
                        item = item,
                        imgUrl = api.imgUrl(item.poster),
                        onClick = { if (mode == "history") onQuickPlay(item) else onOpenDetail(item) },
                    )
                }
            }
        }
    }
}

@Composable
fun CollectionsScreen(
    api: KinoApi,
    onOpenDetail: (DiscoverItem) -> Unit,
) {
    var collections by remember { mutableStateOf<List<DiscoverCollection>>(emptyList()) }
    var selected by remember { mutableStateOf<DiscoverCollection?>(null) }
    BackHandler(enabled = selected != null) { selected = null }
    var items by remember { mutableStateOf<List<DiscoverItem>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }

    var error by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }

    LaunchedEffect(retry) {
        loading = true
        error = null
        attempt { api.discoverCollections(1) }
            .onSuccess { collections = it }
            .onFailure { error = failureText(it) }
        loading = false
    }

    LaunchedEffect(selected?.id, retry) {
        val sel = selected ?: return@LaunchedEffect
        loading = true
        error = null
        items = emptyList()
        attempt { api.discoverCollectionItems(sel.id, 1) }
            .onSuccess { items = it }
            .onFailure { error = failureText(it) }
        loading = false
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = EDGE),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        if (selected != null) {
            FlowRow(
                itemVerticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                TvActionButton("Все подборки", icon = Icons.AutoMirrored.Rounded.ArrowBack, onClick = { selected = null })
                Text(selected!!.title, color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            }
            if (loading) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = KwColors.Accent) }
            } else if (error != null) {
                ListError(error!!) { retry++ }
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(minSize = GRID_POSTER),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                    verticalArrangement = Arrangement.spacedBy(20.dp),
                    contentPadding = PaddingValues(bottom = 40.dp, top = 4.dp),
                ) {
                    items(items, key = { it.id }) { it ->
                        TvPosterCard(item = it, imgUrl = api.imgUrl(it.poster), onClick = { onOpenDetail(it) })
                    }
                }
            }
        } else {
            if (loading) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = KwColors.Accent) }
            } else if (error != null) {
                ListError(error!!) { retry++ }
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(minSize = 260.dp),
                    horizontalArrangement = Arrangement.spacedBy(18.dp),
                    verticalArrangement = Arrangement.spacedBy(18.dp),
                    contentPadding = PaddingValues(bottom = 40.dp, top = 4.dp),
                ) {
                    items(collections, key = { it.id }) { col ->
                        var focused by remember { mutableStateOf(false) }
                        Box(
                            modifier = Modifier
                                .height(150.dp)
                                .clip(RoundedCornerShape(16.dp))
                                .background(KwColors.Card)
                                .border(if (focused) 2.5.dp else 1.dp, if (focused) KwColors.Accent else KwColors.Hairline, RoundedCornerShape(16.dp))
                                .onFocusChanged { focused = it.isFocused }
                                .rememberedFocus()
                                .clickable { selected = col },
                        ) {
                            AsyncImage(
                                model = api.imgUrl(col.poster),
                                contentDescription = col.title,
                                contentScale = ContentScale.Crop,
                                alpha = 0.65f,
                                modifier = Modifier.fillMaxSize(),
                            )
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .background(Color(0x6606080C))
                                    .padding(16.dp),
                                contentAlignment = Alignment.BottomStart,
                            ) {
                                Text(col.title, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold, maxLines = 2)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun BookmarksScreen(
    api: KinoApi,
    onOpenDetail: (DiscoverItem) -> Unit,
) {
    var folders by remember { mutableStateOf<List<DiscoverBookmark>>(emptyList()) }
    var selectedId by remember { mutableStateOf("") }
    var items by remember { mutableStateOf<List<DiscoverItem>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }

    var error by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }

    LaunchedEffect(retry) {
        loading = true
        error = null
        attempt { api.discoverBookmarks() }
            .onSuccess {
                folders = it
                if (selectedId.isBlank()) selectedId = it.firstOrNull()?.id.orEmpty()
            }
            .onFailure { error = failureText(it) }
        loading = false
    }

    LaunchedEffect(selectedId, retry) {
        if (selectedId.isBlank()) return@LaunchedEffect
        loading = true
        error = null
        items = emptyList()
        attempt { api.discoverBookmarkItems(selectedId, 1) }
            .onSuccess { items = it }
            .onFailure { error = failureText(it) }
        loading = false
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = EDGE),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            items(folders, key = { it.id }) { f ->
                TvActionButton(
                    text = "${f.title} (${f.count})",
                    active = selectedId == f.id,
                    onClick = { selectedId = f.id },
                )
            }
        }

        if (loading) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = KwColors.Accent) }
        } else if (error != null) {
            ListError(error!!) { retry++ }
        } else if (items.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("В этой папке пока пусто", color = KwColors.TextMuted, fontSize = 16.sp)
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = GRID_POSTER),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
                contentPadding = PaddingValues(bottom = 40.dp, top = 4.dp),
            ) {
                items(items, key = { it.id }) { it ->
                    TvPosterCard(item = it, imgUrl = api.imgUrl(it.poster), onClick = { onOpenDetail(it) })
                }
            }
        }
    }
}

@Composable
fun TvChannelsScreen(
    api: KinoApi,
    onPlayChannel: (TvChannel) -> Unit,
) {
    var channels by remember { mutableStateOf<List<TvChannel>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }

    var error by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }

    LaunchedEffect(retry) {
        loading = true
        error = null
        attempt { api.discoverTV() }
            .onSuccess { channels = it }
            .onFailure { error = failureText(it) }
        loading = false
    }

    if (loading) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = KwColors.Accent) }
        return
    }

    error?.let {
        ListError(it) { retry++ }
        return
    }

    if (channels.isEmpty()) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text("ТВ-каналы сейчас недоступны", color = KwColors.TextMuted, fontSize = 16.sp)
        }
        return
    }

    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = 250.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
        contentPadding = PaddingValues(horizontal = EDGE, vertical = 12.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        items(channels, key = { it.id }) { ch ->
            var focused by remember { mutableStateOf(false) }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                modifier = Modifier
                    .clip(RoundedCornerShape(16.dp))
                    .background(if (focused) KwColors.CardHover else KwColors.Card)
                    .border(if (focused) 2.5.dp else 1.dp, if (focused) KwColors.Accent else KwColors.Hairline, RoundedCornerShape(16.dp))
                    .onFocusChanged { focused = it.isFocused }
                    .rememberedFocus()
                    .clickable { if (ch.playUrl.isNotBlank()) onPlayChannel(ch) }
                    .padding(14.dp),
            ) {
                AsyncImage(
                    model = api.imgUrl(ch.logo),
                    contentDescription = ch.name,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .size(56.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(Color(0x22FFFFFF))
                        .padding(6.dp),
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(ch.name, color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (ch.current.isNotBlank()) {
                        Text(ch.current, color = KwColors.TextSecondary, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

@Composable
fun SettingsScreen(
    api: KinoApi,
    prefs: TvPrefs,
    onLoggedOut: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val settings by prefs.settings.collectAsState()
    var user by remember { mutableStateOf<KpUser?>(null) }
    var device by remember { mutableStateOf<DeviceInfo?>(null) }
    var ram by remember { mutableStateOf<RamStats?>(null) }
    var probes by remember { mutableStateOf<Map<String, SpeedtestProbe>>(emptyMap()) }
    var probing by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        user = runCatching { api.kpUser() }.getOrNull()
        device = runCatching { api.deviceInfo() }.getOrNull()
        ram = runCatching { api.ramStats() }.getOrNull()
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = EDGE, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        if (!PHONE) item {
            Text("Настройки", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold)
        }

        // Account Card
        item {
            SettingsCard(
                title = "Аккаунт kino.watch",
                subtitle = user?.let {
                    if (it.subscriptionActive) "${it.username} · Подписка активна (осталось ${it.subscriptionDays} дн.)"
                    else "${it.username} · Подписка не активна"
                } ?: "Подключён к локальному Go-ядру",
                action = {
                    TvActionButton(
                        text = "Выйти",
                        icon = Icons.Rounded.Logout,
                        onClick = {
                            scope.launch {
                                runCatching { api.kpLogout() }
                                KinoWatchTvApp.instance.watchNext.clear()
                                onLoggedOut()
                            }
                        },
                    )
                },
            )
        }

        // What only a TV has: the phone as its remote and the launcher's row
        if (!PHONE) item { RemoteCard(api, prefs) }
        if (!PHONE) item {
            SettingsCard(
                title = "«Продолжить просмотр» на главном экране ТВ",
                subtitle = "Начатый фильм или следующая серия в ряду лаунчера: запускается одним нажатием",
                action = {
                    TvActionButton(
                        text = if (settings.launcherRow) "Включено" else "Выключено",
                        active = settings.launcherRow,
                        onClick = {
                            prefs.update { it.copy(launcherRow = !it.launcherRow) }
                            if (settings.launcherRow) KinoWatchTvApp.instance.run { appScope.launch { watchNext.clear() } }
                        },
                    )
                },
            )
        }

        // Pictures over the seek bar
        item {
            SettingsCard(
                title = "Кадры при перемотке",
                subtitle = "Показывает, куда вы перематываете. Выключите, если устройство старое и видео дёргается",
                action = {
                    TvActionButton(
                        text = if (settings.seekPreview) "Включено" else "Выключено",
                        active = settings.seekPreview,
                        onClick = { prefs.update { it.copy(seekPreview = !it.seekPreview) } },
                    )
                },
            )
        }

        // AFR (Auto Frame Rate)
        if (!PHONE) item {
            SettingsCard(
                title = "Частота экрана под видео",
                subtitle = "Автоматически подстраивает частоту ТВ (23.976 / 24 / 25 / 50 / 60 Гц) под видео",
                action = {
                    TvActionButton(
                        text = if (settings.afrEnabled) "Включено" else "Выключено",
                        active = settings.afrEnabled,
                        onClick = { prefs.update { it.copy(afrEnabled = !it.afrEnabled) } },
                    )
                },
            )
        }

        // Audio Night Mode DSP
        item {
            val lbl = when (settings.audioLeveler) {
                "light" -> "Слабая (+4 дБ)"
                "strong" -> "Сильная (+8 дБ)"
                else -> "Выключена"
            }
            SettingsCard(
                title = "Ночной режим: ровная громкость",
                subtitle = "Выравнивает тихие диалоги и громкие взрывы для просмотра вечером",
                action = {
                    TvActionButton(
                        text = lbl,
                        active = settings.audioLeveler != "off",
                        onClick = {
                            val next = when (settings.audioLeveler) {
                                "off" -> "light"
                                "light" -> "strong"
                                else -> "off"
                            }
                            prefs.update { it.copy(audioLeveler = next) }
                        },
                    )
                },
            )
        }

        // Read-ahead on storage
        item {
            SettingsCard(
                title = "Догрузка серии на накопитель",
                subtitle = "Качает серию наперёд, чтобы досмотреть без интернета. Просмотренное сразу удаляется, после выхода из плеера ничего не остаётся" +
                    if (PHONE) ". В мобильной сети расходует трафик" else "",
                action = {
                    TvActionButton(
                        text = if (settings.prefetchGb > 0) "До ${settings.prefetchGb} ГБ" else "Выключено",
                        active = settings.prefetchGb > 0,
                        onClick = {
                            val next = when (settings.prefetchGb) {
                                0 -> 2
                                2 -> 4
                                4 -> 8
                                else -> 0
                            }
                            prefs.update { it.copy(prefetchGb = next) }
                        },
                    )
                },
            )
        }

        // 4-DB Skip Intro Auto
        item {
            SettingsCard(
                title = "Автопропуск заставок",
                subtitle = "Автоматически перематывать интро сериалов вместо показа кнопки «Пропустить»",
                action = {
                    TvActionButton(
                        text = if (settings.skipIntroAuto) "Автопропуск" else "Кнопка на экране",
                        active = settings.skipIntroAuto,
                        onClick = { prefs.update { it.copy(skipIntroAuto = !it.skipIntroAuto) } },
                    )
                },
            )
        }

        // Stats OSD Mode
        item {
            val lbl = when (settings.statsMode) {
                "always" -> "Всегда"
                "off" -> "Выкл"
                else -> "С панелью"
            }
            SettingsCard(
                title = "Статистика на экране",
                subtitle = "Разрешение, кодек и скорость в правом верхнем углу плеера",
                action = {
                    TvActionButton(
                        text = lbl,
                        active = settings.statsMode != "off",
                        onClick = {
                            val next = when (settings.statsMode) {
                                "bar" -> "always"
                                "always" -> "off"
                                else -> "bar"
                            }
                            prefs.update { it.copy(statsMode = next) }
                        },
                    )
                },
            )
        }

        // Incognito Mode
        item {
            SettingsCard(
                title = "Режим инкогнито",
                subtitle = "Не сохранять таймкоды и историю просмотров на аккаунте kino.watch",
                action = {
                    TvActionButton(
                        text = if (settings.incognito) "Включён" else "Выключен",
                        active = settings.incognito,
                        onClick = { prefs.update { it.copy(incognito = !it.incognito) } },
                    )
                },
            )
        }

        // Subtitle Size
        item {
            val lbl = when (settings.subSize) {
                "sm" -> "Маленький"
                "lg" -> "Крупный"
                else -> "Средний"
            }
            SettingsCard(
                title = "Размер субтитров в плеере",
                subtitle = "Масштаб шрифта субтитров",
                action = {
                    TvActionButton(
                        text = lbl,
                        active = true,
                        onClick = {
                            val next = when (settings.subSize) {
                                "sm" -> "md"
                                "md" -> "lg"
                                else -> "sm"
                            }
                            prefs.update { it.copy(subSize = next) }
                        },
                    )
                },
            )
        }

        // CDN Server Selection + Live Speedtest
        val dev = device
        if (dev != null && dev.locations.isNotEmpty()) {
            item {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(18.dp))
                        .background(KwColors.Card)
                        .border(1.dp, KwColors.Hairline, RoundedCornerShape(18.dp))
                        .padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        itemVerticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column {
                            Text("Сервер видео (4K: ${if (dev.support4k) "ВКЛ" else "ВЫКЛ"} · HDR: ${if (dev.supportHdr) "ВКЛ" else "ВЫКЛ"})", color = Color.White, fontSize = 15.5.sp, fontWeight = FontWeight.Bold)
                            Text("Выберите ближайший сервер для стабильного 4K-потока без буферизации", color = KwColors.TextSecondary, fontSize = 12.5.sp)
                        }
                        TvActionButton(
                            text = if (probing) "Замер…" else "Тест скорости",
                            icon = Icons.Rounded.Speed,
                            onClick = {
                                if (!probing) {
                                    scope.launch {
                                        probing = true
                                        val map = mutableMapOf<String, SpeedtestProbe>()
                                        for (loc in dev.locations) {
                                            runCatching { api.speedtestProbe(loc.location) }
                                                .onSuccess {
                                                    map[loc.location] = it
                                                    probes = map.toMap()
                                                }
                                        }
                                        probing = false
                                    }
                                }
                            },
                        )
                    }
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        items(dev.locations, key = { it.id }) { loc ->
                            val probe = probes[loc.location]
                            val speedSuffix = when {
                                probe == null -> ""
                                probe.ok -> String.format(Locale.US, " · %.0f Мбит/с (%d мс)", probe.mbps, probe.ttfbMs)
                                else -> " · недоступен"
                            }
                            TvActionButton(
                                text = "${loc.label}$speedSuffix${if (loc.selected) " ✓" else ""}",
                                active = loc.selected,
                                onClick = {
                                    scope.launch {
                                        if (runCatching { api.setDeviceServer(loc.id) }.getOrDefault(false)) {
                                            device = runCatching { api.deviceInfo() }.getOrNull()
                                        }
                                    }
                                },
                            )
                        }
                    }
                }
            }
        }

        // RAM Cache Telemetry
        item {
            val usedMb = ram?.let { (it.imgUsedBytes + it.apiUsedBytes) / (1024.0 * 1024.0) } ?: 0.0
            val maxMb = ram?.let { (it.imgMaxBytes + it.apiMaxBytes) / (1024.0 * 1024.0) } ?: 60.0
            SettingsCard(
                title = "Кэш в памяти",
                subtitle = String.format(
                    Locale.US,
                    "Занято %.1f / %.0f МБ · Зеркало: %s · Версия %s",
                    usedMb,
                    maxMb,
                    ram?.activeMirror ?: "kino.watch",
                    io.github.fenixuzb.kinowatch.tv.BuildConfig.VERSION_NAME,
                ),
                action = {
                    TvActionButton(
                        text = "Очистить RAM",
                        icon = Icons.Rounded.CleaningServices,
                        onClick = {
                            scope.launch {
                                api.clearRamCache()
                                ram = runCatching { api.ramStats() }.getOrNull()
                            }
                        },
                    )
                },
            )
        }
    }
}

@Composable
internal fun SettingsCard(
    title: String,
    subtitle: String,
    action: @Composable () -> Unit,
) {
    val card = Modifier
        .fillMaxWidth()
        .clip(RoundedCornerShape(18.dp))
        .background(KwColors.Card)
        .border(1.dp, KwColors.Hairline, RoundedCornerShape(18.dp))
        .padding(horizontal = if (PHONE) 16.dp else 20.dp, vertical = 16.dp)
    if (PHONE) {
        Column(card, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Column {
                Text(title, color = Color.White, fontSize = 15.5.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(3.dp))
                Text(subtitle, color = KwColors.TextSecondary, fontSize = 13.sp)
            }
            action()
        }
        return
    }
    Row(
        modifier = card,
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 18.dp)) {
            Text(title, color = Color.White, fontSize = 15.5.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(3.dp))
            Text(subtitle, color = KwColors.TextSecondary, fontSize = 12.5.sp)
        }
        action()
    }
}

@Composable
private fun ListError(message: String, onRetry: () -> Unit) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Text(message, color = KwColors.Error, fontSize = 16.sp)
            TvActionButton("Повторить", icon = Icons.Rounded.Refresh, primary = true, onClick = onRetry)
        }
    }
}
