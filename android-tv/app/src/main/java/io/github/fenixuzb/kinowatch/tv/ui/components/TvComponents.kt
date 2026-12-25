package io.github.fenixuzb.kinowatch.tv.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import io.github.fenixuzb.kinowatch.tv.data.DiscoverItem
import io.github.fenixuzb.kinowatch.tv.ui.POSTER_WIDTH
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import java.util.Locale

/** The edge light of glass: brighter at the top, white in focus. */
fun Modifier.glass(focused: Boolean, shape: Shape, fill: Color = if (focused) KwColors.GlassFocus else KwColors.Glass): Modifier = this
    .clip(shape)
    .background(fill)
    .border(
        if (focused) 1.5.dp else 1.dp,
        if (focused) Brush.verticalGradient(listOf(KwColors.Edge, Color(0x80FFFFFF)))
        else Brush.verticalGradient(listOf(Color(0x33FFFFFF), Color(0x14FFFFFF))),
        shape,
    )

/** Grows in focus without recomposing on every frame. */
@Composable
fun Modifier.lifted(focused: Boolean, by: Float): Modifier {
    val scale = animateFloatAsState(if (focused) by else 1f, tween(if (focused) 260 else 180, easing = Settle), label = "lift")
    return graphicsLayer {
        scaleX = scale.value
        scaleY = scale.value
    }
}

/** Starts fast and lands softly. */
val Settle = CubicBezierEasing(0.16f, 1f, 0.3f, 1f)

private val Pill = RoundedCornerShape(999.dp)

/**
 * A pill of glass, or of the title's own colour when [primary].
 * A [quiet] one is a round icon that tells its name in focus.
 */
