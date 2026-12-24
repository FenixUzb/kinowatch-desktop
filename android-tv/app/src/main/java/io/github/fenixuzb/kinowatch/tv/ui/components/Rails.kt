package io.github.fenixuzb.kinowatch.tv.ui.components

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.SingletonImageLoader
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import io.github.fenixuzb.kinowatch.tv.data.DiscoverItem
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import io.github.fenixuzb.kinowatch.tv.ui.EDGE
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * A row of posters driven by the remote. The poster in focus always stands at the
 * left edge; a [wide] row opens it into a picture with a few words below.
 */
class Rail(val key: String, val title: String, val items: List<DiscoverItem>, val wide: Boolean, val ranked: Boolean = false)

private val GAP = 12.dp
private val TITLE = 38.dp
private val WIDE_HEIGHT = 252.dp
private val WIDE_POSTER = 168.dp
private val OPEN = 448.dp
private val WORDS = 82.dp
private val SMALL_POSTER = 118.dp
private val SMALL_HEIGHT = 177.dp
private val SMALL_WORDS = 52.dp
private val BETWEEN = 26.dp
private val PEEK = 26.dp
private val Move = CubicBezierEasing(0.2f, 0f, 0f, 1f)

private val Rail.height: Dp get() = if (wide) TITLE + WIDE_HEIGHT + WORDS else TITLE + SMALL_HEIGHT + SMALL_WORDS

/** How much the element [i] is the current one while the row moves through [at]. */
private fun near(i: Int, at: Float) = (1f - abs(i - at)).coerceAtLeast(0f)

/**
 * The rows of a section, one below another; the row in focus rises to the top.
 * [onLift] reports how far they have left the first row, for the header to follow.
 */
@Composable
fun RailStage(
    rails: List<Rail>,
    api: KinoApi,
    header: Dp,
    headerFocused: Boolean,
    onLift: (Float) -> Unit,
    onOpen: (Rail, DiscoverItem) -> Unit,
    onPlay: (DiscoverItem) -> Unit,
) {
    var row by remember { mutableIntStateOf(0) }
    var entered by remember { mutableStateOf(false) }
    val at = remember { Animatable(0f) }
    LaunchedEffect(headerFocused) { if (headerFocused) row = 0 }
    LaunchedEffect(row) { at.animateTo(row.toFloat(), tween(460, easing = Move)) }
    LaunchedEffect(Unit) { snapshotFlow { at.value }.collect { onLift(it.coerceIn(0f, 1f)) } }
    LaunchedEffect(rails) {
        if (row > rails.lastIndex) row = rails.lastIndex.coerceAtLeast(0)
        if (!entered) rails.firstOrNull()?.items?.firstOrNull()?.let { Ambient.show(api.imgUrl(it.widePoster.ifBlank { it.poster })) }
    }

    val shown by remember(rails) {
        derivedStateOf {
            val from = floor(min(at.value, row.toFloat())).toInt() - 1
            val to = ceil(max(at.value, row.toFloat())).toInt() + 2
            from.coerceAtLeast(0)..to.coerceAtMost(rails.lastIndex)
        }
    }
    val heights = with(LocalDensity.current) { rails.map { it.height.toPx() } }
    val words = with(LocalDensity.current) { WORDS.toPx() }
    val rows = shown
    val doors = remember(rails) { rails.map { FocusRequester() } }
    var inside by remember { mutableStateOf(false) }
    // Also when the focus came to another row than the current one.
    LaunchedEffect(row, rails, inside) { if (inside) runCatching { doors[row].requestFocus() } }
    Layout(
        modifier = Modifier
            .fillMaxSize()
            .clipToBounds()
            // Counted here and not by where the rows stand: they may still be moving
            // when the next press comes.
            .onPreviewKeyEvent {
                val step = when (it.key) {
                    Key.DirectionDown -> 1
                    Key.DirectionUp -> -1
                    else -> 0
                }
                if (step == 0 || it.type != KeyEventType.KeyDown || step < 0 && row == 0) return@onPreviewKeyEvent false
                row = (row + step).coerceAtMost(rails.lastIndex)
                true
            }
            // Not a focus group: it would cover the header, and Down would find nothing below.
            .onFocusChanged { inside = it.hasFocus },
        content = {
            for (i in rows) key(rails[i].key) {
                RailRow(
                    rail = rails[i],
                    api = api,
                    door = doors[i],
                    onFocused = { entered = true },
                    onOpen = { onOpen(rails[i], it) },
                    onPlay = onPlay,
                )
            }
        },
    ) { measurables, constraints ->
        val placeables = measurables.map { it.measure(Constraints.fixedWidth(constraints.maxWidth)) }
        layout(constraints.maxWidth, constraints.maxHeight) {
            val now = at.value
            // The words under a wide row take room only while the row is the current one.
            fun step(i: Int) = heights[i] + BETWEEN.toPx() - if (rails[i].wide) words * (1f - near(i, now)) else 0f
            val whole = floor(now).toInt()
            var above = 0f
            for (i in rows.first until min(whole, rows.last + 1)) above += step(i)
            if (whole in rows) above += (now - whole) * step(whole)
            val rest = header.toPx() + (PEEK - header).toPx() * now.coerceIn(0f, 1f)
            var y = rest - above
            placeables.forEachIndexed { n, placeable ->
                placeable.placeWithLayer(0, y.roundToInt())
                y += step(rows.first + n)
            }
        }
    }
}

