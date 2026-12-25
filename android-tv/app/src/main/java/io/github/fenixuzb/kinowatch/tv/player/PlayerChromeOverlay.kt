package io.github.fenixuzb.kinowatch.tv.player

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.FormatListBulleted
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fenixuzb.kinowatch.tv.data.DiscoverEpisode
import io.github.fenixuzb.kinowatch.tv.data.DiscoverItem
import io.github.fenixuzb.kinowatch.tv.data.SkipSegment
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt

enum class PlayerMenu {
    NONE, QUALITY, AUDIO, SUBS, SPEED, ZOOM, EPISODES
}

data class TrackOption(
    val id: String,
    val label: String,
    val meta: String = "",
    val selected: Boolean = false,
    val groupIndex: Int = -1,
    val trackIndex: Int = -1,
    val badge: String = "",
)

data class PlayerHudState(
    val title: String = "",
    val kicker: String = "",
    val subtitle: String = "",
    val isPlaying: Boolean = false,
    val isBuffering: Boolean = true,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    val bufferedMs: Long = 0L, // held by the player or read ahead
    val loadedText: String = "",
    val clockText: String = "",
    val endsAtText: String = "",
    val statsLine1: String = "",
    val statsLine2: String = "",
    val statsMode: String = "bar",
    val speed: Float = 1.0f,
    val levelerMode: String = "off",
    val zoomMode: Int = 0,
    val videoChip: String = "Авто",
    val audioChip: String = "Аудио",
    val subCode: String? = null,
    val subSize: String = "md",
    val incognito: Boolean = false,
    val hasPrev: Boolean = false,
    val hasNext: Boolean = false,
    val episodes: List<DiscoverEpisode> = emptyList(),
    val currentSeason: Int = 0,
    val currentEpisode: Int = 0,
    val nextEpisode: DiscoverEpisode? = null,
    val nextTitle: DiscoverItem? = null, // the next part of the series, after the last episode or the film
    val introSeg: SkipSegment? = null,
    val creditsSeg: SkipSegment? = null,
    val showSkipIntro: Boolean = false,
    val showSkipNote: Boolean = false,
    val showNextCard: Boolean = false,
    val stopAfter: Int = 0,
    val askResumeSec: Int = 0,
    val centerOsd: String? = null,
    val scrubMs: Long? = null, // where the viewer is about to seek
    val scrubFrame: Boolean = false, // its picture is there
    val together: Int = 0, // people in the shared room
    val error: String? = null,
    val videoOptions: List<TrackOption> = emptyList(),
    val audioOptions: List<TrackOption> = emptyList(),
    val subOptions: List<TrackOption> = emptyList(),
)

val ZOOM_MODE_NAMES = listOf(
    "Оптимальный" to "Исходные пропорции без обрезки",
    "Заполнить экран" to "Убрать чёрные полосы (Кроп)",
    "По ширине" to "Вписать по ширине 4K экрана",
    "По высоте" to "Вписать по высоте экрана",
    "Растянуть" to "Точно по границам 16:9",
)

val PLAYBACK_SPEEDS = listOf(0.25f, 0.5f, 0.75f, 1.0f, 1.25f, 1.5f, 1.75f, 2.0f)

