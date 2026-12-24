package io.github.fenixuzb.kinowatch.tv.player

import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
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
import io.github.fenixuzb.kinowatch.tv.data.DiscoverEpisode
import io.github.fenixuzb.kinowatch.tv.data.episodeToContinue
import io.github.fenixuzb.kinowatch.tv.data.SkipSegment
import io.github.fenixuzb.kinowatch.tv.data.StreamInfo
import io.github.fenixuzb.kinowatch.tv.ui.theme.KinoWatchTvTheme
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@OptIn(UnstableApi::class)
class PlayerActivity : ComponentActivity() {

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
    private var prefetchAheadSec = 0.0
    private val nextFocusRequester = FocusRequester()

    @Suppress("DEPRECATION", "UNCHECKED_CAST")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enterImmersiveMode()

        itemId = intent.getStringExtra(EXTRA_ITEM_ID).orEmpty()
        baseTitle = intent.getStringExtra(EXTRA_TITLE).orEmpty()
        origTitle = intent.getStringExtra(EXTRA_ORIG_TITLE).orEmpty()
        mediaType = intent.getStringExtra(EXTRA_MEDIA_TYPE).orEmpty()
        year = intent.getIntExtra(EXTRA_YEAR, 0)
        curSeason = intent.getIntExtra(EXTRA_SEASON, 0)
        curEpisode = intent.getIntExtra(EXTRA_EPISODE, 0)
        directUrl = intent.getStringExtra(EXTRA_DIRECT_URL).orEmpty()
        episodes = (intent.getSerializableExtra(EXTRA_EPISODES) as? ArrayList<DiscoverEpisode>) ?: emptyList()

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
                LaunchedEffect(state.zoomMode, visible, state.subSize) {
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
                        onSeekBy = { seekRelative(it) },
                        onPrevEpisode = { switchEpisodeByDelta(-1) },
                        onNextEpisode = { switchEpisodeByDelta(1) },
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
                    )
                }
            }
        }

        startTelemetryLoop()
        startPrefetchLoop()
        if (directUrl.isNotBlank()) {
            playUrl(directUrl, subtitles = emptyList(), resumeSec = 0)
        } else if (episodes.isNotEmpty()) {
            loadEpisode(curSeason, curEpisode)
        } else {
            loadQuickStart()
        }
    }

    // "Continue watching" and the home hero start a title without opening its
    // card, so a series arrives with no episode list and often no episode.
    private fun loadQuickStart() {
        needsQuickStart = false
        hudState.update { it.copy(error = null, isBuffering = true) }
        lifecycleScope.launch {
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
                playUrl(directUrl, subtitles = emptyList())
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

    // The TV has no memory for a whole episode, so the read-ahead lives on its
    // storage: watched parts are deleted as it goes, and nothing stays behind.
    private fun startPrefetchLoop() {
        val gb = app.prefs.settings.value.prefetchGb
        if (directUrl.isNotBlank() || gb <= 0) return
        lifecycleScope.launch {
            var held = 0L
            while (true) {
                // What the read-ahead already takes still counts as spare.
                val limitMb = minOf(gb * 1024L, (cacheDir.usableSpace + held) / 2 / (1024 * 1024))
                if (limitMb > 200) {
                    val state = app.api.prefetchFollow(limitMb)
                    prefetchAheadSec = state?.first ?: 0.0
                    held = state?.second ?: 0L
                }
                delay(10_000)
            }
        }
    }

    // Cached segments arrive instantly, which would push Auto to a quality that
    // is not being cached: after a steady minute, hold the one that is playing.
    private fun holdPlayingQuality() {
        // Once per episode: choosing "Auto" afterwards is respected.
        if (qualityHeld || app.prefs.settings.value.prefetchGb <= 0) return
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
                        chromeVisible.value = true
                    }
                }
            }

            // The screen stays on only while something is playing.
            override fun onEvents(player: Player, events: Player.Events) {
                playerViewRef?.keepScreenOn = player.playWhenReady &&
                    (player.playbackState == Player.STATE_READY || player.playbackState == Player.STATE_BUFFERING)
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
                    afr.applyForFps(fps, app.prefs.settings.value.afrEnabled)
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
                title = mainTitle.ifBlank { "KinoWatch TV" },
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
                val resumeSec = overrideResumeSec ?: stream.resumeTime
                val askResume = overrideResumeSec == null && resumeSec > 10 &&
                    (stream.duration <= 0 || resumeSec < stream.duration - 60)

                playUrl(
                    url = stream.playUrl,
                    subtitles = stream.subtitles,
                    resumeSec = overrideResumeSec ?: 0,
                    askResumeSec = if (askResume) resumeSec else 0,
                )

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
    ) {
        val dataSourceFactory = OkHttpDataSource.Factory(app.httpClient)
        val subConfigs = subtitles.map { s ->
            MediaItem.SubtitleConfiguration.Builder(Uri.parse(s.url))
                .setMimeType(MimeTypes.TEXT_VTT)
                .setLanguage(s.lang.ifBlank { "ru" })
                .setLabel(s.label.ifBlank { s.lang.ifBlank { "Subtitles" } })
                .build()
        }

        val mediaItem = MediaItem.Builder()
            .setUri(Uri.parse(url))
            .setMimeType(MimeTypes.APPLICATION_M3U8)
            .setSubtitleConfigurations(subConfigs)
            .build()

        val mediaSource = DefaultMediaSourceFactory(dataSourceFactory).createMediaSource(mediaItem)

        playing = curSeason to curEpisode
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
        leveler.apply(exoPlayer.audioSessionId, app.prefs.settings.value.audioLeveler)
        showChromeAutoHide()
    }

    private fun startTelemetryLoop() {
        val hm = SimpleDateFormat("HH:mm", Locale.getDefault())
        lifecycleScope.launch {
            while (true) {
                val pos = exoPlayer.currentPosition.coerceAtLeast(0L)
                val dur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L
                val buf = exoPlayer.bufferedPosition.coerceAtLeast(pos)
                val bufAheadSec = ((buf - pos) / 1000L).coerceAtLeast(0L)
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
                    val spare = prefetchAheadSec.toLong()
                    if (spare > 60) append(" · в запасе ${spare / 60} мин")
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
                val showNext = !nextCanceled && stopAfter != 1 && curState.nextEpisode != null && inCredits &&
                    curState.askResumeSec == 0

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
                        bufferedMs = buf,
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

    private fun seekRelative(deltaMs: Long) {
        val dur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: Long.MAX_VALUE
        val target = (exoPlayer.currentPosition + deltaMs).coerceIn(0L, dur)
        exoPlayer.seekTo(target)
        val sign = if (deltaMs >= 0) "+" else ""
        val sec = deltaMs / 1000L
        val suffix = if (dur < Long.MAX_VALUE) " · ${formatMs(target)} / ${formatMs(dur)}" else ""
        showCenterOsd("${sign}${sec}с$suffix")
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
            translationY = if (barShown) -0.3f * pv.height else 0f
            val sp = when (subSize) {
                "sm" -> 18f
                "lg" -> 30f
                else -> 24f
            }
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

    // ── FULL ANDROID TV REMOTE D-PAD HANDLING ──
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            val code = event.keyCode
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
                when {
                    menuOpen -> {
                        openMenu.value = PlayerMenu.NONE
                        showChromeAutoHide()
                        return true
                    }
                    chromeVisible.value && !resumeOpen && hudState.value.error == null -> {
                        chromeVisible.value = false
                        return true
                    }
                    else -> {
                        finishCleanly()
                        return true
                    }
                }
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
                seekRelative(-15_000L)
                return true
            }
            if (code == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD) {
                seekRelative(15_000L)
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
                        seekRelative(-15_000L)
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> {
                        seekRelative(15_000L)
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
        exoPlayer.pause()
    }

    override fun onDestroy() {
        super.onDestroy()
        app.playerClosed()
        app.appScope.launch { app.api.prefetchStop() }
        afr.restore()
        leveler.release()
        exoPlayer.release()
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
    }
}