@Composable
private fun RailRow(
    rail: Rail,
    api: KinoApi,
    door: FocusRequester,
    onFocused: () -> Unit,
    onOpen: (DiscoverItem) -> Unit,
    onPlay: (DiscoverItem) -> Unit,
) {
    val items = rail.items
    var pickedId by remember { mutableStateOf<String?>(null) }
    // The list may be refreshed under the remote: stay on the same title.
    fun picked() = items.indexOfFirst { it.id == pickedId }.coerceAtLeast(0)
    val pick = picked()
    var active by remember { mutableStateOf(false) }
    val at = remember { Animatable(pick.toFloat()) }
    val open = animateFloatAsState(if (active) 1f else 0f, tween(460, easing = Move), label = "open")
    LaunchedEffect(pick) { at.animateTo(pick.toFloat(), tween(420, easing = Move)) }

    val context = LocalContext.current
    val density = LocalDensity.current
    val posterWidth = if (rail.wide) WIDE_POSTER else SMALL_POSTER
    val posterHeight = if (rail.wide) WIDE_HEIGHT else SMALL_HEIGHT
    fun picture(url: String, width: Dp) = with(density) {
        ImageRequest.Builder(context).data(api.imgUrl(url)).size(width.roundToPx(), posterHeight.roundToPx()).build()
    }
    LaunchedEffect(active, pick) {
        if (!active) return@LaunchedEffect
        items.getOrNull(pick)?.let { Ambient.show(api.imgUrl(it.widePoster.ifBlank { it.poster })) }
        // The next pictures are ready before the remote gets to them.
        if (rail.wide) for (i in pick + 1..pick + 2) {
            items.getOrNull(i)?.widePoster?.takeIf { it.isNotBlank() }
                ?.let { SingletonImageLoader.get(context).enqueue(picture(it, OPEN)) }
        }
    }

    Column(
        Modifier
            .height(rail.height)
            .focusRequester(door)
            .onFocusChanged {
                active = it.isFocused
                if (it.isFocused) onFocused()
            }
            .rememberedFocus()
            .onKeyEvent {
                if (it.type != KeyEventType.KeyDown) return@onKeyEvent false
                val now = picked()
                when (it.key) {
                    Key.DirectionRight -> {
                        if (now < items.lastIndex) pickedId = items[now + 1].id
                        true
                    }
                    Key.DirectionLeft -> {
                        if (now > 0) pickedId = items[now - 1].id
                        now > 0
                    }
                    Key.MediaPlay, Key.MediaPlayPause -> {
                        onPlay(items[now])
                        true
                    }
                    else -> false
                }
            }
            .clickable(interactionSource = null, indication = null) { onOpen(items[picked()]) },
    ) {
        Text(
            rail.title,
            color = KwColors.TextPrimary,
            fontSize = 17.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            modifier = Modifier.height(TITLE).padding(horizontal = EDGE).wrapContentHeight(Alignment.CenterVertically),
        )
        val shown by remember(items, rail.wide) {
            derivedStateOf {
                val from = floor(min(at.value, at.targetValue)).toInt() - 1
                val to = ceil(max(at.value, at.targetValue)).toInt() + if (rail.wide) 5 else 7
                from.coerceAtLeast(0)..to.coerceAtMost(items.lastIndex)
            }
        }
        val cards = shown
        Layout(
            modifier = Modifier.fillMaxWidth(),
            content = {
                for (i in cards) key(items[i].id) {
                    val item = items[i]
                    val current = active && i == pick
                    Column(
                        // A tap (an air mouse, a phone) opens the poster it lands on.
                        Modifier.focusProperties { canFocus = false }.clickable(interactionSource = null, indication = null) { onOpen(item) },
                    ) {
                        RailPicture(
                            item = item,
                            poster = picture(item.poster, posterWidth),
                            wide = item.widePoster.takeIf { rail.wide && it.isNotBlank() }?.let { picture(it, OPEN) },
                            current = current,
                            height = posterHeight,
                            grows = !rail.wide,
                            openness = { if (rail.wide) near(i, at.value) * open.value else 0f },
                        )
                        if (!rail.wide) SmallWords(item, current)
                    }
                }
            },
        ) { measurables, constraints ->
            val now = at.value
            val opened = if (rail.wide) open.value else 0f
            fun width(i: Int) = posterWidth.toPx() + (OPEN - posterWidth).toPx() * near(i, now) * opened
            val placeables = measurables.mapIndexed { n, m -> m.measure(Constraints.fixedWidth(width(cards.first + n).roundToInt())) }
            layout(constraints.maxWidth, placeables.maxOfOrNull { it.height } ?: 0) {
                val whole = floor(now).toInt()
                var before = 0f
                for (i in cards.first until min(whole, cards.last + 1)) before += width(i) + GAP.toPx()
                if (whole in cards) before += (now - whole) * (width(whole) + GAP.toPx())
                var x = EDGE.toPx() - before
                placeables.forEachIndexed { n, placeable ->
                    placeable.placeWithLayer(x.roundToInt(), 0, zIndex = if (cards.first + n == pick) 1f else 0f)
                    x += width(cards.first + n) + GAP.toPx()
                }
            }
        }
        if (rail.wide) {
            Box(Modifier.graphicsLayer { alpha = open.value }) {
                if (active) Crossfade(pick, animationSpec = tween(220), label = "words") { i ->
                    items.getOrNull(i)?.let { WideWords(it, if (rail.ranked) i + 1 else 0) }
                }
            }
        }
    }
}

