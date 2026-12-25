package io.github.fenixuzb.kinowatch.tv

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.foundation.focusGroup
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.withFrameNanos
import io.github.fenixuzb.kinowatch.tv.ui.components.Ambient
import io.github.fenixuzb.kinowatch.tv.ui.components.AmbientLight
import io.github.fenixuzb.kinowatch.tv.ui.components.FocusMemory
import io.github.fenixuzb.kinowatch.tv.ui.components.frosted
import io.github.fenixuzb.kinowatch.tv.ui.components.LocalFocusMemory
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.graphics.Color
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
import io.github.fenixuzb.kinowatch.tv.data.ExtraStream
import io.github.fenixuzb.kinowatch.tv.data.TvChannel
import io.github.fenixuzb.kinowatch.tv.player.PlayerActivity
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.*
import io.github.fenixuzb.kinowatch.tv.ui.screens.*
import io.github.fenixuzb.kinowatch.tv.ui.theme.KinoWatchTvTheme
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors

class MainActivity : ComponentActivity() {
    // Pressed in the launcher's "Continue watching" row; waits for the core and the sign-in.
    private val fromLauncher = MutableStateFlow<Uri?>(null)

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeLink(intent)
    }

    // Phones end the helper process in the background far more readily than a TV.
    override fun onStart() {
        super.onStart()
        KinoWatchTvApp.instance.goCore.startAsync()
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
        if (PHONE) enableEdgeToEdge()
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
                    onLaunchExternalStream = { title, poster, season, episode, stream ->
                        launchExternalStream(title, poster, season, episode, stream)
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

    private fun launchExternalStream(
        title: String,
        poster: String,
        season: Int,
        episode: Int,
        stream: ExtraStream,
    ) {
        val intent = Intent(this, PlayerActivity::class.java).apply {
            putExtra(PlayerActivity.EXTRA_ITEM_ID, "ext_${stream.id}")
            putExtra(PlayerActivity.EXTRA_TITLE, title)
            putExtra(PlayerActivity.EXTRA_ORIG_TITLE, stream.details)
            putExtra(PlayerActivity.EXTRA_MEDIA_TYPE, if (season > 0) "serial" else "movie")
            putExtra(PlayerActivity.EXTRA_SEASON, season)
            putExtra(PlayerActivity.EXTRA_EPISODE, episode)
            putExtra(PlayerActivity.EXTRA_POSTER, poster)
            putExtra(PlayerActivity.EXTRA_DIRECT_URL, stream.playUrl)
            putExtra(PlayerActivity.EXTRA_DIRECT_STREAM_TYPE, stream.streamType)
            if (stream.subtitles.isNotEmpty()) {
                putExtra(PlayerActivity.EXTRA_DIRECT_SUBTITLES, ArrayList(stream.subtitles))
            }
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
    onLaunchExternalStream: (String, String, Int, Int, ExtraStream) -> Unit,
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

    // Back: the open card, then the first section, then out. A TV asks twice,
    // because its remote sends Back by accident far too easily.
    val activity = LocalActivity.current
    var leaving by remember { mutableStateOf(false) }
    if (leaving) {
        LaunchedEffect(Unit) {
            delay(2500)
            leaving = false
        }
    }
    val parent = if (PHONE) phoneParent(activeTab) else TvNavTab.MOVIES.takeIf { activeTab != it }
    BackHandler(enabled = !PHONE || detailStack.isNotEmpty() || parent != null) {
        when {
            detailStack.isNotEmpty() -> detailStack.removeAt(detailStack.lastIndex)
            parent != null -> activeTab = parent
            leaving -> activity?.finish()
            else -> leaving = true
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(KwColors.Bg)
            .then(if (PHONE) Modifier.safeDrawingPadding() else Modifier),
    ) {
        val framed = !PHONE && loggedIn && coreState is CoreState.Ready
        if (!framed) AmbientLight()
        when (val st = coreState) {
            is CoreState.Starting -> {
                CenterStatus("Запуск ядра $APP_NAME…", showSpinner = true)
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
                    val frame = remember { HeaderFrame() }
                    LaunchedEffect(activeTab) {
                        frame.lift = 0f
                        // The other sections light up from the poster in focus.
                        if (activeTab !in SHELVES) Ambient.show(null)
                    }
                    val watchEpoch by app.watchEpoch.collectAsState()
                    var news by remember { mutableStateOf(false) }
                    LaunchedEffect(watchEpoch) {
                        if (!PHONE) attempt { app.api.discoverWatching(true, "serials", 1) }
                            .onSuccess { page -> news = page.items.any { it.newCount > 0 } }
                    }
                    val section: @Composable () -> Unit = {
                        when (activeTab) {
                            TvNavTab.MOVIES -> HomeScreen(app.api, HomeCategory.MOVIES, shelfCache, { open(it.id) }, onLaunchQuickItem, frame)
                            TvNavTab.SERIALS -> HomeScreen(app.api, HomeCategory.SERIALS, shelfCache, { open(it.id) }, onLaunchQuickItem, frame)
                            TvNavTab.UHD_4K -> HomeScreen(app.api, HomeCategory.UHD_4K, shelfCache, { open(it.id) }, onLaunchQuickItem, frame)
                            TvNavTab.CARTOONS -> HomeScreen(app.api, HomeCategory.CARTOONS, shelfCache, { open(it.id) }, onLaunchQuickItem, frame)
                            TvNavTab.ANIME -> HomeScreen(app.api, HomeCategory.ANIME, shelfCache, { open(it.id) }, onLaunchQuickItem, frame)
                            TvNavTab.DOCS -> HomeScreen(app.api, HomeCategory.DOCS, shelfCache, { open(it.id) }, onLaunchQuickItem, frame)
                            TvNavTab.SHOWS -> HomeScreen(app.api, HomeCategory.SHOWS, shelfCache, { open(it.id) }, onLaunchQuickItem, frame)
                            TvNavTab.CONCERTS -> HomeScreen(app.api, HomeCategory.CONCERTS, shelfCache, { open(it.id) }, onLaunchQuickItem, frame)
                            TvNavTab.CATALOG -> CatalogScreen(app.api, { open(it.id) })
                            TvNavTab.TOPS -> TopsScreen(app.api, { open(it.id) })
                            TvNavTab.WATCHING -> WatchingScreen(app.api, { open(it.id) })
                            TvNavTab.HISTORY -> HistoryScreen(app.api, { open(it.id) })
                            TvNavTab.DEVICES -> DevicesScreen(app.api, app.prefs, app.remote)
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
                            TvNavTab.MORE -> Unit
                        }
                    }
                    var menuOpen by remember { mutableStateOf(false) }
                    val screen = rememberGraphicsLayer()
                    var behind by remember { mutableStateOf<ImageBitmap?>(null) }
                    val openMenu = {
                        returnTo = memory.last
                        menuOpen = true
                        behind = null
                        scope.launch { behind = frosted(screen) }
                        Unit
                    }
                    CompositionLocalProvider(LocalFocusMemory provides memory) {
                        if (PHONE) {
                            PhoneShell(activeTab, tvSettings.incognito, { activeTab = it }, section)
                        } else {
                            val focus = LocalFocusManager.current
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .drawWithContent {
                                        screen.record { this@drawWithContent.drawContent() }
                                        drawLayer(screen)
                                    }
                                    // The menu button of the remote, or left with nothing further left.
                                    .onKeyEvent {
                                        when {
                                            it.type != KeyEventType.KeyDown || it.nativeKeyEvent.repeatCount > 0 -> false
                                            it.key == Key.Menu -> {
                                                openMenu()
                                                true
                                            }
                                            it.key == Key.DirectionLeft -> {
                                                if (!focus.moveFocus(FocusDirection.Left)) openMenu()
                                                true
                                            }
                                            else -> false
                                        }
                                    },
                            ) {
                                AmbientLight()
                                // The rows of a showcase pass under the header, the lists stand below it.
                                if (activeTab in SHELVES) section() else Box(Modifier.fillMaxSize().padding(top = HEADER)) { section() }
                                TvTopHeader(activeTab, tvSettings.incognito, news, frame, { activeTab = it }, openMenu)
                            }
                        }
                    }
                    if (menuOpen) {
                        val close = { menuOpen = false }
                        BackHandler(onBack = close)
                        TvSideMenu(
                            api = app.api,
                            activeTab = activeTab,
                            news = news,
                            behind = behind,
                            onSelect = {
                                // The header gives the focus to a newly opened section itself.
                                if (it != activeTab) returnTo = null
                                activeTab = it
                                close()
                            },
                            onClose = close,
                        )
                    }
                    LaunchedEffect(menuOpen) {
                        if (!menuOpen) {
                            withFrameNanos { }
                            runCatching { returnTo?.requestFocus() }
                        }
                    }
                    if (covered) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(KwColors.Bg)
                                // Touches must not fall through to the lists below.
                                .pointerInput(Unit) { detectTapGestures { } }
                                .focusProperties { onExit = { cancelFocusChange() } }
                                .focusGroup(),
                        ) {
                            DetailScreen(
                                itemId = detailStack.last(),
                                api = app.api,
                                onBack = { detailStack.removeAt(detailStack.lastIndex) },
                                onOpenItem = { item -> detailStack.add(item.id) },
                                onPlay = onLaunchPlayer,
                                onPlayExternal = onLaunchExternalStream,
                            )
                        }
                    }
                }
            }
        }
        if (leaving) {
            Text(
                "Нажмите «Назад» ещё раз, чтобы выйти",
                color = Color(0xFF101114),
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 40.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(Color(0xF2E8EEF7))
                    .padding(horizontal = 24.dp, vertical = 13.dp),
            )
        }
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
