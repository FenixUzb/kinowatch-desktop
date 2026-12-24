package io.github.fenixuzb.kinowatch.tv.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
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

/**
 * Pill button tailored for 10-foot Android TV D-Pad navigation.
 * Bright icy-blue border + gentle scale pop makes focus unmistakable from the couch.
 */
@Composable
fun TvActionButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    primary: Boolean = false,
    active: Boolean = false,
    onFocused: (() -> Unit)? = null,
) {
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (focused) 1.05f else 1f,
        animationSpec = tween(140),
        label = "btnScale",
    )

    val bg = when {
        focused && primary -> Color(0xFFAAD7FF)
        primary -> KwColors.Accent
        focused -> KwColors.AccentSurface
        active -> Color(0x387FBCFF)
        else -> Color(0x18FFFFFF)
    }
    val fg = when {
        primary -> KwColors.OnAccent
        focused || active -> KwColors.TextPrimary
        else -> Color(0xFFDDE5F0)
    }
    val border = when {
        focused -> BorderStroke(2.dp, Color.White)
        active -> BorderStroke(1.dp, KwColors.Accent.copy(alpha = 0.7f))
        primary -> null
        else -> BorderStroke(1.dp, KwColors.Hairline)
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
        modifier = modifier
            .scale(scale)
            .clip(RoundedCornerShape(999.dp))
            .background(bg)
            .then(if (border != null) Modifier.border(border, RoundedCornerShape(999.dp)) else Modifier)
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) onFocused?.invoke()
            }
            .rememberedFocus()
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 11.dp),
    ) {
        if (icon != null) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = fg,
                modifier = Modifier.size(18.dp),
            )
            Spacer(Modifier.width(8.dp))
        }
        Text(
            text = text,
            color = fg,
            fontSize = 14.sp,
            fontWeight = if (primary || focused) FontWeight.Bold else FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
fun TvTabPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    badgeDot: Boolean = false,
) {
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (focused) 1.06f else 1f,
        animationSpec = tween(120),
        label = "tabScale",
    )

    val bg = when {
        selected && focused -> Color(0xFFAAD7FF)
        selected -> KwColors.Accent
        focused -> KwColors.AccentSurface
        else -> Color(0x10FFFFFF)
    }
    val fg = when {
        selected -> KwColors.OnAccent
        focused -> Color.White
        else -> Color(0xFFC8D3E3)
    }
    val borderColor = when {
        focused -> Color.White
        selected -> Color.Transparent
        else -> Color(0x1AFFFFFF)
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .scale(scale)
            .clip(RoundedCornerShape(999.dp))
            .background(bg)
            .border(if (focused) 2.dp else 1.dp, borderColor, RoundedCornerShape(999.dp))
            .onFocusChanged { focused = it.isFocused }
            .rememberedFocus()
            .clickable(onClick = onClick)
            .padding(horizontal = 15.dp, vertical = 8.dp),
    ) {
        if (icon != null) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = fg,
                modifier = Modifier.size(16.dp),
            )
            Spacer(Modifier.width(6.dp))
        }
        Text(
            text = label,
            color = fg,
            fontSize = 13.5.sp,
            fontWeight = if (selected || focused) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
        )
        if (badgeDot) {
            Spacer(Modifier.width(6.dp))
            Box(
                Modifier
                    .size(7.dp)
                    .clip(CircleShape)
                    .background(KwColors.Error),
            )
        }
    }
}

/**
 * 2:3 poster card optimized for 4K TV shelves and grids.
 * Scales smoothly with an icy-blue focus ring when navigated with D-Pad.
 */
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
    val scale by animateFloatAsState(
        targetValue = if (focused) 1.07f else 1f,
        animationSpec = tween(150),
        label = "cardScale",
    )

    Column(
        modifier = modifier
            .width(width)
            .scale(scale)
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) onFocused?.invoke()
            }
            .rememberedFocus()
            .clickable(onClick = onClick),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(2f / 3f)
                .clip(RoundedCornerShape(14.dp))
                .background(KwColors.Card)
                .border(
                    width = if (focused) 2.5.dp else 1.dp,
                    color = if (focused) KwColors.Accent else KwColors.Hairline,
                    shape = RoundedCornerShape(14.dp),
                ),
        ) {
            AsyncImage(
                model = imgUrl,
                contentDescription = item.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )

            // Bottom subtle vignette for legibility of badges
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .align(Alignment.BottomCenter)
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(Color.Transparent, Color(0xBB000000)),
                        ),
                    ),
            )

            // 4K UHD badge top-left
            if (item.quality >= 2160) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(7.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color(0xCC0A1628))
                        .border(1.dp, KwColors.Accent.copy(alpha = 0.65f), RoundedCornerShape(6.dp))
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                ) {
                    Text("4K", color = KwColors.AccentBright, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold)
                }
            }

            // New episodes badge top-right
            if (item.newCount > 0) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(7.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(KwColors.Error)
                        .padding(horizontal = 7.dp, vertical = 2.dp),
                ) {
                    Text("+${item.newCount}", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                }
            }

            // Episode / continue pill bottom-left
            val badge = when {
                item.season > 0 && item.episode > 0 -> "S${item.season}E${item.episode}"
                item.subtitle.isNotBlank() -> item.subtitle
                else -> ""
            }
            if (badge.isNotBlank()) {
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(7.dp)
                        .clip(RoundedCornerShape(7.dp))
                        .background(Color(0xCC06080C))
                        .border(1.dp, KwColors.Hairline, RoundedCornerShape(7.dp))
                        .padding(horizontal = 7.dp, vertical = 3.dp),
                ) {
                    Text(
                        text = badge,
                        color = KwColors.Success,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }

        Spacer(Modifier.height(7.dp))
        Text(
            text = item.title,
            color = if (focused) Color.White else KwColors.TextPrimary,
            fontSize = 13.sp,
            fontWeight = if (focused) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.height(2.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = if (item.year > 0) item.year.toString() else " ",
                color = KwColors.TextMuted,
                fontSize = 11.5.sp,
            )
            val ratingText = when {
                item.kinopoiskRating > 0 -> String.format(Locale.US, "КП %.1f", item.kinopoiskRating)
                item.imdbRating > 0 -> String.format(Locale.US, "IMDb %.1f", item.imdbRating)
                item.rating > 0 -> String.format(Locale.US, "★ %.1f", item.rating)
                else -> ""
            }
            if (ratingText.isNotBlank()) {
                Text(
                    text = ratingText,
                    color = KwColors.Gold,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.SemiBold,
                )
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
            RatingBadge("KW", String.format(Locale.US, "%.1f", item.rating), KwColors.Accent)
        }
    }
}

@Composable
private fun RatingBadge(label: String, score: String, accent: Color) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .clip(RoundedCornerShape(7.dp))
            .background(Color(0x990A0E16))
            .border(1.dp, accent.copy(alpha = 0.45f), RoundedCornerShape(7.dp))
            .padding(horizontal = 8.dp, vertical = 3.dp),
    ) {
        Text(label, color = accent, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold)
        Spacer(Modifier.width(5.dp))
        Text(score, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
    }
}