@Composable
fun PlayerChromeOverlay(
    state: PlayerHudState,
    chromeVisible: Boolean,
    openMenu: PlayerMenu,
    playFocusRequester: FocusRequester,
    nextFocusRequester: FocusRequester,
    onRetry: () -> Unit,
    onCycleStopAfter: () -> Unit,
    onInteract: () -> Unit,
    onBack: () -> Unit,
    onTogglePlay: () -> Unit,
    onSeekBy: (Long) -> Unit,
    onPrevEpisode: () -> Unit,
    onNextEpisode: () -> Unit,
    onSelectEpisode: (DiscoverEpisode) -> Unit,
    onOpenMenu: (PlayerMenu) -> Unit,
    onSelectQuality: (TrackOption?) -> Unit,
    onSelectAudio: (TrackOption) -> Unit,
    onSelectSub: (TrackOption?) -> Unit,
    onSelectSubSize: (String) -> Unit,
    onSelectSpeed: (Float) -> Unit,
    onSelectZoom: (Int) -> Unit,
    onCycleLeveler: () -> Unit,
    onCycleStatsMode: () -> Unit,
    onSkipIntro: () -> Unit,
    onCancelNext: () -> Unit,
    onResumeChoice: (Boolean) -> Unit,
    scrubPicture: (@Composable () -> Unit)?,
    touch: TouchActions,
) {
    val shownMs = state.scrubMs ?: state.positionMs
    val portrait = PHONE && isPortrait()
    // A phone on its side shows the TV's controls, shrunk to its width.
    val barScale = if (PHONE && !portrait) (LocalConfiguration.current.screenWidthDp / 960f).coerceIn(0.8f, 1f) else 1f
    // Where the cards of the lower right corner stand.
    val cornerEnd = if (PHONE) 16.dp else 52.dp
    val cornerBottom = when {
        portrait -> if (chromeVisible) 260.dp else 32.dp
        PHONE -> if (chromeVisible) 168.dp * barScale else 32.dp
        else -> if (chromeVisible) 168.dp else 44.dp
    }
    Box(modifier = Modifier.fillMaxSize()) {
        if (PHONE) {
            val now by rememberUpdatedState(touch)
            Box(
                Modifier.fillMaxSize().pointerInput(Unit) {
                    detectTapGestures(
                        onTap = { now.onTap() },
                        onDoubleTap = { now.onJump(if (it.x < size.width / 2) -1 else 1) },
                    )
                },
            )
        }

        // Loading spinner
        if (state.isBuffering && state.error == null && state.askResumeSec == 0) {
            CircularProgressIndicator(
                color = KwColors.Accent,
                strokeWidth = 3.5.dp,
                modifier = Modifier.align(Alignment.Center).size(52.dp),
            )
        }

        // Floating Stats Pill when controls hidden and statsMode == "always"
        if (!chromeVisible && state.statsMode == "always" && state.statsLine1.isNotBlank() && state.error == null) {
            Column(
                horizontalAlignment = Alignment.End,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .then(if (PHONE) Modifier.safeDrawingPadding().padding(16.dp) else Modifier.padding(top = 28.dp, end = 48.dp))
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color(0x990B0C0F))
                    .border(1.dp, KwColors.Hairline, RoundedCornerShape(12.dp))
                    .padding(horizontal = 14.dp, vertical = 9.dp),
            ) {
                Text(state.statsLine1, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                if (state.statsLine2.isNotBlank()) {
                    Text(state.statsLine2, color = Color(0xB8FFFFFF), fontSize = 11.sp)
                }
            }
        }

        // Center OSD capsule (seek ±15s, zoom, DSP, speed)
        if (!state.centerOsd.isNullOrBlank()) {
            Box(
                modifier = Modifier
                    .align(Alignment.Center)
                    .clip(RoundedCornerShape(16.dp))
                    .background(Color(0xCC0B0C0F))
                    .border(1.dp, Color(0x33FFFFFF), RoundedCornerShape(16.dp))
                    .padding(horizontal = 24.dp, vertical = 14.dp),
            ) {
                Text(
                    text = state.centerOsd,
                    color = Color.White,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }

        // Skip button: bright while the control bar is hidden.
        if (state.showSkipIntro && state.error == null && state.askResumeSec == 0 && !state.showNextCard) {
            val lit = !chromeVisible && openMenu == PlayerMenu.NONE
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .then(if (PHONE) Modifier.safeDrawingPadding() else Modifier)
                    .padding(end = cornerEnd, bottom = cornerBottom)
                    .clip(RoundedCornerShape(999.dp))
                    .background(if (lit) Color(0xFFF1F3F6) else Color(0xCC121317))
                    .border(
                        1.dp,
                        if (lit) Color.Transparent else Color(0x55FFFFFF),
                        RoundedCornerShape(999.dp),
                    )
                    .clickable(onClick = onSkipIntro)
                    .padding(horizontal = 20.dp, vertical = 11.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.SkipNext,
                    contentDescription = null,
                    tint = if (lit) Color(0xFF101114) else Color.White,
                    modifier = Modifier.size(20.dp),
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "Пропустить заставку",
                    color = if (lit) Color(0xFF101114) else Color.White,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }

        // Short notice that the intro was skipped.
        if (state.showSkipNote && !state.showSkipIntro) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .then(if (PHONE) Modifier.safeDrawingPadding() else Modifier)
                    .padding(end = cornerEnd, bottom = cornerBottom)
                    .clip(RoundedCornerShape(999.dp))
                    .background(Color(0xCC121317))
                    .border(1.dp, Color(0x44FFFFFF), RoundedCornerShape(999.dp))
                    .padding(horizontal = 18.dp, vertical = 10.dp),
            ) {
                Icon(Icons.Rounded.SkipNext, contentDescription = null, tint = KwColors.Accent, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Заставка пропущена", color = Color(0xE8FFFFFF), fontSize = 14.sp, fontWeight = FontWeight.Medium)
            }
        }

        // Next Episode Countdown Card near end credits
        if (state.showNextCard && (state.nextEpisode != null || state.nextTitle != null) && state.error == null) {
            val ep = state.nextEpisode
            // With the bar hidden the card takes the focus, so OK means "watch".
            LaunchedEffect(chromeVisible) {
                if (!chromeVisible) runCatching { nextFocusRequester.requestFocus() }
            }
            val remSec = max(1, ((state.durationMs - state.positionMs) / 1000L).toInt())
            Column(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .then(if (PHONE) Modifier.safeDrawingPadding() else Modifier)
                    .padding(end = cornerEnd, bottom = cornerBottom)
                    .width(340.dp)
                    .clip(RoundedCornerShape(20.dp))
                    .background(KwColors.PanelDeep)
                    .border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(20.dp))
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(if (ep != null) "Следующая серия через ${remSec}с" else "Следующая часть", color = KwColors.TextSecondary, fontSize = 12.sp)
                    Text(if (ep != null) "S${ep.season}E${ep.episode}" else "${state.nextTitle?.year ?: ""}", color = KwColors.Accent, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
                Text(
                    text = if (ep != null) ep.title.ifBlank { "Серия ${ep.episode}" } else state.nextTitle?.title.orEmpty(),
                    color = Color.White,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TvActionButton(
                        "Смотреть",
                        icon = Icons.Rounded.PlayArrow,
                        primary = true,
                        modifier = Modifier.focusRequester(nextFocusRequester),
                        onClick = onNextEpisode,
                    )
                    TvActionButton("Отмена", onClick = onCancelNext)
                }
            }
        }

        // ── Top and bottom control bars ──
        AnimatedVisibility(
            visible = chromeVisible && state.error == null && state.askResumeSec == 0,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier.fillMaxSize(),
        ) {
            val density = LocalDensity.current
            val edge = if (portrait) 14.dp else 52.dp
            // Away from a camera cutout and the system bars.
            val sides = if (PHONE) Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal)) else Modifier
            val above = if (PHONE) Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top)) else Modifier
            val below = if (PHONE) Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom)) else Modifier
            // A finger skips at once; the remote moves a mark along the bar.
            val skip: (Int) -> Unit = { dir -> if (PHONE) touch.onJump(dir) else onSeekBy(dir * 15_000L) }
            CompositionLocalProvider(LocalDensity provides Density(density.density * barScale, density.fontScale)) {
            Box(modifier = Modifier.fillMaxSize()) {
                // TOP BAR (kw_player_top)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .align(Alignment.TopCenter)
                        .background(
                            Brush.verticalGradient(
                                0.0f to Color(0xE6000000),
                                0.55f to Color(0x99000000),
                                1.0f to Color.Transparent,
                            ),
                        )
                        .then(sides)
                        .then(above)
                        .padding(start = edge, end = edge, top = if (PHONE) 14.dp else 28.dp, bottom = if (portrait) 24.dp else 52.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.Top,
                ) {
                    // Left: Back button + Kicker + Bold Uppercase Title + Subtitle
                    Row(
                        modifier = Modifier.weight(1f).padding(end = if (portrait) 8.dp else 24.dp),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(if (portrait) 10.dp else 16.dp),
                    ) {
                        PlayerRoundKey(
                            icon = Icons.AutoMirrored.Rounded.ArrowBack,
                            sizeDp = 46,
                            roundedRect = true,
                            onClick = onBack,
                            onFocused = onInteract,
                        )
                        Column(modifier = Modifier.weight(1f).padding(top = 2.dp)) {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (state.kicker.isNotBlank()) {
                                    Text(
                                        text = state.kicker.uppercase(),
                                        color = Color(0xE6FFFFFF),
                                        fontSize = 11.5.sp,
                                        fontWeight = FontWeight.Bold,
                                        letterSpacing = 2.2.sp,
                                    )
                                }
                                if (state.incognito) {
                                    Text(
                                        text = "ИНКОГНИТО",
                                        color = KwColors.Warning,
                                        fontSize = 10.5.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                }
                            }
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = state.title.uppercase(),
                                color = Color.White,
                                fontSize = if (portrait) 20.sp else 32.sp,
                                fontWeight = FontWeight.ExtraBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (state.subtitle.isNotBlank()) {
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    text = state.subtitle,
                                    color = Color(0xDDFFFFFF),
                                    fontSize = 14.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }

                    // Right (kw_box): Borderless stats | hairline divider | Clock + Ends At
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(top = 6.dp),
                    ) {
                        if (!portrait && state.statsMode != "off" && state.statsLine1.isNotBlank()) {
                            Column(
                                horizontalAlignment = Alignment.End,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable(onClick = onCycleStatsMode)
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                            ) {
                                Text(state.statsLine1, color = Color(0xEEFFFFFF), fontSize = 12.sp, fontWeight = FontWeight.Medium)
                                if (state.statsLine2.isNotBlank()) {
                                    Text(state.statsLine2, color = Color(0xB3FFFFFF), fontSize = 11.sp)
                                }
                            }
                            Box(
                                modifier = Modifier
                                    .padding(horizontal = 16.dp)
                                    .width(1.dp)
                                    .height(38.dp)
                                    .background(Color(0x38FFFFFF)),
                            )
                        }
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(
                                text = state.clockText,
                                color = Color.White,
                                fontSize = 21.sp,
                                fontWeight = FontWeight.Bold,
                                letterSpacing = 0.6.sp,
                            )
                            if (!portrait && state.endsAtText.isNotBlank()) {
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    text = state.endsAtText,
                                    color = Color(0xC8FFFFFF),
                                    fontSize = 11.5.sp,
                                )
                            }
                            if (state.together > 1) {
                                Spacer(Modifier.height(4.dp))
                                Text("Вместе · ${state.together}", color = KwColors.AccentBright, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                        if (PHONE) {
                            Spacer(Modifier.width(10.dp))
                            PlayerRoundKey(icon = Icons.Rounded.ScreenRotation, onClick = touch.onRotate, onFocused = onInteract)
                        }
                    }
                }

                // BOTTOM BAR (kw_player_bottom + DefaultTimeBar + 3-section kw_row)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .align(Alignment.BottomCenter)
                        .background(
                            Brush.verticalGradient(
                                0.0f to Color.Transparent,
                                0.45f to Color(0xA6000000),
                                1.0f to Color(0xF2000000),
                            ),
                        )
                        .then(sides)
                        .then(below)
                        .padding(start = edge, end = edge, top = if (portrait) 28.dp else 64.dp, bottom = if (PHONE) 14.dp else 26.dp),
                ) {
                    state.scrubMs?.let { ScrubTip(it, state.durationMs, state.scrubFrame, scrubPicture) }
                    // 1. Clean White Cinema Seek Bar (D-Pad ←/→ scrubs ±15s!)
                    if (PHONE) {
                        if (state.durationMs > 0) {
                            TouchSeekBar(shownMs, state.durationMs, state.bufferedMs, state.introSeg, state.creditsSeg, touch)
                        }
                    } else {
                        TvSeekBar(
                            positionMs = shownMs,
                            durationMs = state.durationMs,
                            bufferedMs = state.bufferedMs,
                            introSeg = state.introSeg,
                            creditsSeg = state.creditsSeg,
                            onSeekBy = onSeekBy,
                            onFocused = onInteract,
                        )
                    }

                    Spacer(Modifier.height(6.dp))

                    // 2. Timecodes (elapsed left, -remaining right)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = formatMs(shownMs),
                            color = Color(0xE6FFFFFF),
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.Medium,
                        )
                        Text(state.loadedText, color = Color(0x99FFFFFF), fontSize = 12.5.sp)
                        val rem = max(0L, state.durationMs - shownMs)
                        Text(
                            text = if (state.durationMs > 0) "-${formatMs(rem)}" else "",
                            color = Color(0xE6FFFFFF),
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }

                    Spacer(Modifier.height(14.dp))

                    // 3. Zoom and sound to the left, transport dead centre, tracks to the right.
                    val leftKeys: @Composable () -> Unit = {
                        PlayerRoundKey(
                            icon = Icons.Rounded.AspectRatio,
                            accent = state.zoomMode != 0,
                            onClick = { onOpenMenu(PlayerMenu.ZOOM) },
                            onFocused = onInteract,
                        )
                        PlayerSep()
                        if (state.episodes.size > 1) {
                            PlayerTextChip(
                                label = "Серии",
                                icon = Icons.AutoMirrored.Rounded.FormatListBulleted,
                                onClick = { onOpenMenu(PlayerMenu.EPISODES) },
                                onFocused = onInteract,
                            )
                            PlayerSep()
                        }
                        PlayerTextChip(
                            label = formatSpeed(state.speed),
                            accent = kotlin.math.abs(state.speed - 1f) > 0.01f,
                            onClick = { onOpenMenu(PlayerMenu.SPEED) },
                            onFocused = onInteract,
                        )
                        PlayerSep()
                        PlayerRoundKey(
                            icon = if (state.levelerMode == "strong") Icons.Rounded.DarkMode else Icons.Rounded.Bedtime,
                            accent = state.levelerMode != "off",
                            onClick = onCycleLeveler,
                            onFocused = onInteract,
                        )
                    }
                    val transport: @Composable () -> Unit = {
                        if (state.episodes.size > 1) {
                            PlayerRoundKey(
                                icon = Icons.Rounded.SkipPrevious,
                                enabled = state.hasPrev,
                                onClick = onPrevEpisode,
                                onFocused = onInteract,
                            )
                        }
                        PlayerRoundKey(
                            icon = Icons.Rounded.FastRewind,
                            onClick = { skip(-1) },
                            onFocused = onInteract,
                        )
                        PlayerPlayButton(
                            isPlaying = state.isPlaying,
                            modifier = Modifier.focusRequester(playFocusRequester),
                            onClick = onTogglePlay,
                            onFocused = onInteract,
                        )
                        PlayerRoundKey(
                            icon = Icons.Rounded.FastForward,
                            onClick = { skip(1) },
                            onFocused = onInteract,
                        )
                        if (state.episodes.size > 1) {
                            PlayerRoundKey(
                                icon = Icons.Rounded.SkipNext,
                                enabled = state.hasNext,
                                onClick = onNextEpisode,
                                onFocused = onInteract,
                            )
                        }
                    }
                    val trackKeys: @Composable () -> Unit = {
                        if (!portrait) PlayerSep()
                        PlayerTextChip(
                            label = state.videoChip,
                            onClick = { onOpenMenu(PlayerMenu.QUALITY) },
                            onFocused = onInteract,
                        )
                        if (state.audioOptions.isNotEmpty()) {
                            PlayerSep()
                            PlayerTextChip(
                                label = state.audioChip,
                                icon = Icons.AutoMirrored.Rounded.VolumeUp,
                                maxWidthDp = if (PHONE) 120 else 170,
                                onClick = { onOpenMenu(PlayerMenu.AUDIO) },
                                onFocused = onInteract,
                            )
                        }
                        if (state.subOptions.isNotEmpty()) {
                            PlayerSep()
                            PlayerSubBadgeChip(
                                code = state.subCode ?: "CC",
                                active = state.subCode != null,
                                onClick = { onOpenMenu(PlayerMenu.SUBS) },
                                onFocused = onInteract,
                            )
                        }
                    }
                    val line = Alignment.CenterVertically
                    val gap = Arrangement.spacedBy(if (PHONE) 6.dp else 12.dp)
                    if (portrait) {
                        // Too narrow for one line: transport above, the rest below.
                        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                            Row(verticalAlignment = line, horizontalArrangement = gap) { transport() }
                            Spacer(Modifier.height(8.dp))
                            FlowRow(horizontalArrangement = Arrangement.Center) {
                                Row(verticalAlignment = line) { leftKeys() }
                                Row(verticalAlignment = line) { trackKeys() }
                            }
                        }
                    } else {
                        Box(modifier = Modifier.fillMaxWidth()) {
                            Row(Modifier.align(Alignment.CenterStart), verticalAlignment = line) { leftKeys() }
                            Row(Modifier.align(Alignment.Center), verticalAlignment = line, horizontalArrangement = gap) { transport() }
                            Row(Modifier.align(Alignment.CenterEnd), verticalAlignment = line) { trackKeys() }
                        }
                    }
                }
            }
            }
        }

        // ── RESUME PROMPT MODAL ──
        if (state.askResumeSec > 10 && state.error == null) {
            val resumeFocus = remember { FocusRequester() }
            LaunchedEffect(state.askResumeSec) { runCatching { resumeFocus.requestFocus() } }
            Box(
                modifier = Modifier.fillMaxSize().background(Color(0xC8000000)),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier
                        .padding(if (PHONE) 16.dp else 0.dp)
                        .width(460.dp)
                        .clip(RoundedCornerShape(24.dp))
                        .background(KwColors.PanelDeep)
                        .border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(24.dp))
                        .padding(if (PHONE) 20.dp else 30.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Text("Продолжить просмотр?", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    Text(
                        text = "Вы остановились на ${formatMs(state.askResumeSec * 1000L)}",
                        color = KwColors.TextSecondary,
                        fontSize = 15.sp,
                    )
                    Spacer(Modifier.height(6.dp))
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterHorizontally),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        TvActionButton(
                            text = "Продолжить с ${formatMs(state.askResumeSec * 1000L)}",
                            icon = Icons.Rounded.PlayArrow,
                            primary = true,
                            modifier = Modifier.focusRequester(resumeFocus),
                            onClick = { onResumeChoice(true) },
                        )
                        TvActionButton(
                            text = "Сначала",
                            icon = Icons.Rounded.Replay,
                            onClick = { onResumeChoice(false) },
                        )
                    }
                }
            }
        }

        // ── ERROR OVERLAY ──
        if (!state.error.isNullOrBlank()) {
            Box(
                modifier = Modifier.fillMaxSize().background(Color(0xDD000000)),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.widthIn(max = 520.dp).padding(32.dp),
                    verticalArrangement = Arrangement.spacedBy(18.dp),
                ) {
                    Text(state.error, color = KwColors.Error, fontSize = 17.sp)
                    val retryFocus = remember { FocusRequester() }
                    LaunchedEffect(Unit) { runCatching { retryFocus.requestFocus() } }
                    Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                        TvActionButton(
                            "Повторить",
                            icon = Icons.Rounded.Replay,
                            primary = true,
                            modifier = Modifier.focusRequester(retryFocus),
                            onClick = onRetry,
                        )
                        TvActionButton("Назад", icon = Icons.AutoMirrored.Rounded.ArrowBack, onClick = onBack)
                    }
                }
            }
        }

        // ── Selection dialogs, usable with the D-pad ──
        if (openMenu != PlayerMenu.NONE) {
            PlayerMenuModal(
                menu = openMenu,
                state = state,
                onDismiss = { onOpenMenu(PlayerMenu.NONE) },
                onSelectQuality = { onSelectQuality(it); onOpenMenu(PlayerMenu.NONE) },
                onSelectAudio = { onSelectAudio(it); onOpenMenu(PlayerMenu.NONE) },
                onSelectSub = { onSelectSub(it); onOpenMenu(PlayerMenu.NONE) },
                onSelectSubSize = onSelectSubSize,
                onSelectSpeed = { onSelectSpeed(it); onOpenMenu(PlayerMenu.NONE) },
                onSelectZoom = { onSelectZoom(it); onOpenMenu(PlayerMenu.NONE) },
                onSelectEpisode = { onSelectEpisode(it); onOpenMenu(PlayerMenu.NONE) },
                onCycleStopAfter = onCycleStopAfter,
            )
        }
    }
}