@Composable
fun TvActionButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    primary: Boolean = false,
    active: Boolean = false,
    quiet: Boolean = false,
    onFocused: (() -> Unit)? = null,
) {
    var focused by remember { mutableStateOf(false) }
    val accent = KwColors.Accent
    val fill by animateColorAsState(
        when {
            primary -> if (focused) lerp(accent, Color.White, 0.14f) else accent
            focused -> KwColors.GlassFocus
            active -> accent.copy(alpha = 0.26f)
            else -> KwColors.Glass
        },
        tween(200),
        label = "fill",
    )
    val ink = when {
        primary -> KwColors.OnAccent
        active && !focused -> KwColors.AccentBright
        else -> KwColors.TextPrimary
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
        modifier = modifier
            .lifted(focused, 1.04f)
            .glass(focused, Pill, fill)
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) onFocused?.invoke()
            }
            .rememberedFocus()
            .clickable(onClick = onClick)
            .heightIn(min = 44.dp)
            .padding(horizontal = if (quiet) 12.dp else 20.dp, vertical = 8.dp)
            .then(if (quiet) Modifier.animateContentSize(tween(260, easing = Settle)) else Modifier),
    ) {
        if (icon != null) {
            Icon(icon, contentDescription = text, tint = ink, modifier = Modifier.size(if (quiet) 20.dp else 18.dp))
            if (!quiet || focused) Spacer(Modifier.width(8.dp))
        }
        if (!quiet || focused) {
            Text(text, color = ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** A section's name: plain text until it is open or in focus. */
@Composable
fun TvTabPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    badgeDot: Boolean = false,
) {
    var focused by remember { mutableStateOf(false) }
    val ink by animateColorAsState(if (selected || focused) Color.White else KwColors.TextSecondary, tween(180), label = "ink")
    val mark by animateFloatAsState(if (selected) 1f else 0f, tween(320, easing = Settle), label = "mark")
    Box(
        modifier
            .drawBehind {
                // The line under the open section carries the colour of the artwork.
                val width = 22.dp.toPx() * mark
                if (width > 0f) drawRoundRect(
                    KwColors.Accent,
                    topLeft = Offset((size.width - width) / 2, size.height + 3.dp.toPx()),
                    size = Size(width, 2.5.dp.toPx()),
                    cornerRadius = CornerRadius(2.dp.toPx()),
                )
            },
    ) {
        Text(
            label,
            color = ink,
            fontSize = 13.sp,
            fontWeight = if (selected || focused) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
            modifier = Modifier
                .then(if (selected || focused) Modifier.glass(focused, Pill, if (focused) KwColors.GlassFocus else Color(0x26FFFFFF)) else Modifier)
                .onFocusChanged { focused = it.isFocused }
                .rememberedFocus()
                .clickable(onClick = onClick)
                .padding(horizontal = 18.dp, vertical = 8.dp),
        )
        if (badgeDot) {
            Box(Modifier.align(Alignment.TopEnd).padding(top = 3.dp, end = 6.dp).size(7.dp).clip(CircleShape).background(KwColors.Error))
        }
    }
}

/** What stands under a title that was started: the episode and the time left. */
fun stopNote(item: DiscoverItem): String {
    val minutes = item.left / 60
    return listOfNotNull(
        "С${item.season} · Э${item.episode}".takeIf { item.season > 0 && item.episode > 0 },
        when {
            minutes < 1 -> null
            minutes < 60 -> "осталось $minutes мин"
            else -> "осталось ${minutes / 60} ч ${minutes % 60} мин"
        },
    ).joinToString(" · ")
}

@Composable
fun StopBar(progress: Float, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(3.dp).clip(Pill).background(Color(0x2EFFFFFF))) {
        Box(Modifier.fillMaxHeight().fillMaxWidth(progress).background(KwColors.AccentBright))
    }
}

/** A small label over a picture. */
@Composable
fun PictureTag(text: String, modifier: Modifier = Modifier, fill: Color = Color(0xB3101114)) {
    Text(
        text,
        color = Color.White,
        fontSize = 10.sp,
        fontWeight = FontWeight.Bold,
        maxLines = 1,
        modifier = modifier
            .clip(Pill)
            .background(fill)
            .border(1.dp, KwColors.Hairline, Pill)
            .padding(horizontal = 8.dp, vertical = 2.dp),
    )
}

/** The ring and the glow of the picture in focus, in its own colour. */
@Composable
fun Modifier.spotlight(focused: Boolean, shape: Shape): Modifier {
    if (!focused) return border(1.dp, KwColors.Hairline, shape)
    val accent = KwColors.Accent
    return shadow(16.dp, shape, clip = false, ambientColor = accent, spotColor = accent)
        .border(2.dp, lerp(accent, Color.White, 0.55f), shape)
}

private val PosterShape = RoundedCornerShape(16.dp)

/** A 2:3 poster for grids and shelves. */
@Composable
fun TvPosterCard(
    item: DiscoverItem,
    imgUrl: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    width: Dp = POSTER_WIDTH,
    onFocused: (() -> Unit)? = null,
) {
    var focused by remember { mutableStateOf(false) }
    Column(
        modifier = modifier
            .width(width)
            .lifted(focused, 1.07f)
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) {
                    Ambient.show(imgUrl)
                    onFocused?.invoke()
                }
            }
            .rememberedFocus()
            .clickable(interactionSource = null, indication = null, onClick = onClick),
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .aspectRatio(2f / 3f)
                .spotlight(focused, PosterShape)
                .clip(PosterShape)
                .background(KwColors.Card),
        ) {
            AsyncImage(imgUrl, contentDescription = item.title, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            if (item.missing) {
                Column(
                    modifier = Modifier.align(Alignment.Center).padding(8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        "Нет в каталоге",
                        color = KwColors.TextMuted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "Доп. серверы",
                        color = if (focused) KwColors.AccentBright else KwColors.TextSecondary,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            if (item.quality >= 2160) PictureTag("4K", Modifier.align(Alignment.TopStart).padding(8.dp))
            if (item.watched) PictureTag("✓", Modifier.align(Alignment.TopEnd).padding(8.dp), KwColors.Success)
            if (item.newCount > 0) PictureTag("+${item.newCount}", Modifier.align(Alignment.TopEnd).padding(8.dp), KwColors.Error)
            if (item.subtitle.isNotBlank()) PictureTag(item.subtitle, Modifier.align(Alignment.BottomStart).padding(8.dp))
        }
        Spacer(Modifier.height(8.dp))
        val note = stopNote(item)
        if (item.progress > 0f) {
            StopBar(item.progress)
            Spacer(Modifier.height(6.dp))
        }
        Text(
            item.title,
            color = if (item.missing) KwColors.TextMuted else if (focused) Color.White else KwColors.TextPrimary,
            fontSize = 13.sp,
            fontWeight = if (focused) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.height(2.dp))
        if (note.isNotEmpty()) {
            Text(note, color = KwColors.TextMuted, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        } else {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(if (item.year > 0) item.year.toString() else " ", color = KwColors.TextMuted, fontSize = 11.5.sp)
                val rating = when {
                    item.kinopoiskRating > 0 -> String.format(Locale.US, "КП %.1f", item.kinopoiskRating)
                    item.imdbRating > 0 -> String.format(Locale.US, "IMDb %.1f", item.imdbRating)
                    item.rating > 0 -> String.format(Locale.US, "★ %.1f", item.rating)
                    else -> ""
                }
                Text(rating, color = KwColors.TextSecondary, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
fun TvRatingRow(item: DiscoverItem, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (item.kinopoiskRating > 0) {
            RatingBadge("КП", String.format(Locale.US, "%.1f", item.kinopoiskRating), KwColors.KpOrange)
        }
        if (item.imdbRating > 0) {
            RatingBadge("IMDb", String.format(Locale.US, "%.1f", item.imdbRating), KwColors.ImdbYellow)
        }
        if (item.rating > 0) {
            RatingBadge("KW", String.format(Locale.US, "%.1f", item.rating), KwColors.AccentBright)
        }
    }
}

@Composable
private fun RatingBadge(label: String, score: String, accent: Color) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .clip(Pill)
            .background(Color(0x26FFFFFF))
            .padding(horizontal = 10.dp, vertical = 4.dp),
    ) {
        Text(label, color = accent, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold)
        Spacer(Modifier.width(5.dp))
        Text(score, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
    }
}
