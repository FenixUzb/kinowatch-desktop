package io.github.fenixuzb.kinowatch.tv.ui.screens

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import io.github.fenixuzb.kinowatch.tv.data.DiscoverDetail
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import io.github.fenixuzb.kinowatch.tv.ui.components.Settle
import io.github.fenixuzb.kinowatch.tv.ui.components.TvRatingRow
import io.github.fenixuzb.kinowatch.tv.ui.components.glass
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlinx.coroutines.launch

/** Scrolls no further than needed to show what is in focus. */
internal val JustEnough = object : BringIntoViewSpec {}

/** Comes into view as a whole when anything in it takes the focus. */
@Composable
internal fun WholeSection(gap: Dp, content: @Composable ColumnScope.() -> Unit) {
    val me = remember { BringIntoViewRequester() }
    val scope = rememberCoroutineScope()
    Column(
        Modifier
            .bringIntoViewRequester(me)
            .onFocusChanged { if (it.hasFocus && !PHONE) scope.launch { me.bringIntoView() } },
        verticalArrangement = Arrangement.spacedBy(gap),
        content = content,
    )
}

/** Appears a moment after its neighbour above, rising into place. */
@Composable
private fun Modifier.arriving(order: Int): Modifier {
    if (PHONE) return this
    val shown = remember { Animatable(0f) }
    LaunchedEffect(Unit) { shown.animateTo(1f, tween(620, delayMillis = 40 + order * 60, easing = Settle)) }
    return graphicsLayer {
        alpha = shown.value
        translationY = (1f - shown.value) * 22.dp.toPx()
    }
}

/** The picture behind the whole card: clear at the right, and dimmed once the card scrolls on. */
@Composable
internal fun TitleBackdrop(url: String, list: LazyListState) {
    val deep = lerp(KwColors.Bg, KwColors.Accent, 0.08f)
    val zoom = remember(url) { Animatable(if (PHONE) 1f else 1.06f) }
    LaunchedEffect(url) { zoom.animateTo(1f, tween(2400, easing = Settle)) }
    AsyncImage(
        url,
        contentDescription = null,
        contentScale = ContentScale.Crop,
        modifier = Modifier
            .fillMaxSize()
            .graphicsLayer {
                scaleX = zoom.value
                scaleY = zoom.value
            },
    )
    Box(
        Modifier
            .fillMaxSize()
            .drawWithContent {
                drawRect(Brush.horizontalGradient(0f to deep.copy(alpha = 0.92f), 0.42f to deep.copy(alpha = 0.6f), 1f to deep.copy(alpha = 0.12f)))
                drawRect(Brush.verticalGradient(0.25f to deep.copy(alpha = 0f), 0.75f to deep.copy(alpha = 0.72f), 1f to deep))
                val gone = if (list.firstVisibleItemIndex > 0) 1f else (list.firstVisibleItemScrollOffset / (size.height * 0.5f)).coerceAtMost(1f)
                drawRect(deep, alpha = (if (PHONE) 0.85f else 0.82f * gone))
            },
    )
}

@Composable
internal fun TitleName(d: DiscoverDetail, size: TextUnit) {
    Text(
        d.item.title,
        color = Color.White,
        fontSize = size,
        lineHeight = size * 1.12f,
        fontWeight = if (PHONE) FontWeight.ExtraBold else FontWeight.SemiBold,
        maxLines = if (PHONE) 3 else 2,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.arriving(0),
    )
}

/** Original name, year, genres and length in one line. */
@Composable
internal fun FactLine(d: DiscoverDetail) {
    Text(
        buildAnnotatedString {
            val facts = listOfNotNull(
                d.item.year.takeIf { it > 0 }?.toString(),
                d.item.genres.take(2).joinToString(", ").ifEmpty { null },
                d.countries.take(2).joinToString(", ").ifEmpty { null },
                if (d.seasons.size > 1) seasonsText(d.seasons.size) else d.durationMin.takeIf { it > 0 }?.let { "$it мин" },
            )
            withStyle(SpanStyle(color = KwColors.TextMuted)) {
                if (d.item.originalTitle.isNotBlank()) append(d.item.originalTitle)
            }
            facts.forEachIndexed { i, fact ->
                if (i > 0 || d.item.originalTitle.isNotBlank()) withStyle(SpanStyle(color = KwColors.TextMuted)) { append("  •  ") }
                append(fact)
            }
        },
        color = KwColors.TextPrimary,
        fontSize = 14.5.sp,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.arriving(1),
    )
}

