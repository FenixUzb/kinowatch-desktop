package io.github.fenixuzb.kinowatch.tv.core

import kotlin.math.abs

/** What the room plays (internal/gui/room.go). */
data class RoomState(
    val rev: Long = 0,
    val openRev: Long = 0,
    val by: String = "",
    val members: Int = 0,
    val id: String = "",
    val season: Int = 0,
    val episode: Int = 0,
    val title: String = "",
    val type: String = "",
    val paused: Boolean = false,
    val position: Double = 0.0,
    val rate: Double = 1.0,
)

/** Where the room is right now. Times are in milliseconds of any steady clock. */
class RoomClock {
    var state: RoomState? = null
        private set
    private var at = 0L

    fun set(next: RoomState?, now: Long) {
        state = next
        at = now
    }

    fun position(now: Long): Double {
        val s = state ?: return 0.0
        return if (s.paused) s.position else s.position + (now - at) / 1000.0 * s.rate
    }

    fun plays(id: String, season: Int, episode: Int): Boolean {
        val s = state ?: return false
        return s.id == id && s.season == season && s.episode == episode
    }

    /** True when the room already does this, so that nothing is echoed back. */
    fun knows(mine: RoomState, now: Long): Boolean {
        val s = state ?: return false
        return plays(mine.id, mine.season, mine.episode) && s.paused == mine.paused &&
            abs(s.rate - mine.rate) < 0.01 && abs(position(now) - mine.position) < SAME_SECOND
    }

    companion object {
        const val SAME_SECOND = 1.2
    }
}
