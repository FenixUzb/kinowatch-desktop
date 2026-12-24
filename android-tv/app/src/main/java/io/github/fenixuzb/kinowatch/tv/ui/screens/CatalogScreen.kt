package io.github.fenixuzb.kinowatch.tv.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.RestartAlt
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import io.github.fenixuzb.kinowatch.tv.data.DiscoverItem
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import io.github.fenixuzb.kinowatch.tv.data.NamedRef
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.ui.components.PosterGrid
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.components.rememberItems
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlinx.coroutines.delay
import java.util.Calendar

/** The site's categories; anime and sport are genres that span several types (web/src/categories.tsx). */
private class Category(val key: String, val label: String, val type: String, val genre: String = "")

private val CATEGORIES = listOf(
    Category("movie", "Фильмы", "movie"),
    Category("serial", "Сериалы", "serial"),
    Category("anime", "Аниме", "", "25"),
    Category("concert", "Концерты", "concert"),
    Category("documovie", "Докуфильмы", "documovie"),
    Category("docuserial", "Докусериалы", "docuserial"),
    Category("tvshow", "ТВ-шоу", "tvshow"),
    Category("sport", "Спорт", "", "20,71"),
)

private val SORTS = listOf(
    "created-" to "Новое",
    "updated-" to "По обновлению",
    "year-" to "Год",
    "rating-" to "По рейтингу",
    "views-" to "По просмотрам",
    "watchers-" to "По зрителям",
)

private val RATINGS = listOf("0" to "Любой", "6" to "6+", "7" to "7+", "8" to "8+", "9" to "9+")

private data class Filter(
    val category: String = "",
    val genre: NamedRef = NamedRef("", ""),
    val country: NamedRef = NamedRef("", ""),
    val sort: String = "created-",
    val years: String = "",
    val kp: String = "0",
    val imdb: String = "0",
    val ac3: Boolean = false,
    val subtitles: Boolean = false,
)

/** "2010-2019" and the like; an open end is empty. */
private fun yearRanges(): List<Pair<String, String>> {
    val now = Calendar.getInstance().get(Calendar.YEAR)
    return listOf(
        "" to "Любой", "${now - 2}-" to "Последние 2 года", "2020-" to "2020-е", "2010-2019" to "2010-е",
        "2000-2009" to "2000-е", "1990-1999" to "1990-е", "-1989" to "До 1990 года",
    )
}

// Outlives the section, so that a look elsewhere does not undo the choice.
private var filter by mutableStateOf(Filter())

private enum class Picker { SORT, GENRE, COUNTRY, YEARS, KP, IMDB }

