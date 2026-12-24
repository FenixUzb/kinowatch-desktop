package io.github.fenixuzb.kinowatch.tv

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.focusGroup
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.withFrameNanos
import io.github.fenixuzb.kinowatch.tv.ui.components.FocusMemory
import io.github.fenixuzb.kinowatch.tv.ui.components.LocalFocusMemory
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import io.github.fenixuzb.kinowatch.tv.core.CoreState
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.data.DiscoverDetail
import io.github.fenixuzb.kinowatch.tv.data.DiscoverEpisode
import io.github.fenixuzb.kinowatch.tv.data.DiscoverItem
import io.github.fenixuzb.kinowatch.tv.data.TvChannel
import io.github.fenixuzb.kinowatch.tv.player.PlayerActivity
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.components.TvTabPill
import io.github.fenixuzb.kinowatch.tv.ui.screens.*
import io.github.fenixuzb.kinowatch.tv.ui.theme.KinoWatchTvTheme
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

enum class TvNavTab(val label: String, val icon: ImageVector) {
    MOVIES("Фильмы", Icons.Rounded.Movie),
    SERIALS("Сериалы", Icons.Rounded.LiveTv),
    PICK("Что посмотреть?", Icons.Rounded.Casino),
    WATCHING("Я смотрю", Icons.Rounded.Visibility),
    UHD_4K("4K", Icons.Rounded.HighQuality),
    CARTOONS("Мультфильмы", Icons.Rounded.ChildCare),
    ANIME("Аниме", Icons.Rounded.AutoAwesome),
    DOCS("Док", Icons.Rounded.Public),
    COLLECTIONS("Подборки", Icons.Rounded.CollectionsBookmark),
    BOOKMARKS("Закладки", Icons.Rounded.Bookmark),
    SEARCH("Поиск", Icons.Rounded.Search),
    TV("Спорт-ТВ", Icons.Rounded.Tv),
    SETTINGS("Настройки", Icons.Rounded.Settings),
}

class MainActivity : ComponentActivity() {
    // Pressed in the launcher's "Continue watching" row; waits for the core and the sign-in.
    private val fromLauncher = MutableStateFlow<Uri?>(null)

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeLink(intent)
    }

    private fun takeLink(intent: Intent) {
        // Reopened from the recent apps, the activity gets its old intent again.
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        intent.data?.takeIf { it.scheme == "kinowatch" && it.lastPathSegment?.toLongOrNull() != null }
            ?.let { fromLauncher.value = it }
    }

    private fun openLink(link: Uri) {
        fromLauncher.value = null
        startActivity(
            PlayerActivity.intentFor(
                this,
                id = link.lastPathSegment.orEmpty(),
                season = link.getQueryParameter("season")?.toIntOrNull() ?: 0,
                episode = link.getQueryParameter("episode")?.toIntOrNull() ?: 0,
            ),
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) takeLink(intent)

        val app = KinoWatchTvApp.instance
        setContent {
            KinoWatchTvTheme {
                val link by fromLauncher.collectAsState()
                TvRootScreen(
                    app = app,
                    link = link,
                    onOpenLink = ::openLink,
                    onLaunchPlayer = { detail, season, episode ->
                        launchPlayer(
                            itemId = detail.item.id,
                            title = detail.item.title,
                            originalTitle = detail.item.originalTitle,
                            mediaType = detail.item.type,
                            year = detail.item.year,
                            season = season,
                            episode = episode,
                            episodes = detail.seasons.flatMap { it.episodes },
                            poster = detail.item.poster,
                        )
                    },
                    onLaunchQuickItem = { item ->
                        launchPlayer(
                            itemId = item.id,
                            title = item.title,
                            originalTitle = item.originalTitle,
                            mediaType = item.type,
                            year = item.year,
                            season = item.season,
                            episode = item.episode,
                            episodes = emptyList(),
                            poster = item.poster,
                        )
                    },
                    onLaunchLiveChannel = { ch ->
                        launchLiveChannel(ch)
                    },
                )
            }
        }
    }

    private fun launchPlayer(
        itemId: String,
        title: String,
        originalTitle: String,
        mediaType: String,
        year: Int,
        season: Int,
        episode: Int,
        episodes: List<DiscoverEpisode>,
        poster: String,
    ) {
        val intent = Intent(this, PlayerActivity::class.java).apply {
            putExtra(PlayerActivity.EXTRA_ITEM_ID, itemId)
            putExtra(PlayerActivity.EXTRA_TITLE, title)
            putExtra(PlayerActivity.EXTRA_ORIG_TITLE, originalTitle)
            putExtra(PlayerActivity.EXTRA_MEDIA_TYPE, mediaType)
            putExtra(PlayerActivity.EXTRA_YEAR, year)
            putExtra(PlayerActivity.EXTRA_SEASON, season)
            putExtra(PlayerActivity.EXTRA_EPISODE, episode)
            putExtra(PlayerActivity.EXTRA_EPISODES, ArrayList(episodes))
            putExtra(PlayerActivity.EXTRA_POSTER, poster)
        }
        startActivity(intent)
    }

    private fun launchLiveChannel(ch: TvChannel) {
        val intent = Intent(this, PlayerActivity::class.java).apply {
            putExtra(PlayerActivity.EXTRA_ITEM_ID, "tv_${ch.id}")
            putExtra(PlayerActivity.EXTRA_TITLE, ch.name)
            putExtra(PlayerActivity.EXTRA_ORIG_TITLE, ch.current)
            putExtra(PlayerActivity.EXTRA_MEDIA_TYPE, "tv")
            putExtra(PlayerActivity.EXTRA_DIRECT_URL, KinoWatchTvApp.instance.api.absoluteProxyUrl(ch.playUrl))
        }
        startActivity(intent)
    }
}

