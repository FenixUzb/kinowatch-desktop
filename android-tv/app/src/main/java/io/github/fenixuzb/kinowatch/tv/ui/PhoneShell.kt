package io.github.fenixuzb.kinowatch.tv.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fenixuzb.kinowatch.tv.ui.components.TvTabPill
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors

private val HOME = listOf(TvNavTab.MOVIES, TvNavTab.SERIALS, TvNavTab.UHD_4K, TvNavTab.CARTOONS, TvNavTab.ANIME, TvNavTab.DOCS)
private val BOTTOM = listOf(TvNavTab.MOVIES, TvNavTab.SEARCH, TvNavTab.WATCHING, TvNavTab.BOOKMARKS, TvNavTab.MORE)
private val MORE = listOf(TvNavTab.PICK, TvNavTab.COLLECTIONS, TvNavTab.TV, TvNavTab.SETTINGS)

/** Where the Back gesture goes from a section; null leaves the app. */
fun phoneParent(tab: TvNavTab): TvNavTab? = when (tab) {
    TvNavTab.MOVIES -> null
    in MORE -> TvNavTab.MORE
    else -> TvNavTab.MOVIES
}

/** The phone's frame: section chips above, the thumb's bar below. */
@Composable
fun PhoneShell(activeTab: TvNavTab, incognito: Boolean, onSelectTab: (TvNavTab) -> Unit, content: @Composable () -> Unit) {
    val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            if (activeTab in HOME) {
                LazyRow(
                    modifier = Modifier.weight(1f),
                    contentPadding = PaddingValues(horizontal = EDGE),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(HOME, key = { it.name }) { tab ->
                        TvTabPill(tab.label, selected = tab == activeTab, onClick = { onSelectTab(tab) })
                    }
                }
            } else {
                Text(
                    activeTab.label,
                    color = Color.White,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.ExtraBold,
                    modifier = Modifier.weight(1f).padding(horizontal = EDGE),
                )
            }
            if (incognito) {
                Icon(
                    Icons.Rounded.VisibilityOff,
                    contentDescription = "Инкогнито",
                    tint = KwColors.Warning,
                    modifier = Modifier.padding(horizontal = 12.dp).size(20.dp),
                )
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (activeTab == TvNavTab.MORE) MoreScreen(onSelectTab) else content()
        }
        if (!typing) {
            NavigationBar(containerColor = KwColors.BgRaised, windowInsets = WindowInsets(0)) {
                BOTTOM.forEach { tab ->
                    val home = tab == TvNavTab.MOVIES
                    NavigationBarItem(
                        selected = activeTab == tab || home && activeTab in HOME || tab == TvNavTab.MORE && activeTab in MORE,
                        onClick = { onSelectTab(tab) },
                        icon = { Icon(if (home) Icons.Rounded.Home else tab.icon, contentDescription = null) },
                        label = { Text(if (home) "Главная" else tab.label, fontSize = 11.sp, maxLines = 1) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = KwColors.OnAccent,
                            selectedTextColor = KwColors.AccentBright,
                            indicatorColor = KwColors.Accent,
                            unselectedIconColor = KwColors.TextSecondary,
                            unselectedTextColor = KwColors.TextSecondary,
                        ),
                    )
                }
            }
        }
    }
}

@Composable
private fun MoreScreen(onSelectTab: (TvNavTab) -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = EDGE),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        MORE.forEach { tab ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(KwColors.Card)
                    .clickable { onSelectTab(tab) }
                    .padding(horizontal = 18.dp, vertical = 18.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Icon(tab.icon, contentDescription = null, tint = KwColors.Accent, modifier = Modifier.size(24.dp))
                Text(tab.label, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}
