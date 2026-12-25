package io.github.fenixuzb.kinowatch.tv.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import io.github.fenixuzb.kinowatch.tv.data.KpUser
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.ui.components.TvTabPill
import io.github.fenixuzb.kinowatch.tv.ui.components.Settle
import io.github.fenixuzb.kinowatch.tv.ui.components.glass
import io.github.fenixuzb.kinowatch.tv.ui.components.lifted
import io.github.fenixuzb.kinowatch.tv.ui.components.rememberedFocus
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlinx.coroutines.delay
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

/** Always at hand in the middle of the header; everything else is in the side menu. */
private val CENTRE = listOf(TvNavTab.MOVIES, TvNavTab.SERIALS, TvNavTab.HISTORY)
private val CORNER = listOf(TvNavTab.SEARCH, TvNavTab.WATCHING, TvNavTab.BOOKMARKS, TvNavTab.SETTINGS)

/** The header's height, and what it shares with the section under it. */
val HEADER = 66.dp

class HeaderFrame {
    /** 0 in its place, 1 gone above the screen after the rows. */
    var lift by mutableFloatStateOf(0f)
    var focused by mutableStateOf(false)
}

@Composable
fun TvTopHeader(
    activeTab: TvNavTab,
    incognito: Boolean,
    news: Boolean,
    frame: HeaderFrame,
    onSelectTab: (TvNavTab) -> Unit,
    onOpenMenu: () -> Unit,
) {
    var clock by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        val fmt = SimpleDateFormat("HH:mm", Locale.getDefault())
        while (true) {
            clock = fmt.format(Date())
            delay(15_000)
        }
    }

    // The open section takes the focus at launch and when it changes.
    val openTab = remember { FocusRequester() }
    LaunchedEffect(activeTab) {
        withFrameNanos { }
        runCatching { openTab.requestFocus() }
    }
    fun focusOf(tab: TvNavTab) = if (tab == activeTab) Modifier.focusRequester(openTab) else Modifier

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(HEADER)
            .graphicsLayer { translationY = -frame.lift * size.height }
            .onFocusChanged { frame.focused = it.hasFocus }
            .padding(horizontal = EDGE),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            HeaderKey(Icons.Rounded.Menu, "Меню", selected = false, onClick = onOpenMenu)
            Spacer(Modifier.width(14.dp))
            Text("KINOWATCH", color = KwColors.TextSecondary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 2.5.sp)
        }

        Row(
            Modifier.weight(1f),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // A section opened from the menu joins the middle while it is open;
            // the TV channels stay in the menu only.
            val shown = if (activeTab in CENTRE || activeTab in CORNER || activeTab == TvNavTab.TV) CENTRE else CENTRE + activeTab
            shown.forEach { tab ->
                key(tab) {
                    TvTabPill(tab.short, selected = tab == activeTab, onClick = { onSelectTab(tab) }, modifier = focusOf(tab))
                }
            }
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (incognito) {
                Icon(Icons.Rounded.VisibilityOff, contentDescription = "Инкогнито", tint = KwColors.Warning, modifier = Modifier.size(20.dp))
            }
            CORNER.forEach { tab ->
                HeaderKey(tab.icon, tab.label, selected = tab == activeTab, onClick = { onSelectTab(tab) }, modifier = focusOf(tab), dot = news && tab == TvNavTab.WATCHING)
            }
            Text(clock, color = KwColors.TextSecondary, fontSize = 14.sp, modifier = Modifier.padding(start = 10.dp))
        }
    }
}

@Composable
private fun HeaderKey(icon: ImageVector, label: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, dot: Boolean = false) {
    var focused by remember { mutableStateOf(false) }
    Box(
        modifier = modifier
            .lifted(focused, 1.08f)
            .size(36.dp)
            .glass(focused, CircleShape, if (focused || selected) KwColors.GlassFocus else KwColors.Glass)
            .onFocusChanged { focused = it.isFocused }
            .rememberedFocus()
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = label, tint = if (selected) KwColors.AccentBright else KwColors.TextPrimary, modifier = Modifier.size(18.dp))
        if (dot) Box(Modifier.align(Alignment.TopEnd).padding(7.dp).size(7.dp).background(KwColors.Error, CircleShape))
    }
}