/** The time and the picture above the point the viewer is about to seek to. */
@Composable
internal fun ScrubTip(ms: Long, durationMs: Long, ready: Boolean, picture: (@Composable () -> Unit)?) {
    val at = if (durationMs > 0) (ms.toFloat() / durationMs).coerceIn(0f, 1f) else 0f
    val width = if (picture != null) 232.dp else 84.dp
    BoxWithConstraints(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
        Column(
            modifier = Modifier
                .offset(x = (maxWidth * at - width / 2).coerceIn(0.dp, maxWidth - width))
                .width(width)
                .clip(RoundedCornerShape(12.dp))
                .background(Color(0xF0141519))
                .padding(4.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (picture != null) {
                Box(
                    modifier = Modifier.fillMaxWidth().height(126.dp).clip(RoundedCornerShape(9.dp)).background(Color.Black),
                    contentAlignment = Alignment.Center,
                ) {
                    picture()
                    // Until the first picture is decoded.
                    if (!ready) Box(Modifier.fillMaxSize().background(Color(0xFF17191D)))
                }
            }
            Text(formatMs(ms), color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(vertical = 3.dp))
        }
    }
}

@Composable
private fun TvSeekBar(
    positionMs: Long,
    durationMs: Long,
    bufferedMs: Long,
    introSeg: SkipSegment?,
    creditsSeg: SkipSegment?,
    onSeekBy: (Long) -> Unit,
    onFocused: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    val played = if (durationMs > 0) (positionMs.toFloat() / durationMs.toFloat()).coerceIn(0f, 1f) else 0f
    val buffered = if (durationMs > 0) (bufferedMs.toFloat() / durationMs.toFloat()).coerceIn(played, 1f) else 0f

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(24.dp)
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) onFocused()
            }
            .onPreviewKeyEvent { ev ->
                if (ev.type == KeyEventType.KeyDown) {
                    when (ev.key) {
                        Key.DirectionLeft -> { onSeekBy(-15_000L); true }
                        Key.DirectionRight -> { onSeekBy(15_000L); true }
                        else -> false
                    }
                } else false
            }
            .focusable(),
        contentAlignment = Alignment.CenterStart,
    ) {
        val barH = if (focused) 6.dp else 3.5.dp
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(barH)
                .clip(RoundedCornerShape(999.dp))
                .background(Color(0x38FFFFFF)),
        ) {
            // Already on the device
            Box(
                modifier = Modifier
                    .fillMaxHeight()
                    .fillMaxWidth(buffered)
                    .background(Color(0x73FFFFFF)),
            )
            // 4-DB Skip markers
            if (durationMs > 0) {
                val durSec = durationMs / 1000.0
                listOfNotNull(
                    introSeg?.let { it to Color(0xDDFFC56B) },
                    creditsSeg?.let { it to Color(0xCC7FBCFF) },
                ).forEach { (seg, color) ->
                    val startFrac = (seg.start / durSec).toFloat().coerceIn(0f, 1f)
                    val endFrac = (seg.end / durSec).toFloat().coerceIn(startFrac, 1f)
                    BoxWithConstraints(Modifier.fillMaxSize()) {
                        Box(
                            modifier = Modifier
                                .offset(x = maxWidth * startFrac)
                                .width(maxWidth * max(0.006f, endFrac - startFrac))
                                .fillMaxHeight()
                                .background(color),
                        )
                    }
                }
            }
            // Played white bar (#f2ffffff)
            Box(
                modifier = Modifier
                    .fillMaxHeight()
                    .fillMaxWidth(played)
                    .background(if (focused) KwColors.AccentBright else Color(0xF2FFFFFF)),
            )
        }

        // Pure white scrubber thumb
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val thumbSize = if (focused) 16.dp else 12.dp
            val xOff = (maxWidth - thumbSize) * played
            Box(
                modifier = Modifier
                    .offset(x = xOff)
                    .size(thumbSize)
                    .clip(CircleShape)
                    .background(Color.White)
                    .then(if (focused) Modifier.border(2.dp, KwColors.Accent, CircleShape) else Modifier),
            )
        }
    }
}

