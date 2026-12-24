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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import io.github.fenixuzb.kinowatch.tv.data.KpUser
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.ui.components.TvTabPill
import io.github.fenixuzb.kinowatch.tv.ui.components.rememberedFocus
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlinx.coroutines.delay
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Always at hand in the middle of the header; everything else is in the side menu. */
private val CENTRE = listOf(TvNavTab.MOVIES, TvNavTab.SERIALS, TvNavTab.WATCHING)
private val CORNER = listOf(TvNavTab.SEARCH, TvNavTab.HISTORY, TvNavTab.BOOKMARKS, TvNavTab.SETTINGS)

@Composable
fun TvTopHeader(
    activeTab: TvNavTab,
    incognito: Boolean,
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
            .background(Color(0xDD080B11))
            .padding(horizontal = EDGE, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            HeaderKey(Icons.Rounded.Menu, "Меню", selected = false, onClick = onOpenMenu)
            Spacer(Modifier.width(14.dp))
            Text("KINOWATCH", color = KwColors.TextSecondary, fontSize = 12.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.sp)
        }

        Row(
            Modifier.weight(1f),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // A section opened from the menu joins the middle while it is open.
            val shown = if (activeTab in CENTRE || activeTab in CORNER) CENTRE else CENTRE + activeTab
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
                HeaderKey(tab.icon, tab.label, selected = tab == activeTab, onClick = { onSelectTab(tab) }, modifier = focusOf(tab))
            }
            Text(clock, color = KwColors.TextPrimary, fontSize = 17.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 6.dp))
        }
    }
}

@Composable
private fun HeaderKey(icon: ImageVector, label: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    var focused by remember { mutableStateOf(false) }
    Box(
        modifier = modifier
            .size(38.dp)
            .clip(CircleShape)
            .background(
                when {
                    selected -> KwColors.Accent
                    focused -> KwColors.AccentSurface
                    else -> Color(0x10FFFFFF)
                },
            )
            .border(if (focused) 2.dp else 1.dp, if (focused) Color.White else Color(0x1AFFFFFF), CircleShape)
            .onFocusChanged { focused = it.isFocused }
            .rememberedFocus()
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = label, tint = if (selected) KwColors.OnAccent else Color.White, modifier = Modifier.size(20.dp))
    }
}

/** The side menu over the screen: up and down inside, OK opens, Back or right closes. */
@Composable
fun TvSideMenu(api: KinoApi, activeTab: TvNavTab, onSelect: (TvNavTab) -> Unit, onClose: () -> Unit) {
    val current = remember { FocusRequester() }
    val shown = remember { Animatable(0f) }
    var user by remember { mutableStateOf<KpUser?>(null) }
    LaunchedEffect(Unit) {
        withFrameNanos { }
        runCatching { current.requestFocus() }
        shown.animateTo(1f, tween(160))
    }
    LaunchedEffect(Unit) { user = attempt { api.kpUser() }.getOrNull() }

    Box(
        Modifier
            .fillMaxSize()
            .graphicsLayer { alpha = shown.value }
            .background(Color(0x99000000))
            .pointerInput(Unit) { detectTapGestures { onClose() } }
            .onPreviewKeyEvent {
                val close = it.key == Key.DirectionRight || it.key == Key.Menu
                if (close && it.type == KeyEventType.KeyDown) onClose()
                close
            }
            .focusProperties { onExit = { cancelFocusChange() } }
            .focusGroup(),
    ) {
        Column(
            Modifier
                .graphicsLayer { translationX = (shown.value - 1f) * size.width }
                .fillMaxHeight()
                .padding(10.dp)
                .width(334.dp)
                .clip(RoundedCornerShape(24.dp))
                .background(Color(0xFF10151E))
                .border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(24.dp))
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
                            onClick = { onSelect(tab) },
                            modifier = if (tab == activeTab) Modifier.focusRequester(current) else Modifier,
                        )
                    }
                }
            }
            user?.let {
                Column(Modifier.padding(start = 14.dp, end = 14.dp, top = 10.dp, bottom = 2.dp)) {
                    Text(it.username, color = Color.White, fontSize = 13.5.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        if (it.subscriptionActive) "Подписка: ещё ${it.subscriptionDays} дн." else "Подписка не активна",
                        color = KwColors.TextMuted,
                        fontSize = 11.5.sp,
                    )
                }
            }
        }
    }
}

@Composable
private fun MenuItem(tab: TvNavTab, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    var focused by remember { mutableStateOf(false) }
    val tint = when {
        focused -> KwColors.OnAccent
        selected -> KwColors.AccentBright
        else -> KwColors.TextPrimary
    }
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(if (focused) KwColors.Accent else Color.Transparent)
            .onFocusChanged { focused = it.isFocused }
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Icon(tab.icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
        Text(tab.label, color = tint, fontSize = 14.5.sp, fontWeight = if (focused || selected) FontWeight.Bold else FontWeight.Medium, maxLines = 1)
    }
}
