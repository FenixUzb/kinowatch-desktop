package io.github.fenixuzb.kinowatch.tv.player

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.net.ConnectivityManager
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.TypedValue
import android.view.KeyEvent
import android.view.TextureView
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.*
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import io.github.fenixuzb.kinowatch.tv.KinoWatchTvApp
import io.github.fenixuzb.kinowatch.tv.core.RemotePlayer
import io.github.fenixuzb.kinowatch.tv.core.RoomClock
import io.github.fenixuzb.kinowatch.tv.core.RoomState
import io.github.fenixuzb.kinowatch.tv.core.WatchNextEntry
import io.github.fenixuzb.kinowatch.tv.core.watchNextStep
import io.github.fenixuzb.kinowatch.tv.data.ReadAhead
import io.github.fenixuzb.kinowatch.tv.data.RemoteCommand
import io.github.fenixuzb.kinowatch.tv.data.DiscoverEpisode
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.data.episodeToContinue
import io.github.fenixuzb.kinowatch.tv.data.nextPart
import io.github.fenixuzb.kinowatch.tv.data.SkipSegment
import io.github.fenixuzb.kinowatch.tv.data.StreamInfo
import io.github.fenixuzb.kinowatch.tv.ui.APP_NAME
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import io.github.fenixuzb.kinowatch.tv.ui.theme.KinoWatchTvTheme
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import org.json.JSONArray
import org.json.JSONObject

@OptIn(UnstableApi::class)
class PlayerActivity : ComponentActivity(), RemotePlayer {

    private lateinit var exoPlayer: ExoPlayer
    private lateinit var trackSelector: DefaultTrackSelector
    private lateinit var afr: AfrController
    private val leveler = AudioLevelerController()

    private var playerViewRef: PlayerView? = null
    private val app get() = KinoWatchTvApp.instance

    private var itemId: String = ""
    private var baseTitle: String = ""
    private var origTitle: String = ""
    private var mediaType: String = ""
    private var year: Int = 0
    private var curSeason: Int = 0
    private var curEpisode: Int = 0
    private var directUrl: String = ""
    private var directStreamType: String = "hls"
    private var directSubtitles: List<io.github.fenixuzb.kinowatch.tv.data.StreamSubtitle> = emptyList()
    private var episodes: List<DiscoverEpisode> = emptyList()

    private val hudState = MutableStateFlow(PlayerHudState())
    private val chromeVisible = MutableStateFlow(true)
    private val openMenu = MutableStateFlow(PlayerMenu.NONE)
    private val playFocusRequester = FocusRequester()

    private var hideJob: Job? = null
    private var osdJob: Job? = null
    private var loadJob: Job? = null
    private var skipNoteJob: Job? = null

    private var lastMarkedSec: Int = -1
    private var autoSkippedIntro: Boolean = false
    private var nextCanceled: Boolean = false
    private var seriesAskedFor = "" // the title whose series was looked up
    private var cdnRetries: Int = 0
    private var currentStreamInfo: StreamInfo? = null

    // The episode whose video is in the player; null while another one loads,
    // so that no progress is written under the wrong number.
    private var playing: Pair<Int, Int>? = null
    // Where to come back to after a failure.
    private var keptSec: Int = 0
    private var requested: Pair<Int, Int> = 0 to 0
    private var needsQuickStart = false
    private var healthyMs = 0L
    private var qualityHeld = false
    private var trackPrefsApplied = false
    private var stopAfter = 0 // episodes left to play, this one included; 0 = no limit
    private var stopReached = false // the limit is used up once it stops
    private var ahead: ReadAhead? = null
    private val nextFocusRequester = FocusRequester()

    private var poster = ""
    private var startSec = 0 // asked for by another device
    private var autoResume = false // go on without asking

    private var scrubJob: Job? = null
    private var scrubSteps = 0
    private var scrubAt = 0L
    private var keyHeld = false
    private var scrubOpenedBar = false
    private var previewJob: Job? = null
    private val preview by lazy {
        SeekPreview(this, app.httpClient) { ready -> hudState.update { it.copy(scrubFrame = ready) } }
    }

    private var following = false // the room moves the player, not the viewer
    private var lastRoomJump = 0L

    @Suppress("DEPRECATION", "UNCHECKED_CAST")
    private fun readIntent(intent: Intent) {
        itemId = intent.getStringExtra(EXTRA_ITEM_ID).orEmpty()
        seriesAskedFor = ""
        baseTitle = intent.getStringExtra(EXTRA_TITLE).orEmpty()
        origTitle = intent.getStringExtra(EXTRA_ORIG_TITLE).orEmpty()
        mediaType = intent.getStringExtra(EXTRA_MEDIA_TYPE).orEmpty()
        year = intent.getIntExtra(EXTRA_YEAR, 0)
        curSeason = intent.getIntExtra(EXTRA_SEASON, 0)
        curEpisode = intent.getIntExtra(EXTRA_EPISODE, 0)
        directUrl = intent.getStringExtra(EXTRA_DIRECT_URL).orEmpty()
        directStreamType = intent.getStringExtra(EXTRA_DIRECT_STREAM_TYPE).orEmpty().ifBlank { "hls" }
        directSubtitles = (intent.getSerializableExtra(EXTRA_DIRECT_SUBTITLES) as? ArrayList<io.github.fenixuzb.kinowatch.tv.data.StreamSubtitle>) ?: emptyList()
        episodes = (intent.getSerializableExtra(EXTRA_EPISODES) as? ArrayList<DiscoverEpisode>) ?: emptyList()
        poster = intent.getStringExtra(EXTRA_POSTER).orEmpty()
        startSec = intent.getIntExtra(EXTRA_POSITION, 0)
        autoResume = intent.getBooleanExtra(EXTRA_AUTO_RESUME, false)
    }

    private fun begin() {
        if (directUrl.isNotBlank()) {
            playUrl(directUrl, subtitles = directSubtitles, resumeSec = 0, isHls = directStreamType != "direct")
        } else if (episodes.isNotEmpty()) {
            loadEpisode(curSeason, curEpisode)
        } else {
            loadQuickStart()
        }
    }

