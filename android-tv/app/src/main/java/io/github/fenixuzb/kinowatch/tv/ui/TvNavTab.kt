package io.github.fenixuzb.kinowatch.tv.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.ui.graphics.vector.ImageVector

/** [short] is for the header and the phone's title, where the full name does not fit. */
enum class TvNavTab(val label: String, val icon: ImageVector, val short: String = label) {
    MOVIES("Фильмы", Icons.Rounded.Movie),
    SERIALS("Сериалы", Icons.Rounded.LiveTv),
    CARTOONS("Мультфильмы", Icons.Rounded.ChildCare),
    UHD_4K("4K", Icons.Rounded.HighQuality),
    DOCS("Документальные", Icons.Rounded.Public),
    ANIME("Аниме", Icons.Rounded.AutoAwesome),
    SHOWS("ТВ шоу", Icons.Rounded.Tv),
    CONCERTS("Концерты", Icons.Rounded.MusicNote),
    TV("Спорт-ТВ и каналы", Icons.Rounded.Sensors, "Спорт-ТВ"),
    PICK("Что посмотреть?", Icons.Rounded.Casino),
    CATALOG("Каталог и фильтры", Icons.Rounded.GridView, "Каталог"),
    TOPS("Новинки и топы", Icons.Rounded.LocalFireDepartment, "Новинки"),
    COLLECTIONS("Подборки", Icons.Rounded.CollectionsBookmark),
    WATCHING("Я смотрю", Icons.Rounded.Visibility),
    BOOKMARKS("Закладки", Icons.Rounded.Bookmark),
    HISTORY("История просмотров", Icons.Rounded.History, "История"),
    DEVICES("Устройства и просмотр вместе", Icons.Rounded.Groups, "Устройства"),
    SETTINGS("Настройки", Icons.Rounded.Settings),
    SEARCH("Поиск", Icons.Rounded.Search),
    MORE("Ещё", Icons.Rounded.MoreHoriz), // the phone's list of everything
}

/** The front pages, in the order of the desktop app. */
val SHELVES = listOf(
    TvNavTab.MOVIES, TvNavTab.SERIALS, TvNavTab.CARTOONS, TvNavTab.UHD_4K,
    TvNavTab.DOCS, TvNavTab.ANIME, TvNavTab.SHOWS, TvNavTab.CONCERTS,
)

/** The same groups, names and order as the desktop's menu (web/src/App.tsx). */
val MENU = listOf(
    "Витрины и разделы" to SHELVES,
    "Каталог и личное" to listOf(
        TvNavTab.PICK, TvNavTab.CATALOG, TvNavTab.TOPS, TvNavTab.COLLECTIONS,
        TvNavTab.HISTORY, TvNavTab.BOOKMARKS, TvNavTab.WATCHING,
    ),
    "Прямой эфир" to listOf(TvNavTab.TV),
    "Сервис" to listOf(TvNavTab.DEVICES, TvNavTab.SETTINGS),
)
