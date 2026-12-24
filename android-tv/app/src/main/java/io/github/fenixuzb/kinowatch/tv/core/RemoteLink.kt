package io.github.fenixuzb.kinowatch.tv.core

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.os.Bundle
import android.os.SystemClock
import io.github.fenixuzb.kinowatch.tv.KinoWatchTvApp
import io.github.fenixuzb.kinowatch.tv.data.RemoteCommand
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.player.PlayerActivity
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.net.Inet4Address
import java.util.UUID

/** Another device's room this one has joined. */
data class JoinedRoom(val addr: String, val name: String)

/** The open player, as the phone and the room see it. */
interface RemotePlayer {
    fun plays(id: String, season: Int, episode: Int): Boolean
    fun onCommand(command: RemoteCommand)
    fun followRoom(atOnce: Boolean)
}

/**
 * Takes commands from the phone and keeps the TV in the shared room while the
 * app is on screen and the access is switched on. The network side is the Go
 * core, internal/gui/remote.go and room.go. Everything runs on the main thread.
 */
class RemoteLink(private val app: KinoWatchTvApp) : Application.ActivityLifecycleCallbacks {
    // Kept between starts, or the room would count the TV twice after a restart.
    private val member: String by lazy {
        val sp = app.getSharedPreferences("room", Context.MODE_PRIVATE)
        sp.getString("member", null) ?: UUID.randomUUID().toString().also { sp.edit().putString("member", it).apply() }
    }
    private val started = MutableStateFlow(0)
    private var top: Activity? = null
    private var active = false
    private var host = "" // whose room it is; "" = our own
    private val joinedRoom = MutableStateFlow<JoinedRoom?>(null)
    private val peopleHere = MutableStateFlow<Int?>(null)
    val joined: StateFlow<JoinedRoom?> = joinedRoom

    /** How many are in the room; null = it does not answer. */
    val people: StateFlow<Int?> = peopleHere
    private var handledOpen = -1L
    private val sending = Mutex()
    private var unsent = 0 // reports on their way: the room's word on us is out of date

    val clock = RoomClock()
    var player: RemotePlayer? = null
        private set

    /** Somebody else is in the room. */
    val shared get() = active && (clock.state?.members ?: 0) > 1

    fun now() = SystemClock.elapsedRealtime()

    fun start() {
        app.registerActivityLifecycleCallbacks(this)
        val enabled = app.prefs.settings.map { it.remoteEnabled }.distinctUntilChanged()
        val ready = app.goCore.state.map { it is CoreState.Ready }.distinctUntilChanged()
        app.appScope.launch {
            combine(enabled, ready) { on, up -> if (up) on else null }.distinctUntilChanged()
                .collectLatest { on -> if (on != null) attempt { app.api.setRemoteAccess(on) } }
        }
        app.appScope.launch {
            combine(enabled, ready, started, joinedRoom) { on, up, screens, room ->
                if (!up || screens == 0 || (!on && room == null)) null else on to room?.addr.orEmpty()
            }.distinctUntilChanged().collectLatest { mode ->
                if (mode == null) return@collectLatest
                val (on, addr) = mode
                if (host != addr) handledOpen = -1 // the numbers of another room
                host = addr
                active = true
                try {
                    coroutineScope {
                        if (on) launch { takeCommands() }
                        launch { listenToRoom() }
                    }
                } finally {
                    active = false
                    leaveRoom()
                }
            }
        }
    }

    fun join(room: JoinedRoom?) {
        joinedRoom.value = room
    }

    fun attach(p: RemotePlayer) {
        player = p
    }

    fun detach(p: RemotePlayer) {
        if (player !== p) return
        player = null
        if (!active) return
        sendPlayer(JSONObject().put("active", false))
        // Alone, there is nothing left to share; otherwise the others go on.
        if (!shared) leaveRoom()
    }

    private suspend fun takeCommands() {
        var after = -1L
        while (true) {
            val (commands, seq) = attempt { app.api.remotePoll(after) }.getOrNull() ?: run {
                delay(2000)
                null
            } ?: continue
            after = seq
            for (c in commands) {
                if (c.type == "open") open(c.id, c.season, c.episode, position = c.position.toInt()) else player?.onCommand(c)
            }
        }
    }

    private suspend fun listenToRoom() {
        while (true) {
            val state = attempt { app.api.roomPoll(host, member, clock.state?.rev ?: -1) }.getOrNull()
            peopleHere.value = state?.members
            if (state == null) delay(3000) else take(state)
        }
    }

    private fun take(state: RoomState) {
        val known = clock.state
        if (known != null && state.rev in 1 until known.rev) return // overtaken by a newer answer
        if (unsent > 0 && (state.by == member || state.id.isEmpty())) return
        clock.set(state, now())
        if (state.id.isEmpty() || state.by == member) {
            if (state.id.isNotEmpty()) handledOpen = state.openRev
            return
        }
        val p = player
        if (state.openRev != handledOpen) {
            handledOpen = state.openRev
            if (p?.plays(state.id, state.season, state.episode) != true) {
                if (state.members > 1) open(state.id, state.season, state.episode, state.title, state.type)
                return
            }
        }
        p?.followRoom(atOnce = true)
    }

    /** Tells the room what was done here, unless it is what the room already does. */
    fun report(mine: RoomState) {
        if (!active || clock.knows(mine, now())) return
        val known = clock.state
        clock.set(
            mine.copy(rev = known?.rev ?: 0, openRev = known?.openRev ?: 0, members = known?.members ?: 1, by = member),
            now(),
        )
        unsent++
        val to = host
        app.appScope.launch {
            val answer = sending.withLock { attempt { app.api.roomReport(to, member, mine) } }
            unsent--
            answer.onSuccess { if (active && to == host) take(it) }
        }
    }

    fun sendPlayer(state: JSONObject) {
        if (active) app.appScope.launch { attempt { app.api.remoteReport(state) } }
    }

    private fun leaveRoom() {
        clock.set(null, now())
        val from = host
        app.appScope.launch { attempt { app.api.roomLeave(from, member) } }
    }

    private fun open(id: String, season: Int, episode: Int, title: String = "", type: String = "", position: Int = 0) {
        val from = top ?: return
        from.startActivity(PlayerActivity.intentFor(from, id, season, episode, title, type, position))
    }

    override fun onActivityStarted(activity: Activity) {
        top = activity
        started.value++
    }

    override fun onActivityResumed(activity: Activity) {
        top = activity
    }

    override fun onActivityStopped(activity: Activity) {
        if (top === activity) top = null
        started.value--
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit

    companion object {
        /** The TV's own address: Android hides the interfaces from the Go core. */
        fun homeAddress(context: Context): String? {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val link = cm.activeNetwork?.let(cm::getLinkProperties) ?: return null
            return link.linkAddresses.map { it.address }
                .firstOrNull { it is Inet4Address && it.isSiteLocalAddress }?.hostAddress
        }
    }
}