    // Another title from the phone or the room while this one is open.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        saveProgressNow(force = true)
        updateLauncherRow()
        loadJob?.cancel()
        playing = null
        exoPlayer.stop()
        exoPlayer.clearMediaItems()
        dropScrub()
        preview.release()
        openMenu.value = PlayerMenu.NONE
        needsQuickStart = false
        currentStreamInfo = null
        stopAfter = 0
        stopReached = false
        requested = -1 to -1
        readIntent(intent)
        hudState.value = PlayerHudState()
        initHudHeader()
        begin()
    }

    override fun onStart() {
        super.onStart()
        app.remote.attach(this)
        app.goCore.startAsync() // the helper may have been ended in the background
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (PHONE) {
            enableEdgeToEdge()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                window.attributes = window.attributes.apply {
                    layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                }
            }
        }
        enterImmersiveMode()

        readIntent(intent)
        afr = AfrController(this)
        initExoPlayer()
        initHudHeader()

        setContent {
            KinoWatchTvTheme {
                val state by hudState.collectAsState()
                val visible by chromeVisible.collectAsState()
                val menu by openMenu.collectAsState()

                LaunchedEffect(visible, menu) {
                    if (visible && menu == PlayerMenu.NONE && state.askResumeSec == 0) {
                        runCatching { playFocusRequester.requestFocus() }
                    }
                }

                // Keep PlayerView resizeMode and SubtitleView bottom lift synced with PlayerChrome!
                val portrait = isPortrait()
                // New systems no longer send Back as a key, only here.
                BackHandler { goBack() }
                LaunchedEffect(state.zoomMode, visible, state.subSize, portrait) {
                    applyPlayerViewStyle(state.zoomMode, visible || menu != PlayerMenu.NONE, state.subSize)
                }

                Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
                    AndroidView(
                        factory = { ctx ->
                            PlayerView(ctx).apply {
                                player = exoPlayer
                                useController = false
                                keepScreenOn = true
                                setShutterBackgroundColor(AndroidColor.BLACK)
                                subtitleView?.setStyle(
                                    CaptionStyleCompat(
                                        AndroidColor.WHITE,
                                        AndroidColor.argb(175, 0, 0, 0),
                                        AndroidColor.TRANSPARENT,
                                        CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW,
                                        AndroidColor.BLACK,
                                        null,
                                    ),
                                )
                                playerViewRef = this
                                applyPlayerViewStyle(state.zoomMode, visible, state.subSize)
                            }
                        },
                        modifier = Modifier.fillMaxSize(),
                    )

                    PlayerChromeOverlay(
                        state = state,
                        chromeVisible = visible,
                        openMenu = menu,
                        playFocusRequester = playFocusRequester,
                        nextFocusRequester = nextFocusRequester,
                        onRetry = { retry() },
                        onCycleStopAfter = { cycleStopAfter() },
                        onInteract = { showChromeAutoHide() },
                        onBack = { finishCleanly() },
                        onTogglePlay = { togglePlayPause() },
                        onSeekBy = { scrubBy(if (it < 0) -1 else 1) },
                        onPrevEpisode = { switchEpisodeByDelta(-1) },
                        onNextEpisode = { goNext() },
                        onSelectEpisode = { ep -> loadEpisode(ep.season, ep.episode) },
                        onOpenMenu = { m ->
                            openMenu.value = m
                            if (m != PlayerMenu.NONE) chromeVisible.value = true
                            showChromeAutoHide()
                        },
                        onSelectQuality = { opt -> selectVideoOption(opt) },
                        onSelectAudio = { opt -> selectAudioOption(opt) },
                        onSelectSub = { opt -> selectSubOption(opt) },
                        onSelectSubSize = { sz ->
                            app.prefs.update { it.copy(subSize = sz) }
                            hudState.update { it.copy(subSize = sz) }
                        },
                        onSelectSpeed = { spd -> applySpeed(spd) },
                        onSelectZoom = { z -> applyZoom(z) },
                        onCycleLeveler = { cycleLeveler() },
                        onCycleStatsMode = { cycleStatsMode() },
                        onSkipIntro = { triggerSkipIntro(manual = true) },
                        onCancelNext = { cancelNext() },
                        onResumeChoice = { resume ->
                            val targetMs = if (resume) hudState.value.askResumeSec * 1000L else 0L
                            hudState.update { it.copy(askResumeSec = 0) }
                            if (targetMs > 0) exoPlayer.seekTo(targetMs)
                            exoPlayer.playWhenReady = true
                            showChromeAutoHide()
                        },
                        touch = remember {
                            TouchActions(
                                onTap = { if (chromeVisible.value) chromeVisible.value = false else showChromeAutoHide() },
                                onJump = { seekRelative(it * 15_000L) },
                                onScrubTo = ::scrubTo,
                                onScrubEnd = ::endScrub,
                                onRotate = ::rotate,
                            )
                        },
                        scrubPicture = if (!previewOn()) null else {
                            {
                                AndroidView(
                                    factory = { TextureView(it).also(preview::attach) },
                                    modifier = Modifier.aspectRatio(preview.aspect),
                                )
                            }
                        },
                    )
                }
            }
        }

        startTelemetryLoop()
        startPrefetchLoop()
        begin()
    }

    // "Continue watching" and the home hero start a title without opening its
    // card, so a series arrives with no episode list and often no episode.
    private fun loadQuickStart() {
        needsQuickStart = false
        hudState.update { it.copy(error = null, isBuffering = true) }
        loadJob?.cancel()
        loadJob = lifecycleScope.launch {
            val detail = try {
                app.api.discoverItem(itemId)
            } catch (c: CancellationException) {
                throw c
            } catch (t: Throwable) {
                // Without the episode list a series would start at nothing.
                if (curEpisode <= 0 && mediaType in SERIES_TYPES) {
                    needsQuickStart = true
                    hudState.update { it.copy(isBuffering = false, error = t.message ?: "Нет соединения") }
                    return@launch
                }
                null
            }
            detail?.item?.let {
                if (baseTitle.isBlank()) baseTitle = it.title
                if (origTitle.isBlank()) origTitle = it.originalTitle
                if (mediaType.isBlank()) mediaType = it.type
                if (poster.isBlank()) poster = it.poster
                if (year == 0) year = it.year
            }
            val all = detail?.seasons?.flatMap { it.episodes }.orEmpty()
            episodes = all
            hudState.update { it.copy(episodes = all) }
            val pick = if (curEpisode > 0) null else episodeToContinue(all)
            loadEpisode(pick?.season ?: curSeason, pick?.episode ?: curEpisode)
        }
    }

    private fun retry() {
        cdnRetries = 0
        when {
            directUrl.isNotBlank() -> {
                hudState.update { it.copy(error = null) }
                playUrl(directUrl, subtitles = directSubtitles, isHls = directStreamType != "direct")
            }
            needsQuickStart -> loadQuickStart()
            else -> loadEpisode(curSeason, curEpisode, overrideResumeSec = keptSec.takeIf { it > 3 })
        }
    }

    private fun cycleStopAfter() {
        stopAfter = (stopAfter + 1) % 4
        hudState.update { it.copy(stopAfter = stopAfter, showNextCard = it.showNextCard && stopAfter != 1) }
        showCenterOsd(
            when (stopAfter) {
                0 -> "Серии идут подряд"
                1 -> "Остановиться после этой серии"
                else -> "Остановиться после $stopAfter серий"
            },
        )
    }

    // The read-ahead lives in the memory of the helper process: a phone holds the
    // whole episode up to the size from Settings, a TV box the next five minutes.
    private fun startPrefetchLoop() {
        if (directUrl.isNotBlank()) return
        val network = getSystemService(ConnectivityManager::class.java)
        val memory = getSystemService(ActivityManager::class.java)
        lifecycleScope.launch {
            var running = false
            while (true) {
                // Behind another app nothing keeps the read-ahead alive: the helper
                // gives the memory back after five minutes.
                if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
                    delay(3_000)
                    continue
                }
                val gb = app.prefs.settings.value.prefetchGb
                val info = ActivityManager.MemoryInfo().also(memory::getMemoryInfo)
                // Never more than half of what is free; what is already held counts as free.
                val spareMb = (info.availMem + (ahead?.bytes ?: 0L)) / 2 / (1024 * 1024)
                val limitMb = minOf(gb * 1024L, spareMb)
                // A phone away from home must not spend its mobile traffic.
                if (limitMb > 100 && !(PHONE && network.isActiveNetworkMetered)) {
                    running = true
                    val asked = requested
                    val state = app.api.prefetchFollow(limitMb, if (PHONE) 0 else TV_AHEAD_SEC)
                    if (asked == requested) ahead = state
                } else if (running) {
                    running = false
                    ahead = null
                    app.api.prefetchStop()
                }
                delay(if (ahead?.complete == true) 10_000 else 3_000)
            }
        }
    }

    // Cached segments arrive instantly, which would push Auto to a quality that
    // is not being cached: after a steady minute, hold the one that is playing.
    private fun holdPlayingQuality() {
        // Once per episode: choosing "Auto" afterwards is respected.
        if (qualityHeld || ahead?.active != true) return
        qualityHeld = true
        if (trackSelector.parameters.overrides.values.any { it.type == C.TRACK_TYPE_VIDEO }) return
        val format = exoPlayer.videoFormat ?: return
        for (group in exoPlayer.currentTracks.groups) {
            if (group.type != C.TRACK_TYPE_VIDEO) continue
            for (i in 0 until group.length) {
                if (group.getTrackFormat(i).id == format.id) {
                    trackSelector.parameters = trackSelector.parameters.buildUpon()
                        .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, i))
                        .build()
                    return
                }
            }
        }
    }

    private fun initExoPlayer() {
        trackSelector = DefaultTrackSelector(this).apply {
            parameters = buildUponParameters()
                .setPreferredAudioLanguages("ru", "rus", "en")
                .setPreferredTextLanguage(null)
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true) // subtitles off by default unless chosen
                .setForceHighestSupportedBitrate(false)
                .build()
        }

        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                20_000, // minBufferMs (smooth 4K playback)
                60_000, // maxBufferMs (safe for 2-4 GB Android TV RAM)
                1_500,  // bufferForPlaybackMs (fast start)
                3_000,  // bufferForPlaybackAfterRebufferMs
            )
            .setBackBuffer(20_000, true)
            .build()

        val renderersFactory = DefaultRenderersFactory(this)
            .setEnableDecoderFallback(true)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)

        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
            .build()

        exoPlayer = ExoPlayer.Builder(this, renderersFactory)
            .setTrackSelector(trackSelector)
            .setLoadControl(loadControl)
            .setAudioAttributes(audioAttrs, true)
            .setHandleAudioBecomingNoisy(true)
            .setVideoChangeFrameRateStrategy(C.VIDEO_CHANGE_FRAME_RATE_STRATEGY_ONLY_IF_SEAMLESS)
            .build()

        val savedSpeed = app.prefs.getPlaybackSpeed()
        exoPlayer.setPlaybackSpeed(savedSpeed)

        exoPlayer.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                val buffering = playbackState == Player.STATE_BUFFERING
                hudState.update { it.copy(isBuffering = buffering) }
                if (playbackState == Player.STATE_ENDED && (playing != null || directUrl.isNotBlank())) {
                    saveProgressNow(force = true)
                    if (stopAfter == 1) stopReached = true
                    val goOn = !nextCanceled && stopAfter != 1 && hudState.value.nextEpisode != null
                    if (goOn) {
                        if (stopAfter > 1) stopAfter--
                        hudState.update { it.copy(stopAfter = stopAfter) }
                        switchEpisodeByDelta(1)
                    } else {
                        // With the bar hidden OK on the card goes on to the next part.
                        chromeVisible.value = nextCanceled || stopAfter == 1 || hudState.value.nextTitle == null
                    }
                }
            }

            // The screen stays on only while something is playing.
            override fun onEvents(player: Player, events: Player.Events) {
                playerViewRef?.keepScreenOn = player.playWhenReady &&
                    (player.playbackState == Player.STATE_READY || player.playbackState == Player.STATE_BUFFERING)
            }

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) = tellRoom()

            override fun onPositionDiscontinuity(
                oldPosition: Player.PositionInfo,
                newPosition: Player.PositionInfo,
                reason: Int,
            ) {
                if (reason == Player.DISCONTINUITY_REASON_SEEK) tellRoom()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                hudState.update { it.copy(isPlaying = isPlaying) }
                if (!isPlaying) {
                    saveProgressNow(force = true)
                } else {
                    showChromeAutoHide()
                }
            }

            override fun onAudioSessionIdChanged(audioSessionId: Int) {
                leveler.apply(audioSessionId, app.prefs.settings.value.audioLeveler)
            }

            override fun onTracksChanged(tracks: Tracks) {
                refreshTrackLists(tracks)
                applyTrackPrefs()
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                val fps = exoPlayer.videoFormat?.frameRate ?: 0f
                if (fps > 10f) {
                    afr.applyForFps(fps, !PHONE && app.prefs.settings.value.afrEnabled)
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                healthyMs = 0
                val asked = hudState.value.askResumeSec > 0
                val posSec = (exoPlayer.currentPosition / 1000L).toInt()
                if (!asked && posSec > 3) keptSec = posSec
                // Refresh the signed stream link and go on where it broke.
                if (directUrl.isBlank() && cdnRetries < 2) {
                    cdnRetries++
                    showCenterOsd("Переподключаем видео…")
                    loadEpisode(curSeason, curEpisode, overrideResumeSec = keptSec.takeIf { it > 3 && !asked })
                } else {
                    hudState.update {
                        it.copy(
                            isBuffering = false,
                            error = "Ошибка воспроизведения: ${error.localizedMessage ?: error.errorCodeName}",
                        )
                    }
                }
            }
        })
    }

    private fun initHudHeader() {
        val prefs = app.prefs.settings.value
        val savedZoom = app.prefs.getTitleZoom(itemId).coerceIn(0, ZOOM_MODE_NAMES.lastIndex)
        val savedSpeed = app.prefs.getPlaybackSpeed()

        hudState.update {
            it.copy(
                statsMode = prefs.statsMode,
                levelerMode = prefs.audioLeveler,
                incognito = prefs.incognito,
                subSize = prefs.subSize,
                zoomMode = savedZoom,
                speed = savedSpeed,
                episodes = episodes,
            )
        }
        updateHeaderTexts()
    }

    private fun updateHeaderTexts() {
        val raw = baseTitle.trim()
        val slash = raw.indexOf(" / ")
        val mainTitle = if (slash >= 0) raw.substring(0, slash).trim() else raw
        val splitOrig = if (slash >= 0) raw.substring(slash + 3).trim() else origTitle.trim()

        val isSerial = curSeason > 0
        val kind = when (mediaType) {
            "serial" -> "Сериал"
            "tvshow" -> "ТВ-шоу"
            "docuserial" -> "Документальный сериал"
            "documovie" -> "Документальный фильм"
            "concert" -> "Концерт"
            "4k" -> "4K"
            "tv" -> "Прямой эфир"
            "movie" -> "Фильм"
            else -> if (isSerial) "Сериал" else "Фильм"
        }
        val kicker = if (isSerial) {
            listOf(kind, "Сезон $curSeason").filter { it.isNotBlank() }.joinToString(" · ")
        } else {
            listOf(kind, if (year > 0) year.toString() else "").filter { it.isNotBlank() }.joinToString(" · ")
        }

        val curEpObj = episodes.find { it.season == curSeason && it.episode == curEpisode }
        val rawEpTitle = curEpObj?.title?.trim().orEmpty()
        val epNum = if (curEpisode > 0) curEpisode else 1
        val redundant = rawEpTitle.isBlank() ||
            rawEpTitle == epNum.toString() ||
            Regex("^(?:серия|эпизод|episode|ep\\.?)\\s*#?0*$epNum$", RegexOption.IGNORE_CASE).matches(rawEpTitle)
        val subtitle = if (isSerial) {
            "Серия $epNum${if (!redundant) " · $rawEpTitle" else ""}"
        } else splitOrig

        val idx = episodes.indexOfFirst { it.season == curSeason && it.episode == curEpisode }
        val prev = if (idx > 0) episodes[idx - 1] else null
        val next = if (idx >= 0 && idx < episodes.lastIndex) episodes[idx + 1] else null

        hudState.update {
            it.copy(
                title = mainTitle.ifBlank { APP_NAME },
                kicker = kicker,
                subtitle = subtitle,
                currentSeason = curSeason,
                currentEpisode = curEpisode,
                hasPrev = prev != null,
                hasNext = next != null,
                nextEpisode = next,
            )
        }
    }

    private fun loadEpisode(season: Int, episode: Int, overrideResumeSec: Int? = null) {
        saveProgressNow(force = true)
        loadJob?.cancel()
        playing = null
        exoPlayer.stop()
        exoPlayer.clearMediaItems()
        if (requested != season to episode) {
            requested = season to episode
            ahead = null
            lifecycleScope.launch { app.api.prefetchStop() } // the last episode is not needed any more
            keptSec = 0
            cdnRetries = 0
        }
        healthyMs = 0
        qualityHeld = false
        if (stopReached) {
            stopReached = false
            stopAfter = 0
            hudState.update { it.copy(stopAfter = 0) }
        }
        trackPrefsApplied = false
        trackSelector.parameters = trackSelector.parameters.buildUpon()
            .clearOverrides()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
        curSeason = season
        curEpisode = episode
        lastMarkedSec = -1
        autoSkippedIntro = false
        nextCanceled = false
        updateHeaderTexts()

        hudState.update {
            it.copy(
                isBuffering = true,
                error = null,
                introSeg = null,
                creditsSeg = null,
                showSkipIntro = false,
                showSkipNote = false,
                showNextCard = false,
                askResumeSec = 0,
            )
        }

        loadJob = lifecycleScope.launch {
            try {
                val stream = app.api.stream(itemId, season, episode)
                currentStreamInfo = stream
                if (baseTitle.isBlank() && stream.title.isNotBlank()) {
                    baseTitle = stream.title
                    updateHeaderTexts()
                }
                val saved = stream.resumeTime.takeIf { it > 10 && (stream.duration <= 0 || it < stream.duration - 60) } ?: 0
                // A place chosen on the phone beats the room's: the others will follow it.
                val room = app.remote.clock.takeIf { startSec == 0 && app.remote.shared && it.plays(itemId, season, episode) }
                val given = room?.position(app.remote.now())?.toInt() ?: overrideResumeSec ?: startSec.takeIf { it > 0 }
                // Nobody waits for an answer to "continue?" when others are watching.
                val ask = given == null && !autoResume && !app.remote.shared
                startSec = 0
                autoResume = false

                playUrl(
                    url = stream.playUrl,
                    subtitles = stream.subtitles,
                    resumeSec = given ?: if (ask) 0 else saved,
                    askResumeSec = if (ask) saved else 0,
                )
                if (room != null) followRoom(atOnce = true) else tellRoom()

                // Query 4-DB Skip Intro / Credits in background
                if (season > 0 && episode > 0) {
                    launch {
                        val skip = runCatching {
                            app.api.skipSegments(
                                imdb = stream.imdbId,
                                season = season,
                                episode = episode,
                                durationSec = stream.duration,
                                mediaId = stream.mediaId,
                            )
                        }.getOrNull()
                        if (skip != null) {
                            hudState.update { it.copy(introSeg = skip.intro, creditsSeg = skip.credits) }
                        }
                    }
                }
            } catch (c: CancellationException) {
                throw c
            } catch (t: Throwable) {
                hudState.update {
                    it.copy(
                        isBuffering = false,
                        error = t.message ?: "Не удалось загрузить поток",
                    )
                }
            }
        }
    }

    private fun playUrl(
        url: String,
        subtitles: List<io.github.fenixuzb.kinowatch.tv.data.StreamSubtitle>,
        resumeSec: Int = 0,
        askResumeSec: Int = 0,
        isHls: Boolean = true,
    ) {
        val dataSourceFactory = OkHttpDataSource.Factory(app.httpClient)
        val subConfigs = subtitles.map { s ->
            MediaItem.SubtitleConfiguration.Builder(Uri.parse(s.url))
                .setMimeType(MimeTypes.TEXT_VTT)
                .setLanguage(s.lang.ifBlank { "ru" })
                .setLabel(s.label.ifBlank { s.lang.ifBlank { "Subtitles" } })
                .build()
        }

        val builder = MediaItem.Builder()
            .setUri(Uri.parse(url))
            .setSubtitleConfigurations(subConfigs)
        if (isHls) {
            builder.setMimeType(MimeTypes.APPLICATION_M3U8)
        }
        val mediaItem = builder.build()

        val mediaSource = DefaultMediaSourceFactory(dataSourceFactory).createMediaSource(mediaItem)

        exoPlayer.setMediaSource(mediaSource)
        exoPlayer.prepare()
        if (resumeSec > 0) {
            exoPlayer.seekTo(resumeSec * 1000L)
        }
        if (askResumeSec > 10) {
            exoPlayer.playWhenReady = false
            hudState.update { it.copy(askResumeSec = askResumeSec) }
        } else {
            exoPlayer.playWhenReady = true
        }
        // Only now: the steps above are not the viewer's and must not reach the room.
        playing = curSeason to curEpisode
        leveler.apply(exoPlayer.audioSessionId, app.prefs.settings.value.audioLeveler)
        showChromeAutoHide()
    }

    private fun startTelemetryLoop() {
        val hm = SimpleDateFormat("HH:mm", Locale.getDefault())
        lifecycleScope.launch {
            var tick = 0
            while (true) {
                if (++tick % 2 == 0) followRoom(atOnce = false)
                if (tick % 4 == 0) tellPhone()
                val pos = exoPlayer.currentPosition.coerceAtLeast(0L)
                val dur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L
                val buf = exoPlayer.bufferedPosition.coerceAtLeast(pos)
                val bufAheadSec = ((buf - pos) / 1000L).coerceAtLeast(0L)
                val loadedMs = ahead?.takeIf { it.active }?.let { if (it.complete) dur else (it.untilSec * 1000).toLong() } ?: 0L
                val spd = exoPlayer.playbackParameters.speed
                val nowStr = hm.format(Date())
                val endsStr = if (dur > 0) formatEndsAt(dur - pos, spd) else ""

                // Build crisp 4K / HDR / HEVC / FPS / Bitrate telemetry
                val vf = exoPlayer.videoFormat
                val af = exoPlayer.audioFormat
                val vCodec = formatVideoCodec(vf)
                val hdrTag = if (isHdrFormat(vf)) " HDR" else ""
                val res = if (vf != null && vf.width > 0 && vf.height > 0) "${vf.width}×${vf.height}" else ""
                val bitrate = if (vf != null && vf.bitrate > 0) String.format(Locale.US, "%.1f Мбит/с", vf.bitrate / 1_000_000f) else ""
                val fps = if (vf != null && vf.frameRate > 1f) String.format(Locale.US, "%.2f Гц", afr.currentRefreshRate()) else ""

                val line1 = listOf(res, "$vCodec$hdrTag".trim(), bitrate, fps).filter { it.isNotBlank() }.joinToString(" · ")
                val aInfo = formatAudioShort(af)
                val lvlLbl = when (app.prefs.settings.value.audioLeveler) {
                    "light" -> " · Ровный звук: слабо"
                    "strong" -> " · Ровный звук: сильно"
                    else -> ""
                }
                val line2 = buildString {
                    append("Буфер ${bufAheadSec}с")
                    if (aInfo.isNotBlank()) append(" · $aInfo")
                    append(lvlLbl)
                }

                // Video chip short label (4K / 1440p / 1080p)
                val vChip = shortResName(vf?.width ?: 0, vf?.height ?: 0)

                // Evaluate 4-DB Skip Intro & Next Episode overlays
                val posSec = pos / 1000.0
                val curState = hudState.value
                val intro = curState.introSeg
                val credits = curState.creditsSeg
                val inIntro = intro != null && posSec >= intro.start && posSec < intro.end - 1.0
                if (inIntro && app.prefs.settings.value.skipIntroAuto && !autoSkippedIntro && curState.askResumeSec == 0) {
                    autoSkippedIntro = true
                    triggerSkipIntro(manual = false)
                }

                val remMs = if (dur > 0) dur - pos else Long.MAX_VALUE
                val inCredits = (credits != null && posSec >= credits.start) ||
                    (dur > 120_000L && pos > 30_000L && remMs <= 20_000L)
                val showNext = !nextCanceled && stopAfter != 1 &&
                    (curState.nextEpisode != null || curState.nextTitle != null) && inCredits &&
                    curState.askResumeSec == 0

                if (curState.nextEpisode == null && seriesAskedFor != itemId && directUrl.isBlank() &&
                    dur > 300_000L && remMs <= 300_000L
                ) {
                    askNextTitle()
                }

                if (exoPlayer.isPlaying) {
                    healthyMs += 500
                    if (healthyMs >= 60_000) {
                        cdnRetries = 0
                        holdPlayingQuality()
                    }
                }

                hudState.update {
                    it.copy(
                        positionMs = pos,
                        durationMs = dur,
                        bufferedMs = maxOf(buf, loadedMs),
                        loadedText = loadedText(ahead, loadedMs - pos),
                        clockText = nowStr,
                        endsAtText = endsStr,
                        statsLine1 = line1,
                        statsLine2 = line2,
                        videoChip = vChip,
                        showSkipIntro = inIntro,
                        showNextCard = showNext,
                    )
                }

                // Periodic watch-progress sync every 15s
                if (exoPlayer.isPlaying && pos > 5_000L) {
                    val sec = (pos / 1000L).toInt()
                    if (lastMarkedSec < 0 || kotlin.math.abs(sec - lastMarkedSec) >= 15) {
                        saveProgressNow(force = false)
                    }
                }

                delay(500)
            }
        }
    }

    private fun refreshTrackLists(tracks: Tracks) {
        val videos = mutableListOf<TrackOption>()
        val audios = mutableListOf<TrackOption>()
        val subs = mutableListOf<TrackOption>()

        var selectedAudioLabel = "Аудио"
        var selectedSubCode: String? = null
        val overrides = trackSelector.parameters.overrides

        tracks.groups.forEachIndexed { gIdx, group ->
            when (group.type) {
                C.TRACK_TYPE_VIDEO -> {
                    val hasOverride = overrides.values.any { it.type == C.TRACK_TYPE_VIDEO }
                    for (tIdx in 0 until group.length) {
                        if (!group.isTrackSupported(tIdx)) continue
                        val f = group.getTrackFormat(tIdx)
                        val res = shortResName(f.width, f.height)
                        val codec = formatVideoCodec(f)
                        val hdr = if (isHdrFormat(f)) "HDR" else ""
                        val mbps = if (f.bitrate > 0) String.format(Locale.US, "%.1f Мбит/с", f.bitrate / 1_000_000f) else ""
                        val meta = listOf("${f.width}×${f.height}", codec, mbps).filter { it.isNotBlank() }.joinToString(" · ")
                        val isSel = hasOverride && group.isTrackSelected(tIdx)
                        videos += TrackOption(
                            id = "v_${gIdx}_$tIdx",
                            label = res,
                            meta = meta,
                            badge = hdr,
                            selected = isSel,
                            groupIndex = gIdx,
                            trackIndex = tIdx,
                        )
                    }
                }

                C.TRACK_TYPE_AUDIO -> {
                    for (tIdx in 0 until group.length) {
                        if (!group.isTrackSupported(tIdx)) continue
                        val f = group.getTrackFormat(tIdx)
                        val rawLabel = f.label?.takeIf { it.isNotBlank() } ?: languageDisplay(f.language)
                        val shortName = cleanVoiceLabel(rawLabel)
                        val meta = formatAudioShort(f)
                        val sel = group.isTrackSelected(tIdx)
                        if (sel) selectedAudioLabel = shortName
                        audios += TrackOption(
                            id = "a_${gIdx}_$tIdx",
                            label = rawLabel,
                            meta = meta,
                            selected = sel,
                            groupIndex = gIdx,
                            trackIndex = tIdx,
                        )
                    }
                }

                C.TRACK_TYPE_TEXT -> {
                    val disabled = trackSelector.parameters.disabledTrackTypes.contains(C.TRACK_TYPE_TEXT)
                    for (tIdx in 0 until group.length) {
                        val f = group.getTrackFormat(tIdx)
                        val rawLabel = f.label?.takeIf { it.isNotBlank() }
                            ?: languageDisplay(f.language).takeIf { it != "Аудио" } ?: "Субтитры"
                        val sel = !disabled && group.isTrackSelected(tIdx)
                        if (sel) selectedSubCode = subBadgeCode(f.language, rawLabel)
                        subs += TrackOption(
                            id = "s_${gIdx}_$tIdx",
                            label = rawLabel,
                            meta = f.language?.uppercase().orEmpty(),
                            selected = sel,
                            groupIndex = gIdx,
                            trackIndex = tIdx,
                        )
                    }
                }
            }
        }

        // Sort videos highest resolution & bitrate first
        val sortedVideos = videos.sortedByDescending { opt ->
            val g = tracks.groups.getOrNull(opt.groupIndex)
            val f = g?.getTrackFormat(opt.trackIndex)
            ((f?.width ?: 0).toLong() * (f?.height ?: 0).toLong()) * 1000L + (f?.bitrate ?: 0)
        }

        hudState.update {
            it.copy(
                videoOptions = sortedVideos,
                audioOptions = audios,
                subOptions = subs,
                audioChip = selectedAudioLabel,
                subCode = selectedSubCode,
            )
        }
    }

    private fun selectVideoOption(opt: TrackOption?) {
        val builder = trackSelector.parameters.buildUpon()
        if (opt == null) {
            builder.clearOverridesOfType(C.TRACK_TYPE_VIDEO)
            app.prefs.setRememberedQuality(itemId, "")
            showCenterOsd("Качество: Авто (4K)")
        } else {
            val g = exoPlayer.currentTracks.groups.getOrNull(opt.groupIndex) ?: return
            builder.setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, opt.trackIndex))
            app.prefs.setRememberedQuality(itemId, opt.label)
            showCenterOsd("Качество: ${opt.label}")
        }
        trackSelector.parameters = builder.build()
    }

    private fun selectAudioOption(opt: TrackOption) {
        val g = exoPlayer.currentTracks.groups.getOrNull(opt.groupIndex) ?: return
        val builder = trackSelector.parameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
            .setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, opt.trackIndex))
        trackSelector.parameters = builder.build()
        app.prefs.setRememberedAudio(itemId, opt.label)
        showCenterOsd("Аудио: ${cleanVoiceLabel(opt.label)}")
    }

    private fun selectSubOption(opt: TrackOption?) {
        val builder = trackSelector.parameters.buildUpon()
        if (opt == null) {
            builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            builder.clearOverridesOfType(C.TRACK_TYPE_TEXT)
            app.prefs.setRememberedSub(itemId, "")
            showCenterOsd("Субтитры: Выкл")
        } else {
            val g = exoPlayer.currentTracks.groups.getOrNull(opt.groupIndex) ?: return
            builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            builder.setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, opt.trackIndex))
            app.prefs.setRememberedSub(itemId, opt.label)
            showCenterOsd("Субтитры: ${opt.label}")
        }
        trackSelector.parameters = builder.build()
    }

    // Once per episode, when its tracks are first known.
    private fun applyTrackPrefs() {
        val state = hudState.value
        if (trackPrefsApplied || state.audioOptions.isEmpty()) return
        trackPrefsApplied = true
        val groups = exoPlayer.currentTracks.groups
        val builder = trackSelector.parameters.buildUpon()
        fun choose(opt: TrackOption) {
            val g = groups.getOrNull(opt.groupIndex) ?: return
            builder.setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, opt.trackIndex))
        }
        app.prefs.getRememberedAudio(itemId)?.let { wanted ->
            state.audioOptions.firstOrNull { cleanVoiceLabel(it.label) == cleanVoiceLabel(wanted) }?.let(::choose)
        }
        app.prefs.getRememberedSub(itemId)?.takeIf { it.isNotEmpty() }?.let { wanted ->
            state.subOptions.firstOrNull { it.label == wanted }?.let {
                builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                choose(it)
            }
        }
        app.prefs.getRememberedQuality(itemId)?.takeIf { it.isNotEmpty() }?.let { wanted ->
            state.videoOptions.firstOrNull { it.label == wanted }?.let(::choose)
        }
        trackSelector.parameters = builder.build()
    }

    private fun applySpeed(speed: Float) {
        exoPlayer.setPlaybackSpeed(speed)
        app.prefs.setPlaybackSpeed(speed)
        hudState.update { it.copy(speed = speed) }
        tellRoom()
        showCenterOsd("Скорость: ${formatSpeed(speed)}")
    }

    private fun applyZoom(mode: Int) {
        val clamped = mode.coerceIn(0, ZOOM_MODE_NAMES.lastIndex)
        app.prefs.setTitleZoom(itemId, clamped)
        hudState.update { it.copy(zoomMode = clamped) }
        showCenterOsd("Масштаб: ${ZOOM_MODE_NAMES[clamped].first}")
    }

    private fun cycleLeveler() {
        val cur = app.prefs.settings.value.audioLeveler
        val next = when (cur) {
            "off" -> "light"
            "light" -> "strong"
            else -> "off"
        }
        app.prefs.update { it.copy(audioLeveler = next) }
        leveler.apply(exoPlayer.audioSessionId, next)
        hudState.update { it.copy(levelerMode = next) }
        val lbl = when (next) {
            "light" -> "Слабая (+4.5 дБ)"
            "strong" -> "Сильная (+9 дБ)"
            else -> "Выкл"
        }
        showCenterOsd("Ночной режим: $lbl")
    }

    private fun cycleStatsMode() {
        val cur = app.prefs.settings.value.statsMode
        val next = when (cur) {
            "bar" -> "always"
            "always" -> "off"
            else -> "bar"
        }
        app.prefs.update { it.copy(statsMode = next) }
        hudState.update { it.copy(statsMode = next) }
        val lbl = when (next) {
            "always" -> "Всегда"
            "off" -> "Выкл"
            else -> "С панелью"
        }
        showCenterOsd("Статистика OSD: $lbl")
    }

    private fun triggerSkipIntro(manual: Boolean) {
        val intro = hudState.value.introSeg ?: return
        autoSkippedIntro = true
        exoPlayer.seekTo((intro.end * 1000.0).toLong())
        hudState.update { it.copy(showSkipIntro = false, showSkipNote = !manual) }
        if (manual) {
            showCenterOsd("Заставка пропущена")
        } else {
            skipNoteJob?.cancel()
            skipNoteJob = lifecycleScope.launch {
                delay(3000)
                hudState.update { it.copy(showSkipNote = false) }
            }
        }
    }

    private fun cancelNext() {
        nextCanceled = true
        hudState.update { it.copy(showNextCard = false) }
    }

    private fun togglePlayPause() {
        if (exoPlayer.isPlaying) exoPlayer.pause() else exoPlayer.play()
        showChromeAutoHide()
    }

    // ── Seeking with a preview: the arrows move a mark, the video follows it once ──
    // the viewer stops, or at once on OK.
    private fun previewOn() = app.prefs.settings.value.seekPreview && directUrl.isBlank() && preview.available

    private fun scrubBy(direction: Int) {
        val dur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0 }
        if (dur == null || playing == null) {
            seekRelative(direction * 15_000L)
            return
        }
        val now = SystemClock.uptimeMillis()
        val from = hudState.value.scrubMs
        if (from != null && keyHeld && now - scrubAt < 90) return // repeats faster than one can follow
        if (from == null) {
            scrubSteps = 0
            scrubOpenedBar = !chromeVisible.value
            hudState.update { it.copy(scrubFrame = false) }
        }
        scrubAt = now
        val step = when {
            scrubSteps < 6 -> 15_000L
            scrubSteps < 16 -> 30_000L
            else -> 60_000L
        }
        scrubSteps++
        val target = ((from ?: exoPlayer.currentPosition) + direction * step).coerceIn(0L, dur)
        hudState.update { it.copy(scrubMs = target) }
        chromeVisible.value = true
        hideJob?.cancel()
        previewJob?.cancel()
        if (previewOn()) preview.show(exoPlayer, target)
        scrubJob?.cancel()
        scrubJob = lifecycleScope.launch {
            delay(700)
            endScrub(seek = true)
        }
    }

    // A finger on the bar: the video moves once, when it is lifted.
    private fun scrubTo(ms: Long) {
        if (playing == null) return
        scrubJob?.cancel()
        hideJob?.cancel()
        previewJob?.cancel()
        if (hudState.value.scrubMs == null) hudState.update { it.copy(scrubFrame = false) }
        scrubOpenedBar = false
        hudState.update { it.copy(scrubMs = ms) }
        if (previewOn()) preview.show(exoPlayer, ms)
    }

    private fun rotate() {
        val wide = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        requestedOrientation =
            if (wide) ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT else ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        showChromeAutoHide()
    }

    private fun dropScrub() {
        scrubJob?.cancel()
        hudState.update { it.copy(scrubMs = null) }
    }

    private fun endScrub(seek: Boolean) {
        val target = hudState.value.scrubMs ?: return
        if (seek) {
            exoPlayer.seekTo(target)
            hudState.update { it.copy(positionMs = target) }
        }
        dropScrub()
        // The bar came only for the seeking: without it the arrows seek again at once.
        if (scrubOpenedBar && exoPlayer.playWhenReady) chromeVisible.value = false else showChromeAutoHide()
        previewJob?.cancel()
        previewJob = lifecycleScope.launch {
            delay(15_000)
            preview.release()
        }
    }

    // ── The phone remote and the shared room, see core/RemoteLink.kt ──
    override fun plays(id: String, season: Int, episode: Int) =
        itemId == id && curSeason == season && curEpisode == episode

    override fun onCommand(command: RemoteCommand) {
        val state = hudState.value
        if (state.askResumeSec > 0 && command.type in setOf("toggle", "play")) {
            hudState.update { it.copy(askResumeSec = 0) }
            exoPlayer.seekTo(state.askResumeSec * 1000L)
            exoPlayer.play()
            return
        }
        val at = when (command.type) {
            "seek" -> command.position * 1000
            "skip" -> exoPlayer.currentPosition + command.position * 1000
            else -> 0.0
        }.toLong().coerceIn(0L, exoPlayer.duration.takeIf { it > 0 } ?: Long.MAX_VALUE)
        when (command.type) {
            "toggle" -> if (exoPlayer.playWhenReady) exoPlayer.pause() else exoPlayer.play()
            "play" -> exoPlayer.play()
            "pause" -> exoPlayer.pause()
            "seek", "skip" -> exoPlayer.seekTo(at)
            "next" -> switchEpisodeByDelta(1)
            "prev" -> switchEpisodeByDelta(-1)
            "audio" -> state.audioOptions.find { it.id == command.value }?.let(::selectAudioOption)
            "sub" -> selectSubOption(state.subOptions.find { it.id == command.value })
            "stop" -> {
                finishCleanly()
                return
            }
        }
        showChromeAutoHide()
        lifecycleScope.launch {
            delay(150) // the tracks change a moment later
            tellPhone()
        }
    }

    private fun tellPhone() {
        if (isFinishing) return
        val s = hudState.value
        fun tracks(list: List<TrackOption>) = JSONArray(
            list.map { JSONObject().put("id", it.id).put("label", it.label).put("selected", it.selected) },
        )
        app.remote.sendPlayer(
            JSONObject().put("active", true).put("id", itemId).put("season", curSeason).put("episode", curEpisode)
                .put("title", s.title).put("subtitle", s.subtitle)
                .put("paused", !exoPlayer.playWhenReady)
                .put("position", if (s.askResumeSec > 0) s.askResumeSec else exoPlayer.currentPosition / 1000.0)
                .put("duration", s.durationMs / 1000.0)
                .put("hasPrev", s.hasPrev).put("hasNext", s.hasNext)
                .put("audios", tracks(s.audioOptions)).put("subs", tracks(s.subOptions)),
        )
    }

    private fun tellRoom() {
        val (season, episode) = playing ?: return
        val s = hudState.value
        if (following || isFinishing || directUrl.isNotBlank() || s.askResumeSec > 0 ||
            exoPlayer.playbackState == Player.STATE_ENDED
        ) {
            return
        }
        app.remote.report(
            RoomState(
                id = itemId, season = season, episode = episode, title = baseTitle, type = mediaType,
                paused = !exoPlayer.playWhenReady, position = exoPlayer.currentPosition / 1000.0, rate = s.speed.toDouble(),
            ),
        )
    }

    override fun followRoom(atOnce: Boolean) {
        val clock = app.remote.clock
        val room = clock.state?.takeIf { app.remote.shared }
        if (hudState.value.together != (room?.members ?: 0)) hudState.update { it.copy(together = room?.members ?: 0) }
        val (season, episode) = playing ?: return
        if (room == null || isFinishing || !clock.plays(itemId, season, episode) ||
            exoPlayer.playbackState == Player.STATE_ENDED || hudState.value.scrubMs != null
        ) {
            return
        }
        following = true
        try {
            hudState.update { it.copy(askResumeSec = 0, speed = room.rate.toFloat()) }
            if (exoPlayer.playbackParameters.speed != room.rate.toFloat()) exoPlayer.setPlaybackSpeed(room.rate.toFloat())
            val now = app.remote.now()
            val target = clock.position(now)
            val drift = abs(target - exoPlayer.currentPosition / 1000.0)
            // A slow connection must not turn into endless jumps.
            if (drift > (if (room.paused) 0.4 else RoomClock.SAME_SECOND) && (atOnce || room.paused || now - lastRoomJump > 10_000)) {
                lastRoomJump = now
                exoPlayer.seekTo((target * 1000).toLong())
            }
            exoPlayer.playWhenReady = !room.paused
        } finally {
            following = false
        }
    }

    // What the TV's home screen offers next time.
    private fun updateLauncherRow() {
        val (season, episode) = playing ?: return
        val prefs = app.prefs.settings.value
        val s = hudState.value
        if (directUrl.isNotBlank() || prefs.incognito || PHONE || !prefs.launcherRow || s.askResumeSec > 0) return
        val position = exoPlayer.currentPosition
        val duration = exoPlayer.duration
        val entry = WatchNextEntry(
            itemId = itemId,
            title = s.title,
            episodeTitle = episodes.find { it.season == season && it.episode == episode }?.title.orEmpty(),
            season = season,
            episode = episode,
            poster = poster,
            positionMs = position,
            durationMs = duration,
        )
        val step = watchNextStep(position, duration, s.creditsSeg?.let { (it.start * 1000).toLong() }, s.nextEpisode)
        app.appScope.launch { app.watchNext.apply(entry, step) }
    }

    private fun seekRelative(deltaMs: Long) {
        val dur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: Long.MAX_VALUE
        val target = (exoPlayer.currentPosition + deltaMs).coerceIn(0L, dur)
        exoPlayer.seekTo(target)
        val sign = if (deltaMs >= 0) "+" else ""
        val sec = deltaMs / 1000L
        val suffix = if (dur < Long.MAX_VALUE) " · ${formatMs(target)} / ${formatMs(dur)}" else ""
        showCenterOsd("${sign}${sec}с$suffix")
    }

    /** Close to the end of a film or the last episode: is there a next part? */
    private fun askNextTitle() {
        val id = itemId
        seriesAskedFor = id
        lifecycleScope.launch {
            val next = attempt { app.api.discoverSeries(id) }.getOrNull()?.nextPart() ?: return@launch
            if (itemId != id) return@launch
            hudState.update { it.copy(nextTitle = next) }
            if (exoPlayer.playbackState == Player.STATE_ENDED && !nextCanceled && stopAfter != 1) chromeVisible.value = false
        }
    }

    private fun goNext() {
        val part = hudState.value.nextTitle
        if (hudState.value.nextEpisode != null || part == null) {
            switchEpisodeByDelta(1)
        } else {
            startActivity(intentFor(this, part.id, 0, 0, part.title, part.type))
        }
    }

    private fun switchEpisodeByDelta(delta: Int) {
        val idx = episodes.indexOfFirst { it.season == curSeason && it.episode == curEpisode }
        val next = episodes.getOrNull(idx + delta) ?: return
        loadEpisode(next.season, next.episode)
    }

    private fun applyPlayerViewStyle(zoomMode: Int, barShown: Boolean, subSize: String) {
        val pv = playerViewRef ?: return
        pv.resizeMode = when (zoomMode) {
            1 -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
            2 -> AspectRatioFrameLayout.RESIZE_MODE_FIXED_WIDTH
            3 -> AspectRatioFrameLayout.RESIZE_MODE_FIXED_HEIGHT
            4 -> AspectRatioFrameLayout.RESIZE_MODE_FILL
            else -> AspectRatioFrameLayout.RESIZE_MODE_FIT
        }
        pv.subtitleView?.apply {
            setBottomPaddingFraction(0.05f)
            // VTT cues carry their own line, which the padding does not move.
            // Upright, the bar is far below the picture.
            val portrait = PHONE && resources.configuration.orientation == Configuration.ORIENTATION_PORTRAIT
            translationY = if (barShown && !portrait) -0.3f * pv.height else 0f
            val tv = when (subSize) {
                "sm" -> 18f
                "lg" -> 30f
                else -> 24f
            }
            val sp = if (portrait) tv * 0.6f else if (PHONE) tv * 0.8f else tv
            setFixedTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
        }
    }

    private fun showChromeAutoHide() {
        chromeVisible.value = true
        hideJob?.cancel()
        hideJob = lifecycleScope.launch {
            delay(4500)
            if (exoPlayer.isPlaying && openMenu.value == PlayerMenu.NONE && hudState.value.askResumeSec == 0) {
                chromeVisible.value = false
            }
        }
    }

    private fun showCenterOsd(text: String) {
        hudState.update { it.copy(centerOsd = text) }
        osdJob?.cancel()
        osdJob = lifecycleScope.launch {
            delay(1300)
            hudState.update { it.copy(centerOsd = null) }
        }
    }

    private fun saveProgressNow(force: Boolean) {
        val (season, episode) = playing ?: return
        if (directUrl.isNotBlank() || app.prefs.settings.value.incognito) return
        val sec = (exoPlayer.currentPosition / 1000L).toInt()
        if (sec <= 3) return
        if (!force && lastMarkedSec >= 0 && kotlin.math.abs(sec - lastMarkedSec) < 15) return
        lastMarkedSec = sec
        val id = itemId
        app.pendingSave = app.appScope.launch { app.api.markTime(id, sec, season, episode) }
    }

    private fun finishCleanly() {
        saveProgressNow(force = true)
        finish()
    }

    private fun goBack() {
        val s = hudState.value
        when {
            s.scrubMs != null -> endScrub(seek = false)
            openMenu.value != PlayerMenu.NONE -> {
                openMenu.value = PlayerMenu.NONE
                showChromeAutoHide()
            }
            // On a TV Back first clears the picture; on a phone a tap does that.
            !PHONE && s.showNextCard && !chromeVisible.value && s.askResumeSec <= 10 -> cancelNext()
            !PHONE && chromeVisible.value && s.askResumeSec <= 10 && s.error == null -> chromeVisible.value = false
            else -> finishCleanly()
        }
    }

    // ── FULL ANDROID TV REMOTE D-PAD HANDLING ──
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            val code = event.keyCode
            keyHeld = event.repeatCount > 0
            if (hudState.value.scrubMs != null) {
                when (code) {
                    KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_MEDIA_REWIND -> scrubBy(-1)
                    KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> scrubBy(1)
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> endScrub(seek = true)
                    KeyEvent.KEYCODE_BACK -> endScrub(seek = false)
                    else -> {
                        endScrub(seek = true)
                        return super.dispatchKeyEvent(event)
                    }
                }
                return true
            }
            val menuOpen = openMenu.value != PlayerMenu.NONE
            val resumeOpen = hudState.value.askResumeSec > 10
            // A held button must not toggle over and over.
            if (event.repeatCount > 0 && (code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER ||
                    code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
            ) {
                return true
            }
            // The next-episode card owns the remote while the bar is hidden.
            val cardOpen = hudState.value.showNextCard && !chromeVisible.value && !menuOpen && !resumeOpen
            if (cardOpen) {
                when (code) {
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER,
                    KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
                    -> return super.dispatchKeyEvent(event)
                    KeyEvent.KEYCODE_BACK -> {
                        cancelNext()
                        return true
                    }
                }
            }

            if (code == KeyEvent.KEYCODE_BACK) {
                goBack()
                return true
            }

            if (code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE) {
                togglePlayPause()
                return true
            }
            if (code == KeyEvent.KEYCODE_MEDIA_PLAY) {
                exoPlayer.play()
                showChromeAutoHide()
                return true
            }
            if (code == KeyEvent.KEYCODE_MEDIA_PAUSE) {
                exoPlayer.pause()
                showChromeAutoHide()
                return true
            }
            if (code == KeyEvent.KEYCODE_MEDIA_REWIND) {
                scrubBy(-1)
                return true
            }
            if (code == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD) {
                scrubBy(1)
                return true
            }

            // When chrome is hidden: TV remote shortcuts work directly without opening the bar!
            if (!chromeVisible.value && !menuOpen && !resumeOpen && hudState.value.error == null) {
                when (code) {
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                        if (hudState.value.showSkipIntro) {
                            triggerSkipIntro(manual = true)
                        } else {
                            togglePlayPause()
                        }
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_LEFT -> {
                        scrubBy(-1)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> {
                        scrubBy(1)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_MENU -> {
                        showChromeAutoHide()
                        return true
                    }
                }
            } else {
                // Keep chrome awake while navigating buttons with D-Pad
                showChromeAutoHide()
            }
        }
        return super.dispatchKeyEvent(event)
    }

    @Suppress("DEPRECATION")
    private fun enterImmersiveMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Posted: onCreate runs before the window has its root view, and
            // asking for the controller then crashes.
            window.decorView.post {
                window.insetsController?.let {
                    it.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                    it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                }
            }
        } else {
            window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    or View.SYSTEM_UI_FLAG_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                )
        }
    }

    override fun onPause() {
        super.onPause()
        saveProgressNow(force = true)
        updateLauncherRow()
        dropScrub()
        preview.release()
        if (isFinishing) app.remote.detach(this)
        // Leaving with Home pauses the TV, not everybody else.
        following = true
        exoPlayer.pause()
        following = false
    }

    override fun onDestroy() {
        super.onDestroy()
        app.remote.detach(this)
        preview.release()
        app.playerClosed()
        app.appScope.launch { app.api.prefetchStop() }
        afr.restore()
        leveler.release()
        exoPlayer.release()
    }

    private fun loadedText(state: ReadAhead?, aheadMs: Long): String = when {
        state?.active != true -> ""
        state.complete -> "Загружено до конца"
        aheadMs >= 60_000 -> "Загружено на ${aheadMs / 60_000} мин вперёд"
        else -> "Загружаю вперёд…"
    }

    private fun shortResName(w: Int, h: Int): String = when {
        w >= 3200 || h >= 2000 -> "4K"
        w >= 2300 || h >= 1350 -> "1440p"
        w >= 1800 || h >= 1000 -> "1080p"
        w >= 1200 || h >= 700 -> "720p"
        h > 0 -> "${h}p"
        else -> "Авто"
    }

    private fun formatVideoCodec(f: Format?): String {
        val m = (f?.sampleMimeType ?: f?.codecs ?: "").lowercase(Locale.ROOT)
        return when {
            m.contains("hevc") || m.contains("hvc") || m.contains("hev") -> "HEVC"
            m.contains("av01") || m.contains("av1") -> "AV1"
            m.contains("avc") || m.contains("h264") -> "AVC"
            m.contains("vp9") -> "VP9"
            else -> ""
        }
    }

    private fun isHdrFormat(f: Format?): Boolean {
        val ci = f?.colorInfo ?: return false
        return ci.colorTransfer == C.COLOR_TRANSFER_ST2084 || ci.colorTransfer == C.COLOR_TRANSFER_HLG
    }

    private fun formatAudioShort(f: Format?): String {
        if (f == null) return ""
        val mime = (f.sampleMimeType ?: "").lowercase(Locale.ROOT)
        val codec = when {
            mime.contains("eac3") -> "EAC3"
            mime.contains("ac3") -> "AC3"
            mime.contains("aac") || mime.contains("mp4a") -> "AAC"
            mime.contains("opus") -> "OPUS"
            else -> ""
        }
        val ch = when (f.channelCount) {
            8 -> "7.1"
            6, 7 -> "5.1"
            2 -> "2.0"
            else -> ""
        }
        return listOf(codec, ch).filter { it.isNotBlank() }.joinToString(" ")
    }

    private fun cleanVoiceLabel(name: String): String {
        var s = name.replace(Regex("^\\s*\\d+\\.\\s*"), "").trim()
        val dot = s.indexOf(". ")
        if (dot in 1..24 && s.length - dot > 3) {
            val head = s.substring(0, dot).lowercase(Locale.ROOT)
            if (Regex("многоголос|двухголос|одноголос|профессион|любитель|закадров|дублир|полный").containsMatchIn(head)) {
                s = s.substring(dot + 2).trim()
            }
        }
        return s.replace(Regex("\\s*\\((RUS|ENG|UKR|RU|EN|UK)\\)\\s*$", RegexOption.IGNORE_CASE), "").trim().ifBlank { "Аудио" }
    }

    private fun languageDisplay(lang: String?): String {
        if (lang.isNullOrBlank() || lang == C.LANGUAGE_UNDETERMINED) return "Аудио"
        return Locale.forLanguageTag(lang).getDisplayLanguage(Locale("ru"))
            .replaceFirstChar { it.uppercaseChar() }
            .ifBlank { lang.uppercase() }
    }

    private fun subBadgeCode(lang: String?, label: String): String {
        if (label.contains("forced", true)) return "FORCED"
        val code = (lang ?: "").lowercase(Locale.ROOT).substringBefore("-")
        return when (code) {
            "ru", "rus" -> "RUS"
            "en", "eng" -> "ENG"
            "uk", "ukr" -> "UKR"
            "de", "deu" -> "DEU"
            "ja", "jpn" -> "JPN"
            else -> if (code.length in 2..4) code.uppercase() else "CC"
        }
    }

    companion object {
        private val SERIES_TYPES = setOf("serial", "tvshow", "docuserial")

        const val EXTRA_ITEM_ID = "item_id"
        const val EXTRA_TITLE = "title"
        const val EXTRA_ORIG_TITLE = "orig_title"
        const val EXTRA_MEDIA_TYPE = "media_type"
        const val EXTRA_YEAR = "year"
        const val EXTRA_SEASON = "season"
        const val EXTRA_EPISODE = "episode"
        const val EXTRA_EPISODES = "episodes"
        const val EXTRA_DIRECT_URL = "direct_url"
        const val EXTRA_DIRECT_STREAM_TYPE = "direct_stream_type"
        const val EXTRA_DIRECT_SUBTITLES = "direct_subtitles"
        const val EXTRA_POSTER = "poster"
        const val EXTRA_POSITION = "position"
        private const val TV_AHEAD_SEC = 300
        const val EXTRA_AUTO_RESUME = "auto_resume"

        /** Starts a title known only by its number: from the phone, the room or the launcher. */
        fun intentFor(
            context: Context,
            id: String,
            season: Int,
            episode: Int,
            title: String = "",
            type: String = "",
            positionSec: Int = 0,
        ): Intent = Intent(context, PlayerActivity::class.java)
            .putExtra(EXTRA_ITEM_ID, id)
            .putExtra(EXTRA_SEASON, season)
            .putExtra(EXTRA_EPISODE, episode)
            .putExtra(EXTRA_TITLE, title)
            .putExtra(EXTRA_MEDIA_TYPE, type)
            .putExtra(EXTRA_POSITION, positionSec)
            .putExtra(EXTRA_AUTO_RESUME, true)
    }
}