@Composable
private fun PlayerPlayButton(
    isPlaying: Boolean,
    onClick: () -> Unit,
    onFocused: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var focused by remember { mutableStateOf(false) }
    Box(
        modifier = modifier
            .size(62.dp)
            .clip(CircleShape)
            .background(if (focused) Color(0x59FFFFFF) else Color(0x66121317))
            .border(
                width = if (focused) 3.dp else 2.dp,
                color = if (focused) Color(0xFFFFFFFF) else Color(0xB3FFFFFF),
                shape = CircleShape,
            )
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) onFocused()
            }
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
            contentDescription = if (isPlaying) "Пауза" else "Воспроизвести",
            tint = Color.White,
            modifier = Modifier.size(30.dp),
        )
    }
}

@Composable
private fun PlayerRoundKey(
    icon: ImageVector,
    onClick: () -> Unit,
    onFocused: () -> Unit,
    sizeDp: Int = 44,
    accent: Boolean = false,
    enabled: Boolean = true,
    roundedRect: Boolean = false,
) {
    var focused by remember { mutableStateOf(false) }
    val shape = if (roundedRect) RoundedCornerShape(15.dp) else CircleShape
    Box(
        modifier = Modifier
            .size(sizeDp.dp)
            .clip(shape)
            .background(
                when {
                    focused -> Color(0x3DFFFFFF)
                    roundedRect -> Color(0x18FFFFFF)
                    else -> Color.Transparent
                },
            )
            .border(
                width = if (focused) 2.dp else if (roundedRect) 1.dp else 0.dp,
                color = when {
                    focused -> KwColors.Accent
                    roundedRect -> Color(0x28FFFFFF)
                    else -> Color.Transparent
                },
                shape = shape,
            )
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) onFocused()
            }
            .then(if (enabled) Modifier.clickable(onClick = onClick) else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = when {
                !enabled -> Color(0x44FFFFFF)
                accent -> KwColors.Accent
                else -> Color.White
            },
            modifier = Modifier.size(22.dp),
        )
    }
}