@Composable
private fun TvRootScreen(
    app: KinoWatchTvApp,
    link: Uri?,
    onOpenLink: (Uri) -> Unit,
    onLaunchPlayer: (DiscoverDetail, Int, Int) -> Unit,
    onLaunchQuickItem: (DiscoverItem) -> Unit,
    onLaunchLiveChannel: (TvChannel) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val coreState by app.goCore.state.collectAsState()
    val tvSettings by app.prefs.settings.collectAsState()

    var authChecked by remember { mutableStateOf(false) }
    var loggedIn by remember { mutableStateOf(false) }
    var activeTab by remember { mutableStateOf(TvNavTab.MOVIES) }
    val detailStack = remember { mutableStateListOf<String>() }
    val shelfCache = remember { mutableMapOf<HomeCategory, List<ShelfData>>() }

    // Check auth once Go core is ready
    LaunchedEffect(coreState) {
        if (coreState is CoreState.Ready) {
            // No answer is not "signed out": ask again instead of showing sign-in.
            while (true) {
                val st = attempt { app.api.kpStatus() }.getOrNull()
                if (st != null) {
                    loggedIn = st.loggedIn
                    break
                }
                if (authChecked) break
                delay(1500)
            }
            authChecked = true
        }
    }

    LaunchedEffect(link, loggedIn, coreState) {
        if (link != null && loggedIn && coreState is CoreState.Ready) onOpenLink(link)
    }

    // Back button behavior on Android TV
    BackHandler(enabled = detailStack.isNotEmpty() || activeTab != TvNavTab.MOVIES) {
        if (detailStack.isNotEmpty()) {
            detailStack.removeAt(detailStack.lastIndex)
        } else if (activeTab != TvNavTab.MOVIES) {
            activeTab = TvNavTab.MOVIES
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(KwColors.Bg),
    ) {
        when (val st = coreState) {
            is CoreState.Starting -> {
                CenterStatus("Запуск ядра KinoWatch TV…", showSpinner = true)
            }
            is CoreState.Error -> {
                Column(
                    modifier = Modifier.align(Alignment.Center).padding(40.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(st.message, color = KwColors.Error, fontSize = 16.sp)
                    Spacer(Modifier.height(16.dp))
                    TvActionButton(
                        text = "Повторить запуск",
                        icon = Icons.Rounded.Refresh,
                        primary = true,
                        onClick = { scope.launch { app.goCore.ensureRunning() } },
                    )
                }
            }
            is CoreState.Ready -> {
                if (!authChecked) {
                    CenterStatus("Проверка авторизации kino.watch…", showSpinner = true)
                } else if (!loggedIn) {
                    AuthScreen(
                        api = app.api,
                        onSignedIn = {
                            loggedIn = true
                            shelfCache.clear()
                        },
                    )
                } else {
                    // The lists stay composed under an open card, so that Back
                    // returns to the same poster at the same scroll position.
                    val memory = remember { FocusMemory() }
                    val covered = detailStack.isNotEmpty()
                    // Taken when the card opens: closing it hands focus to the first
                    // tab for a moment, which would overwrite the memory.
                    var returnTo by remember { mutableStateOf<FocusRequester?>(null) }
                    val open: (String) -> Unit = { id ->
                        if (detailStack.isEmpty()) returnTo = memory.last
                        detailStack.add(id)
                    }
                    LaunchedEffect(covered) {
                        if (!covered) {
                            withFrameNanos { }
                            runCatching { returnTo?.requestFocus() }
                        }
                    }
                    CompositionLocalProvider(LocalFocusMemory provides memory) {
                        Column(modifier = Modifier.fillMaxSize()) {
                            TvTopHeader(
                                activeTab = activeTab,
                                incognito = tvSettings.incognito,
                                onSelectTab = { activeTab = it },
                            )
                            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                                when (activeTab) {
                                    TvNavTab.MOVIES -> HomeScreen(app.api, HomeCategory.MOVIES, shelfCache, { open(it.id) }, onLaunchQuickItem)
                                    TvNavTab.SERIALS -> HomeScreen(app.api, HomeCategory.SERIALS, shelfCache, { open(it.id) }, onLaunchQuickItem)
                                    TvNavTab.UHD_4K -> HomeScreen(app.api, HomeCategory.UHD_4K, shelfCache, { open(it.id) }, onLaunchQuickItem)
                                    TvNavTab.CARTOONS -> HomeScreen(app.api, HomeCategory.CARTOONS, shelfCache, { open(it.id) }, onLaunchQuickItem)
                                    TvNavTab.ANIME -> HomeScreen(app.api, HomeCategory.ANIME, shelfCache, { open(it.id) }, onLaunchQuickItem)
                                    TvNavTab.DOCS -> HomeScreen(app.api, HomeCategory.DOCS, shelfCache, { open(it.id) }, onLaunchQuickItem)
                                    TvNavTab.WATCHING -> WatchingScreen(app.api, { open(it.id) }, onLaunchQuickItem)
                                    TvNavTab.PICK -> PickScreen(app.api, { open(it.id) })
                                    TvNavTab.COLLECTIONS -> CollectionsScreen(app.api, { open(it.id) })
                                    TvNavTab.BOOKMARKS -> BookmarksScreen(app.api, { open(it.id) })
                                    TvNavTab.SEARCH -> SearchScreen(app.api, { open(it.id) })
                                    TvNavTab.TV -> TvChannelsScreen(app.api, onLaunchLiveChannel)
                                    TvNavTab.SETTINGS -> SettingsScreen(
                                        api = app.api,
                                        prefs = app.prefs,
                                        onLoggedOut = {
                                            loggedIn = false
                                            shelfCache.clear()
                                        },
                                    )
                                }
                            }
                        }
                    }
                    if (covered) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(KwColors.Bg)
                                .focusProperties { onExit = { cancelFocusChange() } }
                                .focusGroup(),
                        ) {
                            DetailScreen(
                                itemId = detailStack.last(),
                                api = app.api,
                                onBack = { detailStack.removeAt(detailStack.lastIndex) },
                                onOpenItem = { item -> detailStack.add(item.id) },
                                onPlay = onLaunchPlayer,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvTopHeader(
    activeTab: TvNavTab,
    incognito: Boolean,
    onSelectTab: (TvNavTab) -> Unit,
) {
    var clock by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        val fmt = SimpleDateFormat("HH:mm", Locale.getDefault())
        while (true) {
            clock = fmt.format(Date())
            delay(15_000)
        }
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color(0xDD080B11))
            .padding(horizontal = 44.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        // Brand pill
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(KwColors.AccentSurface)
                    .border(1.5.dp, KwColors.Accent, RoundedCornerShape(10.dp)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.PlayArrow, contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp))
            }
            Spacer(Modifier.width(10.dp))
            Column {
                Text("KinoWatch", color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.ExtraBold)
                Text("TV", color = KwColors.AccentBright, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.sp)
            }
        }

        // Scrollable tabs, moved through with the D-pad. The open one takes the
        // focus at launch and when Back returns to another tab.
        val tabs = rememberLazyListState()
        val openTab = remember { FocusRequester() }
        LaunchedEffect(activeTab) {
            if (tabs.layoutInfo.visibleItemsInfo.none { it.index == activeTab.ordinal }) {
                tabs.scrollToItem(activeTab.ordinal)
            }
            withFrameNanos { }
            runCatching { openTab.requestFocus() }
        }
        LazyRow(
            state = tabs,
            modifier = Modifier.weight(1f),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            items(TvNavTab.entries, key = { it.name }) { tab ->
                TvTabPill(
                    label = tab.label,
                    icon = tab.icon,
                    selected = activeTab == tab,
                    onClick = { onSelectTab(tab) },
                    modifier = if (activeTab == tab) Modifier.focusRequester(openTab) else Modifier,
                )
            }
        }

        // Right cluster: Incognito badge + Live TV clock
        if (incognito) {
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(Color(0x33FFC56B))
                    .border(1.dp, KwColors.Warning.copy(alpha = 0.6f), RoundedCornerShape(999.dp))
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text("ИНКОГНИТО", color = KwColors.Warning, fontSize = 10.5.sp, fontWeight = FontWeight.Bold)
            }
        }
        Text(
            text = clock,
            color = KwColors.TextPrimary,
            fontSize = 18.sp,
            fontWeight = FontWeight.Bold,
        )
    }
}

@Composable
private fun CenterStatus(text: String, showSpinner: Boolean) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            if (showSpinner) {
                CircularProgressIndicator(color = KwColors.Accent, modifier = Modifier.size(44.dp))
                Spacer(Modifier.height(16.dp))
            }
            Text(text, color = KwColors.TextSecondary, fontSize = 16.sp)
        }
    }
}
