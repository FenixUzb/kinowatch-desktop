package io.github.fenixuzb.kinowatch.tv

import io.github.fenixuzb.kinowatch.tv.data.DiscoverEpisode
import io.github.fenixuzb.kinowatch.tv.data.episodeToContinue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ResumeTest {
    private fun ep(season: Int, episode: Int, watched: Boolean = false, at: Int = 0) =
        DiscoverEpisode(season = season, episode = episode, title = "", watched = watched, watchedTime = at)

    private fun pick(vararg list: DiscoverEpisode) =
        episodeToContinue(list.toList())?.let { it.season to it.episode }

    @Test
    fun picksTheEpisodeToContinue() {
        assertNull(pick())
        assertEquals(1 to 1, pick(ep(0, 1), ep(1, 1), ep(1, 2)))
        assertEquals(2 to 2, pick(ep(1, 1), ep(2, 1, watched = true), ep(2, 2, at = 45)))
        assertEquals(1 to 3, pick(ep(1, 1), ep(1, 2, watched = true), ep(1, 3)))
        assertEquals(1 to 2, pick(ep(1, 1, watched = true), ep(1, 2, watched = true)))
    }
}
