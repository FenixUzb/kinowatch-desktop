package io.github.fenixuzb.kinowatch.tv.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.ui.graphics.vector.ImageVector

enum class TvNavTab(val label: String, val icon: ImageVector) {
    MOVIES("Фильмы", Icons.Rounded.Movie),
    SERIALS("Сериалы", Icons.Rounded.LiveTv),
    PICK("Что посмотреть?", Icons.Rounded.Casino),
    WATCHING("Я смотрю", Icons.Rounded.Visibility),
    UHD_4K("4K", Icons.Rounded.HighQuality),
    CARTOONS("Мультфильмы", Icons.Rounded.ChildCare),
    ANIME("Аниме", Icons.Rounded.AutoAwesome),
    DOCS("Документальные", Icons.Rounded.Public),
    COLLECTIONS("Подборки", Icons.Rounded.CollectionsBookmark),
    BOOKMARKS("Закладки", Icons.Rounded.Bookmark),
    SEARCH("Поиск", Icons.Rounded.Search),
    TV("Спорт-ТВ", Icons.Rounded.Tv),
    SETTINGS("Настройки", Icons.Rounded.Settings),
    MORE("Ещё", Icons.Rounded.MoreHoriz), // the phone's list of the rest
}