internal fun seasonsText(n: Int): String = "$n " + when {
    n % 100 in 11..14 -> "сезонов"
    n % 10 == 1 -> "сезон"
    n % 10 in 2..4 -> "сезона"
    else -> "сезонов"
}

private fun quality(d: DiscoverDetail) = when {
    d.item.quality >= 2160 || d.qualities.any { it.contains("2160") || it.contains("4K", true) } -> "4K"
    else -> d.qualities.firstOrNull().orEmpty()
}

@Composable
internal fun TitleRatings(d: DiscoverDetail) {
    Row(
        Modifier.arriving(3),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TvRatingRow(d.item)
        quality(d).takeIf { it.isNotEmpty() }?.let { Fact(it) }
    }
}

/** The phone's facts, which may take two lines. */
@Composable
internal fun TitleFacts(d: DiscoverDetail) {
    val facts = listOfNotNull(
        d.item.year.takeIf { it > 0 }?.toString(),
        d.durationMin.takeIf { it > 0 }?.let { "$it мин" },
    ) + d.countries.take(2) + d.item.genres.take(3)
    Text(facts.joinToString("  ·  "), color = KwColors.TextSecondary, fontSize = 13.sp, lineHeight = 19.sp)
}

@Composable
private fun Fact(text: String) {
    Text(
        text,
        color = Color.White,
        fontSize = 11.5.sp,
        fontWeight = FontWeight.Bold,
        modifier = Modifier.border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(7.dp)).padding(horizontal = 8.dp, vertical = 3.dp),
    )
}

@Composable
internal fun TitlePoster(d: DiscoverDetail, url: String, hasMore: Boolean) {
    val shape = RoundedCornerShape(16.dp)
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.arriving(4)) {
        AsyncImage(
            url,
            contentDescription = d.item.title,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .width(188.dp)
                .aspectRatio(2f / 3f)
                .shadow(20.dp, shape)
                .clip(shape)
                .background(KwColors.Card)
                .border(1.dp, KwColors.HairlineStrong, shape),
        )
        Row(
            Modifier
                .padding(top = 20.dp)
                .graphicsLayer { alpha = if (hasMore) 1f else 0f }
                .glass(false, RoundedCornerShape(999.dp), Color(0x59101114))
                .padding(start = 16.dp, end = 10.dp, top = 5.dp, bottom = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(if (d.seasons.isNotEmpty()) "Сезоны и похожие" else "О фильме и похожие", color = KwColors.TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            Icon(Icons.Rounded.KeyboardArrowDown, contentDescription = null, tint = KwColors.TextPrimary, modifier = Modifier.size(20.dp))
        }
    }
}

/** Who made it: initials instead of photos, which the service does not have. */
@Composable
internal fun People(d: DiscoverDetail) {
    fun names(list: String) = list.split(",").map { it.trim() }.filter { it.isNotEmpty() }
    val people = remember(d) { (names(d.director).take(2).map { it to "Режиссёр" } + names(d.cast).map { it to "" }).take(8) }
    Column(Modifier.padding(horizontal = 56.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text("Актёры и съёмочная группа", color = KwColors.TextPrimary, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            people.forEach { (name, job) ->
                Column(Modifier.width(96.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    val tone = remember(name) { Color.hsl((name.hashCode() and 0xFFFF) % 360f, 0.3f, 0.32f) }
                    Box(Modifier.size(60.dp).clip(CircleShape).background(tone), contentAlignment = Alignment.Center) {
                        Text(
                            name.split(" ").mapNotNull { it.firstOrNull()?.uppercase() }.take(2).joinToString(""),
                            color = KwColors.TextPrimary,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                    Text(
                        name,
                        color = KwColors.TextPrimary,
                        fontSize = 12.sp,
                        lineHeight = 15.sp,
                        textAlign = TextAlign.Center,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                    if (job.isNotEmpty()) Text(job, color = KwColors.Gold, fontSize = 11.sp)
                }
            }
        }
    }
}