@Composable
private fun RailPicture(
    item: DiscoverItem,
    poster: ImageRequest,
    wide: ImageRequest?,
    current: Boolean,
    height: Dp,
    grows: Boolean,
    openness: () -> Float,
) {
    val shape = remember { RoundedCornerShape(18.dp) }
    val lit = animateFloatAsState(if (current) 1f else 0f, tween(300, easing = Settle), label = "lit")
    Box(
        Modifier
            .then(if (grows) Modifier.lifted(current, 1.07f) else Modifier)
            .fillMaxWidth()
            .height(height)
            .spotlight(current, shape)
            .clip(shape)
            .background(KwColors.Card)
            .drawWithContent {
                drawContent()
                drawRect(Color.Black, alpha = 0.34f * (1f - lit.value))
            },
    ) {
        AsyncImage(poster, contentDescription = item.title, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        val opening by remember { derivedStateOf { openness() > 0f } }
        if (opening) {
            Box(Modifier.fillMaxSize().graphicsLayer { alpha = (openness() * 1.6f).coerceAtMost(1f) }) {
                if (wide != null) AsyncImage(wide, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.5f to Color.Transparent, 1f to Color(0xCC07080A))))
                Text(
                    item.title,
                    color = Color.White,
                    fontSize = 23.sp,
                    lineHeight = 27.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    // As wide as the open picture from the start, so that the lines do not reflow.
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .wrapContentWidth(Alignment.Start, unbounded = true)
                        .width(OPEN)
                        .padding(horizontal = 18.dp, vertical = 16.dp),
                )
            }
        } else {
            if (item.quality >= 2160) PictureTag("4K", Modifier.align(Alignment.TopStart).padding(8.dp))
            if (item.newCount > 0) PictureTag("+${item.newCount}", Modifier.align(Alignment.TopEnd).padding(8.dp), KwColors.Error)
        }
    }
}

@Composable
private fun SmallWords(item: DiscoverItem, current: Boolean) {
    Column(Modifier.padding(top = 11.dp)) {
        StopBar(item.progress)
        Text(
            item.title,
            color = if (current) Color.White else KwColors.TextSecondary,
            fontSize = 12.sp,
            lineHeight = 15.sp,
            fontWeight = if (current) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(top = 7.dp),
        )
        Text(
            stopNote(item).ifEmpty { item.subtitle.ifEmpty { "Продолжить" } },
            color = KwColors.TextMuted,
            fontSize = 10.sp,
            lineHeight = 14.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun WideWords(item: DiscoverItem, rank: Int) {
    Column(Modifier.padding(start = EDGE, top = 11.dp).width(OPEN)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (rank in 1..10) PictureTag("№$rank В ТРЕНДЕ", fill = KwColors.Accent.copy(alpha = 0.4f))
            if (item.quality >= 2160) PictureTag("4K", fill = Color(0x33FFFFFF))
            Text(
                listOfNotNull(
                    item.year.takeIf { it > 0 }?.toString(),
                    item.genres.take(2).joinToString(", ").ifEmpty { null },
                    when {
                        item.kinopoiskRating > 0 -> String.format(Locale.US, "КП %.1f", item.kinopoiskRating)
                        item.imdbRating > 0 -> String.format(Locale.US, "IMDb %.1f", item.imdbRating)
                        else -> null
                    },
                    "Сериал".takeIf { item.isSerial },
                ).joinToString("  ·  "),
                color = KwColors.TextPrimary,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Text(
            item.plot,
            color = KwColors.TextSecondary,
            fontSize = 12.sp,
            lineHeight = 17.sp,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(top = 7.dp),
        )
    }
}
