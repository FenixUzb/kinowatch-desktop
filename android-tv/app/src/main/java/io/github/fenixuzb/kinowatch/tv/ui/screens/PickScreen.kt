package io.github.fenixuzb.kinowatch.tv.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fenixuzb.kinowatch.tv.data.DiscoverItem
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.data.failureText
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.components.TvPosterCard
import io.github.fenixuzb.kinowatch.tv.ui.EDGE
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors

private val TIMES = listOf(
    "episode" to "Одна серия",
    "short" to "До полутора часов",
    "evening" to "Около двух часов",
    "long" to "Весь вечер",
)
private val MOODS = listOf(
    "fun" to "Посмеяться",
    "tense" to "Пощекотать нервы",
    "deep" to "Подумать",
    "escape" to "Приключения",
    "family" to "Всей семьёй",
    "any" to "Всё равно",
)

/** "What to watch": two answers, three titles. */
@Composable
fun PickScreen(api: KinoApi, onOpenDetail: (DiscoverItem) -> Unit) {
    var time by remember { mutableStateOf("") }
    var mood by remember { mutableStateOf("") }
    var round by remember { mutableIntStateOf(0) }
    var shown by remember { mutableStateOf<List<DiscoverItem>?>(null) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val spare = remember { mutableListOf<DiscoverItem>() }
    val offered = remember { mutableListOf<String>() }

    LaunchedEffect(time, mood) {
        spare.clear()
        offered.clear()
        shown = null
    }
    LaunchedEffect(time, mood, round) {
        if (time.isEmpty() || mood.isEmpty()) return@LaunchedEffect
        error = null
        if (spare.size < 3) {
            loading = true
            attempt { api.pick(time, mood, offered) }
                .onSuccess {
                    offered += it.map { item -> item.id }
                    spare += it
                }
                .onFailure { error = failureText(it) }
            loading = false
            if (error != null) return@LaunchedEffect
        }
        shown = spare.take(3)
        repeat(minOf(3, spare.size)) { spare.removeAt(0) }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = EDGE, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item { Question("Сколько есть времени?", TIMES, time) { time = it } }
        item { Question("Какое настроение?", MOODS, mood) { mood = it } }
        item {
            when {
                error != null -> Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(error!!, color = KwColors.Error, fontSize = 15.sp)
                    TvActionButton("Повторить", icon = Icons.Rounded.Refresh, onClick = { round++ })
                }
                shown != null -> FlowRow(
                    modifier = Modifier.padding(top = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(if (PHONE) 12.dp else 20.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    shown!!.forEach { item ->
                        key(item.id) {
                            TvPosterCard(
                                item = item,
                                imgUrl = api.imgUrl(item.poster),
                                onClick = { onOpenDetail(item) },
                                width = if (PHONE) 100.dp else 154.dp,
                            )
                        }
                    }
                    if (shown!!.isEmpty()) {
                        Text("Больше ничего подходящего. Попробуйте другой ответ.", color = KwColors.TextSecondary, fontSize = 15.sp)
                    } else {
                        TvActionButton(
                            if (loading) "Подбираю…" else "Ещё три",
                            icon = Icons.Rounded.Refresh,
                            onClick = { if (!loading) round++ },
                            // Otherwise "right" jumps up into the answers.
                            modifier = Modifier.focusProperties { right = FocusRequester.Cancel },
                        )
                    }
                }
                loading -> CircularProgressIndicator(color = KwColors.Accent, modifier = Modifier.padding(24.dp))
            }
        }
    }
}

@Composable
private fun Question(title: String, options: List<Pair<String, String>>, value: String, onPick: (String) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(title, color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            options.forEach { (key, label) ->
                TvActionButton(label, active = value == key, onClick = { onPick(key) })
            }
        }
    }
}
