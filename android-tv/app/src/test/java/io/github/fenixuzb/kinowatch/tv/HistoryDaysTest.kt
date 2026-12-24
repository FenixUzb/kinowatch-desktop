package io.github.fenixuzb.kinowatch.tv

import io.github.fenixuzb.kinowatch.tv.data.DiscoverItem
import io.github.fenixuzb.kinowatch.tv.data.Page
import io.github.fenixuzb.kinowatch.tv.ui.MENU
import io.github.fenixuzb.kinowatch.tv.ui.TvNavTab
import io.github.fenixuzb.kinowatch.tv.ui.components.Feed
import io.github.fenixuzb.kinowatch.tv.ui.components.daysOf
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class HistoryDaysTest {
    private fun item(id: Int, at: Long = 0) = DiscoverItem(id = "$id", type = "movie", title = "", watchedAt = at)

    @Test
    fun historyIsSplitByDay() {
        val noon = 1_766_664_000L
        val days = daysOf(listOf(item(1, noon), item(2, noon - 60), item(3, noon - 86_400)))
        assertEquals(listOf(listOf("1", "2"), listOf("3")), days.map { d -> d.second.map { it.id } })
    }

    @Test
    fun pagesJoinWithoutRepeatsAndSurviveRefresh() = runBlocking {
        val pages = mapOf(1 to listOf(1, 2, 3), 2 to listOf(3, 4))
        val feed = Feed({ it.id }) { p: Int -> Page(pages.getValue(p).map { item(it) }, p < 2) }
        feed.refresh()
        feed.more()
        assertEquals(listOf("1", "2", "3", "4"), feed.items.map { it.id })
        assertEquals(false, feed.hasMore)
        feed.refresh()
        assertEquals(4, feed.items.size)
    }

    @Test
    fun everySectionIsInTheMenuOnce() {
        val listed = MENU.flatMap { it.second }
        assertEquals((TvNavTab.entries - TvNavTab.SEARCH - TvNavTab.MORE).toSet(), listed.toSet())
        assertEquals(listed.size, listed.toSet().size)
    }
}