/** The side menu over the screen: up and down inside, OK opens, Back or right closes. */
@Composable
fun TvSideMenu(api: KinoApi, activeTab: TvNavTab, news: Boolean, behind: ImageBitmap?, onSelect: (TvNavTab) -> Unit, onClose: () -> Unit) {
    val current = remember { FocusRequester() }
    val shown = remember { Animatable(0f) }
    var user by remember { mutableStateOf<KpUser?>(null) }
    LaunchedEffect(Unit) {
        withFrameNanos { }
        runCatching { current.requestFocus() }
        shown.animateTo(1f, tween(280, easing = Settle))
    }
    LaunchedEffect(Unit) { user = attempt { api.kpUser() }.getOrNull() }

    Box(
        Modifier
            .fillMaxSize()
            .drawBehind { drawRect(Color.Black, alpha = 0.45f * shown.value) }
            .pointerInput(Unit) { detectTapGestures { onClose() } }
            .onPreviewKeyEvent {
                val close = it.key == Key.DirectionRight || it.key == Key.Menu
                if (close && it.type == KeyEventType.KeyDown) onClose()
                close
            }
            .focusProperties { onExit = { cancelFocusChange() } }
            .focusGroup(),
    ) {
        val panel = RoundedCornerShape(24.dp)
        Column(
            Modifier
                .graphicsLayer {
                    translationX = (shown.value - 1f) * 60.dp.toPx()
                    alpha = shown.value
                }
                .fillMaxHeight()
                .padding(10.dp)
                .width(300.dp)
                .shadow(24.dp, panel)
                .clip(panel)
                .background(Color(0xFF15161A))
                .drawBehind {
                    // Frosted glass: the screen behind, already softened, and a dark film over it.
                    if (behind != null) {
                        val scale = (size.width + 10.dp.toPx()) / (behind.width * PANEL_PART)
                        drawImage(
                            behind,
                            dstOffset = IntOffset(-10.dp.roundToPx(), -10.dp.roundToPx()),
                            dstSize = IntSize((behind.width * scale).roundToInt(), (size.height + 20.dp.toPx()).roundToInt()),
                            filterQuality = FilterQuality.Medium,
                        )
                    }
                    drawRect(Color(0xB8121317))
                }
                .border(1.dp, Brush.verticalGradient(listOf(Color(0x4DFFFFFF), Color(0x1FFFFFFF))), panel)
                .pointerInput(Unit) { detectTapGestures { } }
                .padding(12.dp),
        ) {
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                (listOf("" to listOf(TvNavTab.SEARCH)) + MENU).forEach { (title, group) ->
                    if (title.isNotEmpty()) {
                        Text(
                            title.uppercase(),
                            color = KwColors.TextMuted,
                            fontSize = 10.5.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 1.sp,
                            modifier = Modifier.padding(start = 14.dp, top = 14.dp, bottom = 5.dp),
                        )
                    }
                    group.forEach { tab ->
                        MenuItem(
                            tab = tab,
                            selected = tab == activeTab,
                            news = news && tab == TvNavTab.WATCHING,
                            onClick = { onSelect(tab) },
                            modifier = if (tab == activeTab) Modifier.focusRequester(current) else Modifier,
                        )
                    }
                }
            }
            user?.let {
                Box(Modifier.padding(horizontal = 14.dp, vertical = 8.dp).fillMaxWidth().height(1.dp).background(KwColors.Hairline))
                Row(
                    Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.size(36.dp).clip(CircleShape).background(KwColors.Accent), contentAlignment = Alignment.Center) {
                        Text(it.username.take(1).uppercase(), color = KwColors.OnAccent, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                        if (it.avatar.isNotBlank()) AsyncImage(api.imgUrl(it.avatar), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                    }
                    Column {
                        Text(it.username, color = Color.White, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            if (it.subscriptionActive) "Подписка: ещё ${it.subscriptionDays} дн." else "Подписка не активна",
                            color = KwColors.TextMuted,
                            fontSize = 11.sp,
                        )
                    }
                }
            }
        }
    }
}

/** The panel's share of the screen's width: 310 of 960 dp. */
private const val PANEL_PART = 310f / 960f

@Composable
private fun MenuItem(tab: TvNavTab, selected: Boolean, news: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    var focused by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = modifier
            .fillMaxWidth()
            .then(if (focused) Modifier.glass(true, shape) else Modifier.clip(shape))
            .onFocusChanged { focused = it.isFocused }
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        val ink = if (selected && !focused) KwColors.AccentBright else KwColors.TextPrimary
        Icon(tab.icon, contentDescription = null, tint = ink, modifier = Modifier.size(19.dp))
        Text(
            tab.label,
            color = ink,
            fontSize = 14.sp,
            fontWeight = if (focused || selected) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (news) Box(Modifier.size(8.dp).clip(CircleShape).background(KwColors.Error))
    }
}
