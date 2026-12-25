package io.github.fenixuzb.kinowatch.tv

import androidx.compose.ui.graphics.toArgb
import io.github.fenixuzb.kinowatch.tv.data.DiscoverItem
import io.github.fenixuzb.kinowatch.tv.data.nextPart
import io.github.fenixuzb.kinowatch.tv.ui.components.blur
import io.github.fenixuzb.kinowatch.tv.ui.components.leadingColor
import io.github.fenixuzb.kinowatch.tv.ui.components.stopNote
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LookTest {
    private fun item(season: Int, episode: Int, at: Int, of: Int) =
        DiscoverItem(id = "1", type = "", title = "", season = season, episode = episode, watchedTime = at, duration = of)

    @Test
    fun aStoppedTitleTellsTheTimeLeft() {
        assertEquals("С1 · Э7 · осталось 43 мин", stopNote(item(1, 7, 300, 300 + 43 * 60)))
        assertEquals("осталось 1 ч 26 мин", stopNote(item(0, 0, 60, 60 + 86 * 60)))
        assertEquals("С2 · Э1", stopNote(item(2, 1, 0, 0)))
        assertEquals("", stopNote(item(0, 0, 0, 5000)))
    }

    @Test
    fun theNextPartSkipsWhatTheCatalogLacks() {
        fun part(id: String, current: Boolean = false, missing: Boolean = false) =
            DiscoverItem(id = id, type = "", title = id, current = current, missing = missing)
        assertEquals("4", listOf(part("1"), part("2", current = true), part("", missing = true), part("4")).nextPart()?.id)
        assertEquals(null, listOf(part("1"), part("2", current = true)).nextPart())
        assertEquals(null, listOf(part("1"), part("2")).nextPart())
    }

    @Test
    fun theAccentIsTheVividColourAndGreyHasNone() {
        val red = 0xFFB01010.toInt()
        val grey = 0xFF606060.toInt()
        val found = leadingColor(IntArray(400) { if (it % 4 == 0) red else grey })
        assertTrue(found.red > 0.6f && found.red > found.green * 1.5f && found.red > found.blue * 1.5f)
        assertEquals(KwColors.Neutral.toArgb(), leadingColor(IntArray(400) { grey }).toArgb())
    }

    @Test
    fun blurKeepsAFlatPictureAndSoftensAnEdge() {
        val flat = IntArray(100) { 0xFF336699.toInt() }
        blur(flat, 10, 10, 2)
        assertTrue(flat.all { it == 0xFF336699.toInt() })
        val edge = IntArray(200) { if (it % 20 < 10) 0xFF000000.toInt() else 0xFFFFFFFF.toInt() }
        blur(edge, 20, 10, 2)
        assertTrue((edge[10] and 255) in 100..200)
    }
}