@Composable
private fun PlayerTextChip(
    label: String,
    onClick: () -> Unit,
    onFocused: () -> Unit,
    icon: ImageVector? = null,
    accent: Boolean = false,
    maxWidthDp: Int = 150,
) {
    var focused by remember { mutableStateOf(false) }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .height(40.dp)
            .widthIn(max = maxWidthDp.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (focused) Color(0x3DFFFFFF) else Color.Transparent)
            .border(if (focused) 2.dp else 0.dp, if (focused) KwColors.Accent else Color.Transparent, RoundedCornerShape(10.dp))
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) onFocused()
            }
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp),
    ) {
        if (icon != null) {
            Icon(icon, contentDescription = null, tint = if (accent) KwColors.Accent else Color.White, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(7.dp))
        }
        Text(
            text = label,
            color = if (accent) KwColors.Accent else Color.White,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun PlayerSubBadgeChip(
    code: String,
    active: Boolean,
    onClick: () -> Unit,
    onFocused: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    Box(
        modifier = Modifier
            .height(40.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (focused) Color(0x3DFFFFFF) else Color.Transparent)
            .border(if (focused) 2.dp else 0.dp, if (focused) KwColors.Accent else Color.Transparent, RoundedCornerShape(10.dp))
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) onFocused()
            }
            .clickable(onClick = onClick)
            .padding(horizontal = 9.dp),
        contentAlignment = Alignment.Center,
    ) {
        val tint = if (active) KwColors.Accent else Color.White
        Box(
            modifier = Modifier
                .border(1.6.dp, tint, RoundedCornerShape(4.dp))
                .padding(horizontal = 5.dp, vertical = 2.dp),
        ) {
            Text(code, color = tint, fontSize = 10.5.sp, fontWeight = FontWeight.ExtraBold)
        }
    }
}