@Composable
fun CatalogScreen(api: KinoApi, onOpenDetail: (DiscoverItem) -> Unit) {
    val f = filter
    val category = CATEGORIES.firstOrNull { it.key == f.category }
    var picker by remember { mutableStateOf<Picker?>(null) }
    var genres by remember { mutableStateOf<List<NamedRef>>(emptyList()) }
    var countries by remember { mutableStateOf<List<NamedRef>>(emptyList()) }

    LaunchedEffect(category) {
        genres = emptyList()
        if (category != null && category.type.isNotEmpty()) genres = again { api.genres(category.type) }
    }
    LaunchedEffect(Unit) { countries = again { api.countries() } }

    val feed = rememberItems(f) { page ->
        api.discoverItems(
            type = category?.type.orEmpty(),
            genre = category?.genre.orEmpty().ifEmpty { f.genre.id },
            country = f.country.id,
            sort = f.sort,
            yearFrom = f.years.substringBefore('-').toIntOrNull() ?: 0,
            yearTo = f.years.substringAfter('-', "").toIntOrNull() ?: 0,
            kpFrom = f.kp.toDouble().takeIf { it > 0 },
            imdbFrom = f.imdb.toDouble().takeIf { it > 0 },
            ac3 = f.ac3,
            subtitles = f.subtitles,
            page = page,
        )
    }
    PosterGrid(feed, api, "Ничего не найдено", onOpenDetail) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Choices(listOf("" to "Все") + CATEGORIES.map { it.key to it.label }, f.category) {
                filter = f.copy(category = it, genre = NamedRef("", ""))
            }
            val name = { list: List<Pair<String, String>>, key: String -> list.first { it.first == key }.second }
            LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(horizontal = 4.dp)) {
                item("sort") { TvActionButton("Сортировка: ${name(SORTS, f.sort)}", onClick = { picker = Picker.SORT }) }
                if (genres.isNotEmpty()) item("genre") {
                    TvActionButton("Жанр: ${f.genre.title.ifEmpty { "все" }}", active = f.genre.id.isNotEmpty(), onClick = { picker = Picker.GENRE })
                }
                item("country") {
                    TvActionButton("Страна: ${f.country.title.ifEmpty { "все" }}", active = f.country.id.isNotEmpty(), onClick = { picker = Picker.COUNTRY })
                }
                item("years") { TvActionButton("Год: ${name(yearRanges(), f.years).lowercase()}", active = f.years.isNotEmpty(), onClick = { picker = Picker.YEARS }) }
                item("kp") { TvActionButton("КиноПоиск: ${name(RATINGS, f.kp).lowercase()}", active = f.kp != "0", onClick = { picker = Picker.KP }) }
                item("imdb") { TvActionButton("IMDb: ${name(RATINGS, f.imdb).lowercase()}", active = f.imdb != "0", onClick = { picker = Picker.IMDB }) }
                item("ac3") { TvActionButton("Звук AC3", active = f.ac3, onClick = { filter = f.copy(ac3 = !f.ac3) }) }
                item("subs") { TvActionButton("С субтитрами", active = f.subtitles, onClick = { filter = f.copy(subtitles = !f.subtitles) }) }
                // The last one, so that the others stay in place when it appears.
                if (f != Filter(category = f.category)) item("reset") {
                    TvActionButton("Сбросить фильтры", icon = Icons.Rounded.RestartAlt, onClick = { filter = Filter(category = f.category) })
                }
            }
        }
    }

    val close = { picker = null }
    fun refs(all: String, list: List<NamedRef>) = listOf("" to all) + list.map { it.id to it.title }
    fun ref(list: List<NamedRef>, id: String) = list.firstOrNull { it.id == id } ?: NamedRef("", "")
    when (picker) {
        Picker.SORT -> PickDialog("Сортировка", SORTS, f.sort, close) { filter = f.copy(sort = it) }
        Picker.GENRE -> PickDialog("Жанр", refs("Все жанры", genres), f.genre.id, close) { filter = f.copy(genre = ref(genres, it)) }
        Picker.COUNTRY -> PickDialog("Страна", refs("Все страны", countries), f.country.id, close) { filter = f.copy(country = ref(countries, it)) }
        Picker.YEARS -> PickDialog("Год выхода", yearRanges(), f.years, close) { filter = f.copy(years = it) }
        Picker.KP -> PickDialog("Рейтинг КиноПоиска", RATINGS, f.kp, close) { filter = f.copy(kp = it) }
        Picker.IMDB -> PickDialog("Рейтинг IMDb", RATINGS, f.imdb, close) { filter = f.copy(imdb = it) }
        null -> Unit
    }
}

/** The lists of genres and countries have no error of their own to show: they just keep trying. */
private suspend fun again(load: suspend () -> List<NamedRef>): List<NamedRef> {
    while (true) {
        attempt { load() }.onSuccess { return it }
        delay(4000)
    }
}

/** A window of its own: the keys inside it do not reach the screen below. */
@Composable
private fun PickDialog(title: String, options: List<Pair<String, String>>, value: String, onClose: () -> Unit, onPick: (String) -> Unit) {
    val at = options.indexOfFirst { it.first == value }.coerceAtLeast(0)
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        withFrameNanos { }
        runCatching { focus.requestFocus() }
    }
    Dialog(onDismissRequest = onClose) {
        Column(
            Modifier
                .widthIn(max = 420.dp)
                .fillMaxWidth()
                .heightIn(max = 460.dp)
                .clip(RoundedCornerShape(24.dp))
                .background(Color(0xFF10151E))
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(title, color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 6.dp))
            LazyColumn(
                state = rememberLazyListState((at - 2).coerceAtLeast(0)),
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                itemsIndexed(options, key = { _, o -> o.first }) { i, (key, label) ->
                    TvActionButton(
                        label,
                        icon = if (i == at) Icons.Rounded.Check else null,
                        active = i == at,
                        onClick = {
                            onPick(key)
                            onClose()
                        },
                        modifier = Modifier.fillMaxWidth().then(if (i == at) Modifier.focusRequester(focus) else Modifier),
                    )
                }
            }
        }
    }
}

/** The site's own charts. They take one content type or several, and nothing else. */
@Composable
fun TopsScreen(api: KinoApi, onOpenDetail: (DiscoverItem) -> Unit) {
    val types = CATEGORIES.filter { it.type.isNotEmpty() }.map { it.type to it.label }
    val all = types.joinToString(",") { it.first }
    var kind by rememberSaveable { mutableStateOf("fresh") }
    var type by rememberSaveable { mutableStateOf(all) }
    val feed = rememberItems(kind to type) { api.discoverTop(kind, type, it) }
    PosterGrid(feed, api, "В этом топе сейчас пусто", onOpenDetail) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Choices(listOf("fresh" to "Новое", "hot" to "Горячее", "popular" to "Популярное"), kind) { kind = it }
            Choices(listOf(all to "Все") + types, type) { type = it }
        }
    }
}
