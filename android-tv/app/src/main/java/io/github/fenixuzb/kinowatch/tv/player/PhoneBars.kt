package io.github.fenixuzb.kinowatch.tv.player

import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.FormatListBulleted
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fenixuzb.kinowatch.tv.data.SkipSegment
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlin.math.max

/** What only fingers do in the player. */
class TouchActions(
    val onTap: () -> Unit,
    /** A double tap on the left (-1) or right (1) half. */
    val onJump: (Int) -> Unit,
    val onScrubTo: (Long) -> Unit,
    val onScrubEnd: (seek: Boolean) -> Unit,
    val onRotate: () -> Unit,
)

@Composable
fun isPortrait() = LocalConfiguration.current.orientation == Configuration.ORIENTATION_PORTRAIT

@Composable
internal fun BoxScope.PhoneBars(
    state: PlayerHudState,
    touch: TouchActions,
    onBack: () -> Unit,
    onTogglePlay: () -> Unit,
    onPrevEpisode: () -> Unit,
    onNextEpisode: () -> Unit,
    onOpenMenu: (PlayerMenu) -> Unit,
    onCycleLeveler: () -> Unit,
    scrubPicture: (@Composable () -> Unit)?,
) {
    val shownMs = state.scrubMs ?: state.positionMs
    val sides = Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))

    Row(
        Modifier
            .align(Alignment.TopCenter)
            .fillMaxWidth()
            .background(Brush.verticalGradient(listOf(Color(0xCC000000), Color.Transparent)))
            .then(sides)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
            .padding(start = 6.dp, end = 6.dp, top = 6.dp, bottom = 28.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TouchKey(Icons.AutoMirrored.Rounded.ArrowBack, "Назад", onBack)
        Column(Modifier.weight(1f).padding(horizontal = 6.dp)) {
            Text(state.title, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val line = listOf(state.kicker, state.subtitle).filter { it.isNotBlank() }.joinToString(" · ")
            if (line.isNotBlank()) {
                Text(line, color = Color(0xCCFFFFFF), fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (state.incognito) Icon(Icons.Rounded.VisibilityOff, "Инкогнито", tint = KwColors.Warning, modifier = Modifier.size(20.dp))
        TouchKey(Icons.Rounded.ScreenRotation, "Повернуть экран", touch.onRotate)
    }

    // While a finger drags the bar, the picture above it needs the room.
    if (state.scrubMs == null) {
        Row(
            Modifier.align(Alignment.Center),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val series = state.episodes.size > 1
            if (series) TouchKey(Icons.Rounded.SkipPrevious, "Предыдущая серия", onPrevEpisode, enabled = state.hasPrev, size = 52)
            TouchKey(Icons.Rounded.Replay10, "Назад на 10 секунд", { touch.onJump(-1) }, size = 56)
            if (state.isBuffering) {
                Spacer(Modifier.size(72.dp)) // the spinner turns here
            } else {
                Box(
                    Modifier.size(72.dp).clip(CircleShape).background(Color(0x99101820)).clickable(onClick = onTogglePlay),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        if (state.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                        contentDescription = if (state.isPlaying) "Пауза" else "Воспроизвести",
                        tint = Color.White,
                        modifier = Modifier.size(42.dp),
                    )
                }
            }
            TouchKey(Icons.Rounded.Forward10, "Вперёд на 10 секунд", { touch.onJump(1) }, size = 56)
            if (series) TouchKey(Icons.Rounded.SkipNext, "Следующая серия", onNextEpisode, enabled = state.hasNext, size = 52)
        }
    }

    Column(
        Modifier
            .align(Alignment.BottomCenter)
            .fillMaxWidth()
            .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xE6000000))))
            .then(sides)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))
            .padding(start = 16.dp, end = 16.dp, top = 28.dp, bottom = 10.dp),
    ) {
        state.scrubMs?.let { ScrubTip(it, state.durationMs, state.scrubFrame, scrubPicture) }
        if (state.durationMs > 0) {
            TouchSeekBar(shownMs, state.durationMs, state.bufferedMs, state.introSeg, state.creditsSeg, touch)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(formatMs(shownMs), color = Color.White, fontSize = 12.5.sp)
                Text(state.loadedText, color = Color(0x99FFFFFF), fontSize = 12.sp)
                Text("-${formatMs(max(0L, state.durationMs - shownMs))}", color = Color.White, fontSize = 12.5.sp)
            }
        }
        Row(
            Modifier.fillMaxWidth().padding(top = 4.dp).horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (state.episodes.size > 1) {
                Chip("Серии", Icons.AutoMirrored.Rounded.FormatListBulleted) { onOpenMenu(PlayerMenu.EPISODES) }
            }
            if (state.audioOptions.isNotEmpty()) {
                Chip(state.audioChip, Icons.AutoMirrored.Rounded.VolumeUp) { onOpenMenu(PlayerMenu.AUDIO) }
            }
            if (state.subOptions.isNotEmpty()) {
                Chip(state.subCode ?: "Субтитры", Icons.Rounded.Subtitles, state.subCode != null) { onOpenMenu(PlayerMenu.SUBS) }
            }
            Chip(state.videoChip, Icons.Rounded.HighQuality) { onOpenMenu(PlayerMenu.QUALITY) }
            Chip(formatSpeed(state.speed), Icons.Rounded.Speed, kotlin.math.abs(state.speed - 1f) > 0.01f) { onOpenMenu(PlayerMenu.SPEED) }
            Chip("Масштаб", Icons.Rounded.AspectRatio, state.zoomMode != 0) { onOpenMenu(PlayerMenu.ZOOM) }
            Chip("Ровный звук", Icons.Rounded.Bedtime, state.levelerMode != "off", onCycleLeveler)
        }
    }
}