@Composable
private fun PlayerSep() {
    Box(
        modifier = Modifier
            .padding(horizontal = 7.dp)
            .width(1.dp)
            .height(22.dp)
            .background(Color(0x38FFFFFF)),
    )
}

@Composable
private fun PlayerMenuModal(
    menu: PlayerMenu,
    state: PlayerHudState,
    onDismiss: () -> Unit,
    onSelectQuality: (TrackOption?) -> Unit,
    onSelectAudio: (TrackOption) -> Unit,
    onSelectSub: (TrackOption?) -> Unit,
    onSelectSubSize: (String) -> Unit,
    onSelectSpeed: (Float) -> Unit,
    onSelectZoom: (Int) -> Unit,
    onSelectEpisode: (DiscoverEpisode) -> Unit,
    onCycleStopAfter: () -> Unit,
) {
    val firstFocus = remember(menu) { FocusRequester() }
    val sheet = PHONE && isPortrait()
    val menuInsets = if (sheet) WindowInsetsSides.Bottom else WindowInsetsSides.Vertical + WindowInsetsSides.End
    LaunchedEffect(menu) { runCatching { firstFocus.requestFocus() } }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0x99000000))
            .clickable(onClick = onDismiss),
        contentAlignment = if (sheet) Alignment.BottomCenter else Alignment.CenterEnd,
    ) {
        Column(
            modifier = Modifier
                .then(
                    if (sheet) {
                        Modifier.fillMaxWidth().fillMaxHeight(0.65f).clip(RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp))
                    } else {
                        Modifier.fillMaxHeight().width(400.dp)
                    },
                )
                .background(KwColors.PanelDeep)
                .border(BorderStroke(1.dp, KwColors.HairlineStrong))
                .pointerInput(Unit) { detectTapGestures { } } // a tap beside a row does not close it
                .then(if (PHONE) Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(menuInsets)) else Modifier)
                .padding(horizontal = if (PHONE) 16.dp else 24.dp, vertical = if (PHONE) 18.dp else 26.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            val header = when (menu) {
                PlayerMenu.QUALITY -> "Качество видео (4K / HDR)"
                PlayerMenu.AUDIO -> "Аудиодорожки и озвучка"
                PlayerMenu.SUBS -> "Субтитры"
                PlayerMenu.SPEED -> "Скорость воспроизведения"
                PlayerMenu.ZOOM -> "Формат и масштаб кадра"
                PlayerMenu.EPISODES -> "Серии"
                PlayerMenu.NONE -> ""
            }
            Text(header, color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)

            when (menu) {
                PlayerMenu.QUALITY -> {
                    val autoSelected = state.videoOptions.none { it.selected }
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                        item {
                            MenuRowItem(
                                title = "Авто (максимум 4K)",
                                subtitle = "Адаптивный выбор лучшего битрейта",
                                selected = autoSelected,
                                modifier = Modifier.focusRequester(firstFocus),
                                onClick = { onSelectQuality(null) },
                            )
                        }
                        items(state.videoOptions, key = { it.id }) { opt ->
                            MenuRowItem(
                                title = opt.label,
                                subtitle = opt.meta,
                                badge = opt.badge,
                                selected = opt.selected,
                                onClick = { onSelectQuality(opt) },
                            )
                        }
                    }
                }

                PlayerMenu.AUDIO -> {
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                        items(state.audioOptions.indices.toList(), key = { state.audioOptions[it].id }) { idx ->
                            val opt = state.audioOptions[idx]
                            MenuRowItem(
                                title = opt.label,
                                subtitle = opt.meta,
                                selected = opt.selected,
                                modifier = if (idx == 0) Modifier.focusRequester(firstFocus) else Modifier,
                                onClick = { onSelectAudio(opt) },
                            )
                        }
                    }
                }

                PlayerMenu.SUBS -> {
                    val noneSelected = state.subOptions.none { it.selected }
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                        item {
                            MenuRowItem(
                                title = "Выключены",
                                selected = noneSelected,
                                modifier = Modifier.focusRequester(firstFocus),
                                onClick = { onSelectSub(null) },
                            )
                        }
                        items(state.subOptions, key = { it.id }) { opt ->
                            MenuRowItem(
                                title = opt.label,
                                subtitle = opt.meta,
                                selected = opt.selected,
                                onClick = { onSelectSub(opt) },
                            )
                        }
                    }
                    Text("Размер субтитров", color = KwColors.TextSecondary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("sm" to "Мелкий", "md" to "Средний", "lg" to "Крупный").forEach { (k, lbl) ->
                            TvActionButton(lbl, active = state.subSize == k, onClick = { onSelectSubSize(k) })
                        }
                    }
                }

                PlayerMenu.SPEED -> {
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                        items(PLAYBACK_SPEEDS.indices.toList()) { idx ->
                            val r = PLAYBACK_SPEEDS[idx]
                            val sel = kotlin.math.abs(state.speed - r) < 0.01f
                            MenuRowItem(
                                title = formatSpeed(r),
                                selected = sel,
                                modifier = if (idx == 3) Modifier.focusRequester(firstFocus) else Modifier,
                                onClick = { onSelectSpeed(r) },
                            )
                        }
                    }
                }

                PlayerMenu.ZOOM -> {
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                        items(ZOOM_MODE_NAMES.indices.toList()) { idx ->
                            val (lbl, hint) = ZOOM_MODE_NAMES[idx]
                            MenuRowItem(
                                title = lbl,
                                subtitle = hint,
                                selected = state.zoomMode == idx,
                                modifier = if (idx == 0) Modifier.focusRequester(firstFocus) else Modifier,
                                onClick = { onSelectZoom(idx) },
                            )
                        }
                    }
                }

                PlayerMenu.EPISODES -> {
                    MenuRowItem(
                        title = when (state.stopAfter) {
                            0 -> "Серии идут подряд"
                            1 -> "Стоп после этой серии"
                            else -> "Стоп через ${state.stopAfter} серии"
                        },
                        subtitle = "Нажмите, чтобы изменить",
                        selected = false,
                        onClick = onCycleStopAfter,
                    )
                    val seasons = remember(state.episodes) { state.episodes.map { it.season }.distinct().sorted() }
                    var selSeason by remember { mutableIntStateOf(state.currentSeason.takeIf { it in seasons } ?: seasons.firstOrNull() ?: 1) }
                    if (seasons.size > 1) {
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(seasons, key = { it }) { s ->
                                TvActionButton("С$s", active = selSeason == s, onClick = { selSeason = s })
                            }
                        }
                    }
                    val seaEps = state.episodes.filter { it.season == selSeason }
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                        items(seaEps.indices.toList(), key = { "${seaEps[it].season}_${seaEps[it].episode}" }) { idx ->
                            val ep = seaEps[idx]
                            val active = ep.season == state.currentSeason && ep.episode == state.currentEpisode
                            val cleanTitle = ep.title.trim().takeIf {
                                it.isNotEmpty() && !it.equals("Серия ${ep.episode}", true)
                            }
                            MenuRowItem(
                                title = "Серия ${ep.episode}${if (cleanTitle != null) " · $cleanTitle" else ""}",
                                subtitle = if (ep.watched) "Просмотрено" else "",
                                selected = active,
                                modifier = if (idx == 0) Modifier.focusRequester(firstFocus) else Modifier,
                                onClick = { onSelectEpisode(ep) },
                            )
                        }
                    }
                }

                PlayerMenu.NONE -> Unit
            }
        }
    }
}

