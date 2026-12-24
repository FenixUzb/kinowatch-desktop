package io.github.fenixuzb.kinowatch.tv

import io.github.fenixuzb.kinowatch.tv.core.RoomClock
import io.github.fenixuzb.kinowatch.tv.core.RoomState
import io.github.fenixuzb.kinowatch.tv.core.WatchNextStep
import io.github.fenixuzb.kinowatch.tv.core.watchNextStep
import io.github.fenixuzb.kinowatch.tv.data.DiscoverEpisode
import io.github.fenixuzb.kinowatch.tv.player.passiveUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TogetherTest {
    private val film = RoomState(rev = 1, id = "7", position = 100.0)

    @Test
    fun theRoomRunsOnAndOnlyTheViewersActionsAreReported() {
        val clock = RoomClock()
        assertFalse(clock.knows(film, 0))
        clock.set(film, 1_000)
        assertEquals(105.0, clock.position(6_000), 0.001)
        assertTrue(clock.knows(film.copy(position = 105.5), 6_000))
        assertFalse(clock.knows(film.copy(position = 105.5, paused = true), 6_000))
        assertFalse(clock.knows(film.copy(position = 300.0), 6_000))
        assertFalse(clock.knows(film.copy(position = 105.5, episode = 2, season = 1), 6_000))
        clock.set(film.copy(paused = true), 1_000)
        assertEquals(100.0, clock.position(60_000), 0.001)
    }

    @Test
    fun theLauncherRowOffersWhatComesNext() {
        val next = DiscoverEpisode(season = 1, episode = 2, title = "")
        val hour = 3_600_000L
        assertEquals(WatchNextStep.Leave, watchNextStep(20_000, hour, null, next))
        assertEquals(WatchNextStep.Continue, watchNextStep(600_000, hour, null, next))
        assertEquals(WatchNextStep.Next(next), watchNextStep(hour - 60_000, hour, null, next))
        assertEquals(WatchNextStep.Next(next), watchNextStep(3_300_000, hour, 3_290_000, next))
        assertEquals(WatchNextStep.Remove, watchNextStep(hour, hour, null, null))
        assertEquals(WatchNextStep.Leave, watchNextStep(600_000, -1, null, null))
    }

    @Test
    fun previewsDoNotMoveTheReadAhead() {
        assertEquals("http://h/api/hls?p=1&u=x", passiveUrl("http://h/api/hls?u=x"))
        assertEquals("http://h/api/hls?p=1&u=x", passiveUrl(passiveUrl("http://h/api/hls?u=x")))
    }
}