@Composable
private fun TouchKey(icon: ImageVector, label: String, onClick: () -> Unit, enabled: Boolean = true, size: Int = 48) {
    Box(
        Modifier.size(size.dp).clip(CircleShape).clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = label, tint = if (enabled) Color.White else Color(0x44FFFFFF), modifier = Modifier.size((size * 0.58f).dp))
    }
}

@Composable
private fun Chip(label: String, icon: ImageVector, accent: Boolean = false, onClick: () -> Unit) {
    val tint = if (accent) KwColors.Accent else Color.White
    Row(
        Modifier
            .height(40.dp)
            .widthIn(max = 190.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(Color(0x26FFFFFF))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(18.dp))
        Text(label, color = tint, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun TouchSeekBar(
    positionMs: Long,
    durationMs: Long,
    bufferedMs: Long,
    intro: SkipSegment?,
    credits: SkipSegment?,
    touch: TouchActions,
) {
    val actions by rememberUpdatedState(touch)
    val played = (positionMs.toFloat() / durationMs).coerceIn(0f, 1f)
    val buffered = (bufferedMs.toFloat() / durationMs).coerceIn(played, 1f)
    BoxWithConstraints(
        Modifier
            .fillMaxWidth()
            .height(36.dp) // a finger is wider than the line
            .pointerInput(durationMs) {
                awaitEachGesture {
                    fun at(x: Float) = ((x / size.width).coerceIn(0f, 1f) * durationMs).toLong()
                    val down = awaitFirstDown()
                    down.consume()
                    actions.onScrubTo(at(down.position.x))
                    while (true) {
                        val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id }
                        if (change == null || change.isConsumed) {
                            actions.onScrubEnd(false)
                            break
                        }
                        change.consume()
                        if (!change.pressed) {
                            actions.onScrubEnd(true)
                            break
                        }
                        actions.onScrubTo(at(change.position.x))
                    }
                }
            },
        contentAlignment = Alignment.CenterStart,
    ) {
        val full = maxWidth
        Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(Color(0x40FFFFFF))) {
            Box(Modifier.fillMaxHeight().fillMaxWidth(buffered).background(Color(0x73FFFFFF)))
            listOf(intro to Color(0xDDFFC56B), credits to Color(0xCC7FBCFF)).forEach { (seg, color) ->
                if (seg != null) {
                    val from = (seg.start * 1000 / durationMs).toFloat().coerceIn(0f, 1f)
                    val to = (seg.end * 1000 / durationMs).toFloat().coerceIn(from, 1f)
                    Box(Modifier.offset(x = full * from).width(full * max(0.006f, to - from)).fillMaxHeight().background(color))
                }
            }
            Box(Modifier.fillMaxHeight().fillMaxWidth(played).background(KwColors.Accent))
        }
        Box(Modifier.offset(x = (full - 16.dp) * played).size(16.dp).clip(CircleShape).background(Color.White))
    }
}