@Composable
private fun MenuRowItem(
    title: String,
    subtitle: String = "",
    badge: String = "",
    selected: Boolean = false,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(
                when {
                    focused -> Color(0x88183A66)
                    selected -> Color(0x44183A66)
                    else -> Color(0x0DFFFFFF)
                },
            )
            .border(
                width = if (focused) 2.dp else 1.dp,
                color = when {
                    focused -> KwColors.Accent
                    selected -> KwColors.Accent.copy(alpha = 0.45f)
                    else -> Color.Transparent
                },
                shape = RoundedCornerShape(14.dp),
            )
            .onFocusChanged { focused = it.isFocused }
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 11.dp),
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = title,
                    color = if (selected || focused) Color.White else Color(0xFFE0E7F0),
                    fontSize = 14.sp,
                    fontWeight = if (selected || focused) FontWeight.Bold else FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (badge.isNotBlank()) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(5.dp))
                            .background(Color(0x447FBCFF))
                            .padding(horizontal = 6.dp, vertical = 1.dp),
                    ) {
                        Text(badge, color = KwColors.AccentBright, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold)
                    }
                }
            }
            if (subtitle.isNotBlank()) {
                Spacer(Modifier.height(2.dp))
                Text(subtitle, color = KwColors.TextSecondary, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (selected) {
            Icon(Icons.Rounded.Check, contentDescription = null, tint = KwColors.Accent, modifier = Modifier.size(18.dp))
        }
    }
}

fun formatMs(ms: Long): String {
    val totalSec = (ms / 1000L).coerceAtLeast(0L)
    val h = totalSec / 3600L
    val m = (totalSec % 3600L) / 60L
    val s = totalSec % 60L
    return if (h > 0) String.format(Locale.US, "%d:%02d:%02d", h, m, s)
    else String.format(Locale.US, "%d:%02d", m, s)
}

fun formatSpeed(r: Float): String {
    val rounded = r.roundToInt()
    return if (kotlin.math.abs(r - rounded) < 0.01f) "${rounded}×"
    else "${String.format(Locale.US, "%.2f", r).trimEnd('0').trimEnd('.').replace('.', ',')}×"
}

fun formatEndsAt(remainingMs: Long, speed: Float): String {
    if (remainingMs <= 0L) return ""
    val rate = if (speed > 0.1f) speed else 1f
    val endMs = System.currentTimeMillis() + (remainingMs / rate).toLong()
    val fmt = SimpleDateFormat("HH:mm", Locale.getDefault())
    return "Закончится в ${fmt.format(Date(endMs))}"
}
