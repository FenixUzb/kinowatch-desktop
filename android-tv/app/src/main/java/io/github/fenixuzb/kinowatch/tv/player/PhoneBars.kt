package io.github.fenixuzb.kinowatch.tv.player

import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.rounded.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import io.github.fenixuzb.kinowatch.tv.data.SkipSegment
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
internal fun TouchSeekBar(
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
            Box(Modifier.fillMaxHeight().fillMaxWidth(played).background(Color.White))
        }
        Box(Modifier.offset(x = (full - 16.dp) * played).size(16.dp).clip(CircleShape).background(Color.White))
    }
}
