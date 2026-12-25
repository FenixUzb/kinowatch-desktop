package io.github.fenixuzb.kinowatch.tv.data

import io.github.fenixuzb.kinowatch.tv.core.RoomState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dispatcher
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import io.github.fenixuzb.kinowatch.tv.BuildConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder

class KinoApi(
    private val http: OkHttpClient,
    private val baseUrlProvider: () -> String,
) {
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    fun baseUrl(): String = baseUrlProvider()

    fun imgUrl(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        if (raw.startsWith("http://127.0.0.1")) return raw
        return "${baseUrl()}/api/img?u=${enc(raw)}"
    }

    fun absoluteProxyUrl(pathOrUrl: String): String {
        if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) return pathOrUrl
        return "${baseUrl()}$pathOrUrl"
    }

    private fun enc(v: String): String = URLEncoder.encode(v, "UTF-8")

    private suspend fun getJson(path: String): JSONObject = withContext(Dispatchers.IO) {
        val req = Request.Builder().url("${baseUrl()}$path").get().build()
        http.newCall(req).execute().use { resp ->
            val body = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                val msg = runCatching { JSONObject(body).optString("error") }.getOrNull()
                throw IllegalStateException(if (!msg.isNullOrBlank()) msg else "HTTP ${resp.code}")
            }
            if (body.isBlank()) JSONObject() else JSONObject(body)
        }
    }

    private suspend fun postJson(path: String, payload: JSONObject? = null): JSONObject = withContext(Dispatchers.IO) {
        val rb = (payload?.toString() ?: "{}").toRequestBody(jsonMedia)
        val req = Request.Builder().url("${baseUrl()}$path").post(rb).build()
        http.newCall(req).execute().use { resp ->
            val body = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                val msg = runCatching { JSONObject(body).optString("error") }.getOrNull()
                throw IllegalStateException(if (!msg.isNullOrBlank()) msg else "HTTP ${resp.code}")
            }
            if (body.isBlank()) JSONObject() else JSONObject(body)
        }
    }

    private suspend fun putJson(path: String, payload: JSONObject): JSONObject = withContext(Dispatchers.IO) {
        val rb = payload.toString().toRequestBody(jsonMedia)
        val req = Request.Builder().url("${baseUrl()}$path").put(rb).build()
        http.newCall(req).execute().use { resp ->
            val body = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                val msg = runCatching { JSONObject(body).optString("error") }.getOrNull()
                throw IllegalStateException(if (!msg.isNullOrBlank()) msg else "HTTP ${resp.code}")
            }
            if (body.isBlank()) JSONObject() else JSONObject(body)
        }
    }

    // Long polls have connections of their own, so that they take none from the
    // posters, and end at once when their caller is cancelled.
    private val polls by lazy { http.newBuilder().dispatcher(Dispatcher()).build() }

    private suspend fun pollJson(path: String): JSONObject {
        val call = polls.newCall(Request.Builder().url("${baseUrl()}$path").get().build())
        return suspendCancellableCoroutine { cont ->
            cont.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) = cont.resumeWith(Result.failure(e))
                override fun onResponse(call: Call, response: Response) = cont.resumeWith(
                    runCatching {
                        response.use {
                            check(it.isSuccessful) { "HTTP ${it.code}" }
                            JSONObject(it.body?.string().orEmpty())
                        }
                    },
                )
            })
        }
    }

    /** Opens or closes the phone remote to the home network; null = it did not open. */
    suspend fun setRemoteAccess(enabled: Boolean): RemoteAccess? {
        val o = postJson("/api/remote/access", JSONObject().put("enabled", enabled))
        return if (o.optBoolean("enabled")) RemoteAccess(o.optInt("port"), o.optString("path")) else null
    }

    suspend fun remoteCode(): String = postJson("/api/remote/code").optString("code")

    suspend fun remotePoll(after: Long): Pair<List<RemoteCommand>, Long> {
        val o = pollJson("/api/remote/poll?after=$after&wait=20")
        val arr = o.optJSONArray("commands") ?: JSONArray()
        val commands = List(arr.length()) { i ->
            val c = arr.getJSONObject(i)
            RemoteCommand(
                type = c.optString("type"),
                id = c.optString("id"),
                season = c.optInt("season"),
                episode = c.optInt("episode"),
                position = c.optDouble("position", 0.0),
                value = c.optString("value"),
            )
        }
        return commands to o.optLong("seq")
    }

    suspend fun remoteReport(player: JSONObject) {
        postJson("/api/remote/state", player)
    }

    /** [host] is the paired device whose room it is; "" is the room of this one. */
    private fun roomUrl(host: String, member: String) =
        "/api/room?member=$member&name=${enc(ROOM_NAME)}" + if (host.isEmpty()) "" else "&host=${enc(host)}"

    suspend fun roomPoll(host: String, member: String, since: Long): RoomState =
        parseRoom(pollJson("${roomUrl(host, member)}&since=$since&wait=20"))

    suspend fun roomReport(host: String, member: String, s: RoomState): RoomState = parseRoom(
        postJson(
            roomUrl(host, member),
            JSONObject().put("id", s.id).put("season", s.season).put("episode", s.episode)
                .put("title", s.title).put("type", s.type).put("paused", s.paused)
                .put("position", s.position).put("rate", s.rate),
        ),
    )

    suspend fun roomLeave(host: String, member: String) = delete(roomUrl(host, member))

    private fun parseRoom(o: JSONObject) = RoomState(
        rev = o.optLong("rev"),
        openRev = o.optLong("openRev"),
        by = o.optString("by"),
        members = o.optJSONArray("members")?.length() ?: 0,
        id = o.optString("id"),
        season = o.optInt("season"),
        episode = o.optInt("episode"),
        title = o.optString("title"),
        type = o.optString("type"),
        paused = o.optBoolean("paused"),
        position = o.optDouble("position", 0.0),
        rate = o.optDouble("rate", 1.0).takeIf { it > 0 } ?: 1.0,
    )

    suspend fun pick(time: String, mood: String, skip: List<String>): List<DiscoverItem> =
        parseItems(getJson("/api/discover/pick?time=$time&mood=$mood&skip=${skip.joinToString(",")}").optJSONArray("items"))

    suspend fun kpStatus(): KpStatus = parseKpStatus(getJson("/api/kp/status"))
    suspend fun kpLogin(): KpStatus = parseKpStatus(postJson("/api/kp/login"))
    suspend fun kpLogout(): KpStatus = parseKpStatus(postJson("/api/kp/logout"))

    suspend fun kpUser(): KpUser {
        val o = getJson("/api/kp/user")
        return KpUser(
            username = o.optString("username"),
            avatar = o.optString("avatar"),
            subscriptionActive = o.optBoolean("subscriptionActive", false),
            subscriptionDays = o.optInt("subscriptionDays", 0),
        )
    }

    suspend fun discoverTop(kind: String, type: String = "", page: Int = 1): Page<DiscoverItem> {
        val q = StringBuilder("/api/discover/top?kind=${enc(kind)}&page=$page")
        if (type.isNotBlank()) q.append("&type=${enc(type)}")
        return parsePage(getJson(q.toString()))
    }

    suspend fun discoverItems(
        type: String = "",
        sort: String = "",
        genre: String = "",
        kpFrom: Double? = null,
        imdbFrom: Double? = null,
        country: String = "",
        yearFrom: Int = 0,
        yearTo: Int = 0,
        ac3: Boolean = false,
        subtitles: Boolean = false,
        page: Int = 1,
    ): Page<DiscoverItem> {
        val q = StringBuilder("/api/discover/items?page=$page")
        if (type.isNotBlank()) q.append("&type=${enc(type)}")
        if (sort.isNotBlank()) q.append("&sort=${enc(sort)}")
        if (genre.isNotBlank()) q.append("&genre=${enc(genre)}")
        if (kpFrom != null) q.append("&kpFrom=$kpFrom")
        if (imdbFrom != null) q.append("&imdbFrom=$imdbFrom")
        if (country.isNotBlank()) q.append("&country=${enc(country)}")
        if (yearFrom > 0) q.append("&yearFrom=$yearFrom")
        if (yearTo > 0) q.append("&yearTo=$yearTo")
        if (ac3) q.append("&ac3=1")
        if (subtitles) q.append("&subtitles=1")
        return parsePage(getJson(q.toString()))
    }

    suspend fun discoverSearch(query: String, page: Int = 1): Page<DiscoverItem> {
        val o = getJson("/api/discover/search?q=${enc(query)}&page=$page")
        return parsePage(o)
    }

    suspend fun discoverWatching(subscribed: Boolean = true, type: String = "serials", page: Int = 1): Page<DiscoverItem> {
        val sub = if (subscribed) 1 else 0
        return parsePage(getJson("/api/discover/watching?type=${enc(type)}&subscribed=$sub&page=$page"))
    }

    suspend fun discoverHistory(page: Int = 1): Page<DiscoverItem> {
        return parsePage(getJson("/api/discover/history?page=$page"))
    }

    /** The endpoint has no "more" flag: an empty page is the end. */
    suspend fun discoverCollections(sort: String = "", page: Int = 1): Page<DiscoverCollection> {
        val arr = getJson("/api/discover/collections?sort=${enc(sort)}&page=$page").optJSONArray("items") ?: JSONArray()
        val items = List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            DiscoverCollection(id = o.optString("id"), title = o.optString("title"), poster = o.optString("poster"))
        }
        return Page(items, items.isNotEmpty() && page < 25)
    }

    suspend fun genres(type: String): List<NamedRef> = parseRefs(getJson("/api/discover/genres?type=${enc(type)}"))
    suspend fun countries(): List<NamedRef> = parseRefs(getJson("/api/discover/countries"))

    /** The other KinoWatch devices; with [ip], this device's own address, the home network is searched too. */
    suspend fun devices(ip: String? = null): List<HomeDevice> {
        val arr = getJson("/api/devices" + if (ip != null) "?scan=1&ip=${enc(ip)}" else "").optJSONArray("items") ?: JSONArray()
        return List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            HomeDevice(o.optString("addr"), o.optString("name"), o.optBoolean("tv"), o.optBoolean("paired"), o.optBoolean("online"))
        }
    }

    suspend fun pairDevice(addr: String, code: String) {
        postJson("/api/devices/pair", JSONObject().put("addr", addr).put("code", code))
    }

    suspend fun forgetDevice(addr: String) = delete("/api/devices?addr=${enc(addr)}")

    private suspend fun delete(path: String) {
        withContext(Dispatchers.IO) {
            http.newCall(Request.Builder().url("${baseUrl()}$path").delete().build()).execute().close()
        }
    }

    suspend fun discoverCollectionItems(id: String, page: Int = 1): Page<DiscoverItem> {
        return parsePage(getJson("/api/discover/collection?id=${enc(id)}&page=$page"))
    }

    suspend fun discoverBookmarks(): List<DiscoverBookmark> {
        val arr = getJson("/api/discover/bookmarks").optJSONArray("items") ?: return emptyList()
        return List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            DiscoverBookmark(
                id = o.optString("id"),
                title = o.optString("title"),
                count = o.optInt("count", 0),
            )
        }
    }

    suspend fun discoverBookmarkItems(id: String, page: Int = 1): Page<DiscoverItem> {
        return parsePage(getJson("/api/discover/bookmark?id=${enc(id)}&page=$page"))
    }

    suspend fun itemBookmarks(id: String): Pair<List<DiscoverBookmark>, Set<String>> {
        val o = getJson("/api/discover/item-bookmarks?id=${enc(id)}")
        val fArr = o.optJSONArray("folders")
        val folders = if (fArr != null) {
            List(fArr.length()) { i ->
                val f = fArr.getJSONObject(i)
                DiscoverBookmark(f.optString("id"), f.optString("title"), f.optInt("count", 0))
            }
        } else emptyList()
        val mArr = o.optJSONArray("memberIds")
        val members = buildSet {
            if (mArr != null) {
                for (i in 0 until mArr.length()) add(mArr.optString(i))
            }
        }
        return folders to members
    }

    suspend fun toggleBookmark(id: String, folderId: String): Boolean {
        val body = JSONObject().put("id", id).put("folderId", folderId)
        return postJson("/api/discover/bookmarks/toggle", body).optBoolean("exists", false)
    }

    suspend fun toggleWatchlist(id: String): Boolean {
        val body = JSONObject().put("id", id)
        return postJson("/api/discover/watchlist/toggle", body).optBoolean("watching", false)
    }

    suspend fun voteItem(id: String, like: Int): Boolean {
        val body = JSONObject().put("id", id).put("like", like)
        return postJson("/api/discover/vote", body).optBoolean("voted", false)
    }

    suspend fun discoverItem(id: String): DiscoverDetail {
        val o = getJson("/api/discover/item?id=${enc(id)}")
        val base = parseItem(o)
        val seasonsArr = o.optJSONArray("seasons")
        val seasons = if (seasonsArr != null) {
            List(seasonsArr.length()) { i ->
                val so = seasonsArr.getJSONObject(i)
                val epsArr = so.optJSONArray("episodes")
                val eps = if (epsArr != null) {
                    List(epsArr.length()) { j ->
                        val eo = epsArr.getJSONObject(j)
                        DiscoverEpisode(
                            id = eo.optInt("id", 0),
                            season = eo.optInt("season", so.optInt("number", 1)),
                            episode = eo.optInt("episode", j + 1),
                            title = eo.optString("title"),
                            thumbnail = eo.optString("thumbnail"),
                            duration = eo.optInt("duration", 0),
                            watchedTime = eo.optInt("watchedTime", 0),
                            watched = eo.optBoolean("watched", false),
                        )
                    }
                } else emptyList()
                DiscoverSeason(number = so.optInt("number", i + 1), episodes = eps)
            }
        } else emptyList()

        val qualities = parseStringList(o.optJSONArray("qualities"))
        val countries = parseStringList(o.optJSONArray("countries"))
        val audiosArr = o.optJSONArray("audios")
        val audios = if (audiosArr != null) {
            List(audiosArr.length()) { i -> audiosArr.getJSONObject(i).optString("label") }.filter { it.isNotBlank() }
        } else emptyList()

        return DiscoverDetail(
            item = base,
            director = o.optString("director"),
            cast = o.optString("cast"),
            countries = countries,
            durationMin = o.optInt("durationMin", 0),
            seasons = seasons,
            qualities = qualities,
            audios = audios,
        )
    }

    suspend fun discoverSimilar(id: String): List<DiscoverItem> {
        return parseItems(getJson("/api/discover/similar?id=${enc(id)}").optJSONArray("items"))
    }

    suspend fun discoverSeries(id: String): List<DiscoverItem> {
        return parseItems(getJson("/api/discover/series?id=${enc(id)}").optJSONArray("items"))
    }

    suspend fun discoverTV(): List<TvChannel> {
        val arr = getJson("/api/discover/tv").optJSONArray("items") ?: return emptyList()
        return List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            TvChannel(
                id = o.optString("id"),
                name = o.optString("name"),
                current = o.optString("current"),
                logo = o.optString("logo"),
                playUrl = o.optString("playUrl"),
            )
        }
    }

    suspend fun stream(id: String, season: Int = 0, episode: Int = 0): StreamInfo {
        val q = StringBuilder("/api/discover/stream?id=${enc(id)}")
        if (season > 0) q.append("&season=$season")
        if (episode > 0) q.append("&episode=$episode")
        val o = getJson(q.toString())
        val subsArr = o.optJSONArray("subtitles")
        val subs = if (subsArr != null) {
            List(subsArr.length()) { i ->
                val so = subsArr.getJSONObject(i)
                StreamSubtitle(
                    lang = so.optString("lang"),
                    label = so.optString("label"),
                    url = absoluteProxyUrl(so.optString("url")),
                )
            }
        } else emptyList()

        return StreamInfo(
            playUrl = absoluteProxyUrl(o.optString("playUrl")),
            title = o.optString("title"),
            resumeTime = o.optInt("resumeTime", 0),
            duration = o.optInt("duration", 0),
            imdbId = o.optString("imdbId"),
            mediaId = o.optInt("mediaId", 0),
            subtitles = subs,
        )
    }

    suspend fun markTime(id: String, timeSec: Int, season: Int = 0, episode: Int = 0) {
        val body = JSONObject()
            .put("id", id)
            .put("time", timeSec.coerceAtLeast(0))
            .put("season", season)
            .put("episode", episode)
        runCatching { postJson("/api/discover/marktime", body) }
    }

    /** Keeps the read-ahead going, see internal/gui/prefetch.go; null = no answer. */
    suspend fun prefetchFollow(limitMb: Long, aheadSec: Int): ReadAhead? = attempt {
        val o = postJson("/api/hls/prefetch", JSONObject().put("follow", true).put("limitMb", limitMb).put("aheadSec", aheadSec))
        ReadAhead(
            untilSec = o.optDouble("untilSec", 0.0),
            bytes = o.optLong("bytes", 0L),
            active = o.optBoolean("active"),
            complete = o.optBoolean("complete"),
            capped = o.optBoolean("capped"),
        )
    }.getOrNull()

    suspend fun prefetchStop() {
        runCatching { delete("/api/hls/prefetch") }
    }

    suspend fun clearItemHistory(id: String) {
        runCatching { postJson("/api/discover/history/clear", JSONObject().put("id", id)) }
    }

    suspend fun skipSegments(
        imdb: String?,
        season: Int,
        episode: Int,
        durationSec: Int,
        mediaId: Int,
    ): SkipSegmentsResponse {
        val q = StringBuilder("/api/skip/segments?season=$season&episode=$episode")
        if (!imdb.isNullOrBlank()) q.append("&imdb=${enc(imdb)}")
        if (durationSec > 0) q.append("&duration=$durationSec")
        if (mediaId > 0) q.append("&mediaId=$mediaId")
        val o = getJson(q.toString())
        fun parseSeg(obj: JSONObject?): SkipSegment? {
            if (obj == null) return null
            val s = obj.optDouble("start", -1.0)
            val e = obj.optDouble("end", -1.0)
            if (s < 0 || e <= s) return null
            return SkipSegment(s, e, obj.optString("source"))
        }
        return SkipSegmentsResponse(
            intro = parseSeg(o.optJSONObject("intro")),
            credits = parseSeg(o.optJSONObject("credits")),
        )
    }

    suspend fun deviceInfo(): DeviceInfo {
        val o = getJson("/api/device/info")
        val locArr = o.optJSONArray("locations")
        val locs = if (locArr != null) {
            List(locArr.length()) { i ->
                val l = locArr.getJSONObject(i)
                DeviceLocation(
                    id = l.optString("id"),
                    label = l.optString("label"),
                    location = l.optString("location"),
                    selected = l.optBoolean("selected", false),
                )
            }
        } else emptyList()
        return DeviceInfo(
            deviceId = o.optString("deviceId"),
            title = o.optString("title"),
            support4k = o.optBoolean("support4k", false),
            supportHevc = o.optBoolean("supportHevc", false),
            supportHdr = o.optBoolean("supportHdr", false),
            locations = locs,
        )
    }

    suspend fun setDeviceServer(locationId: String): Boolean {
        return postJson("/api/device/server", JSONObject().put("locationId", locationId)).optBoolean("ok", false)
    }

    suspend fun speedtestProbe(loc: String): SpeedtestProbe {
        val o = getJson("/api/speedtest/probe?loc=${enc(loc)}")
        return SpeedtestProbe(
            loc = o.optString("loc", loc),
            ok = o.optBoolean("ok", false),
            mbps = o.optDouble("mbps", 0.0),
            ttfbMs = o.optLong("ttfbMs", 0L),
            error = o.optString("error"),
        )
    }

    suspend fun ramStats(): RamStats {
        val o = getJson("/api/discover/ramstats")
        return RamStats(
            imgUsedBytes = o.optLong("imgUsedBytes", 0L),
            imgMaxBytes = o.optLong("imgMaxBytes", 0L),
            apiUsedBytes = o.optLong("apiUsedBytes", 0L),
            apiMaxBytes = o.optLong("apiMaxBytes", 0L),
            activeMirror = o.optString("activeMirror", "kino.watch"),
        )
    }

    suspend fun clearRamCache() {
        runCatching { postJson("/api/discover/ramcache/clear") }
    }

    suspend fun extraServers(): List<ExtraServer> {
        val o = getJson("/api/settings")
        return parseExtraServers(o.optJSONArray("extraServers"))
    }

    suspend fun saveExtraServers(servers: List<ExtraServer>): List<ExtraServer> {
        val cur = getJson("/api/settings")
        val arr = JSONArray()
        for (srv in servers) {
            arr.put(
                JSONObject()
                    .put("id", srv.id)
                    .put("name", srv.name)
                    .put("type", srv.type)
                    .put("url", srv.url)
                    .put("apiKey", srv.apiKey)
                    .put("enabled", srv.enabled),
            )
        }
        cur.put("extraServers", arr)
        val saved = putJson("/api/settings", cur)
        return parseExtraServers(saved.optJSONArray("extraServers"))
    }

    suspend fun testSource(server: ExtraServer): TestSourceResponse {
        val payload = JSONObject()
            .put("id", server.id)
            .put("name", server.name)
            .put("type", server.type)
            .put("url", server.url)
            .put("apiKey", server.apiKey)
            .put("enabled", server.enabled)
        val o = postJson("/api/sources/test", payload)
        return TestSourceResponse(
            ok = o.optBoolean("ok", false),
            name = o.optString("name"),
            details = o.optString("details"),
            error = o.optString("error"),
        )
    }

    suspend fun resolveSources(
        title: String,
        originalTitle: String = "",
        year: Int = 0,
        imdbId: String = "",
        kinopoiskId: Int = 0,
        isSerial: Boolean = false,
        season: Int = 0,
        episode: Int = 0,
    ): ResolveSourcesResponse {
        val payload = JSONObject()
            .put("title", title)
            .put("originalTitle", originalTitle)
            .put("year", year)
            .put("imdbId", imdbId)
            .put("kinopoiskId", kinopoiskId)
            .put("isSerial", isSerial)
            .put("season", season)
            .put("episode", episode)
        val o = postJson("/api/sources/resolve", payload)
        val resArr = o.optJSONArray("results") ?: JSONArray()
        val results = List(resArr.length()) { i ->
            val r = resArr.getJSONObject(i)
            val stArr = r.optJSONArray("streams") ?: JSONArray()
            val streams = List(stArr.length()) { j ->
                val s = stArr.getJSONObject(j)
                val subArr = s.optJSONArray("subtitles") ?: JSONArray()
                val subs = List(subArr.length()) { k ->
                    val sub = subArr.getJSONObject(k)
                    StreamSubtitle(
                        lang = sub.optString("lang"),
                        label = sub.optString("label"),
                        url = absoluteProxyUrl(sub.optString("url")),
                    )
                }.filter { it.url.isNotBlank() }
                val rawPlay = s.optString("playUrl")
                ExtraStream(
                    id = s.optString("id"),
                    title = s.optString("title"),
                    details = s.optString("details"),
                    playUrl = if (rawPlay.isNotBlank()) absoluteProxyUrl(rawPlay) else "",
                    streamType = s.optString("streamType", "direct").ifBlank { "direct" },
                    externalUrl = s.optString("externalUrl"),
                    subtitles = subs,
                )
            }
            ExtraServerResult(
                serverId = r.optString("serverId"),
                serverName = r.optString("serverName"),
                serverType = r.optString("serverType"),
                ok = r.optBoolean("ok", false),
                error = r.optString("error"),
                streams = streams,
                webUrl = r.optString("webUrl"),
            )
        }
        return ResolveSourcesResponse(
            configuredCount = o.optInt("configuredCount", 0),
            enabledCount = o.optInt("enabledCount", 0),
            results = results,
        )
    }

    private fun parseExtraServers(arr: JSONArray?): List<ExtraServer> {
        if (arr == null) return emptyList()
        return List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            ExtraServer(
                id = o.optString("id"),
                name = o.optString("name"),
                type = o.optString("type", "stremio"),
                url = o.optString("url"),
                apiKey = o.optString("apiKey"),
                enabled = o.optBoolean("enabled", true),
            )
        }
    }

    private fun parseKpStatus(o: JSONObject) = KpStatus(
        loggedIn = o.optBoolean("loggedIn", false),
        pending = o.optBoolean("pending", false),
        userCode = o.optString("userCode"),
        verificationUri = o.optString("verificationUri"),
        expiresAt = o.optLong("expiresAt", 0L),
        error = o.optString("error"),
    )

    private fun parsePage(o: JSONObject) = Page(parseItems(o.optJSONArray("items")), o.optBoolean("hasMore"))

    private fun parseRefs(o: JSONObject): List<NamedRef> {
        val arr = o.optJSONArray("items") ?: return emptyList()
        return List(arr.length()) { i -> arr.getJSONObject(i).let { NamedRef(it.optString("id"), it.optString("title")) } }
    }

    private fun parseItems(arr: JSONArray?): List<DiscoverItem> {
        if (arr == null) return emptyList()
        return List(arr.length()) { i -> parseItem(arr.getJSONObject(i)) }
    }

    private fun parseItem(o: JSONObject): DiscoverItem = DiscoverItem(
        id = o.optString("id"),
        type = o.optString("type"),
        title = o.optString("title"),
        originalTitle = o.optString("originalTitle"),
        year = o.optInt("year", 0),
        poster = o.optString("poster"),
        widePoster = o.optString("widePoster"),
        rating = o.optDouble("rating", 0.0),
        imdbRating = o.optDouble("imdbRating", 0.0),
        kinopoiskRating = o.optDouble("kinopoiskRating", 0.0),
        imdbId = o.optString("imdbId"),
        kinopoiskId = o.optInt("kinopoiskId", 0),
        quality = o.optInt("quality", 0),
        voice = o.optString("voice"),
        plot = o.optString("plot"),
        genres = parseStringList(o.optJSONArray("genres")),
        isSerial = o.optBoolean("isSerial", false),
        subtitle = o.optString("subtitle"),
        newCount = o.optInt("newCount", 0),
        season = o.optInt("season", 0),
        episode = o.optInt("episode", 0),
        inWatchlist = o.optBoolean("inWatchlist", false),
        watchedAt = o.optLong("watchedAt", 0L),
        watchedTime = o.optInt("watchedTime", 0),
        duration = o.optInt("duration", 0),
        current = o.optBoolean("current", false),
        watched = o.optBoolean("watched", false),
        missing = o.optBoolean("missing", false),
    )

    private companion object {
        val ROOM_NAME = if (BuildConfig.PHONE) "Телефон" else "Телевизор"
    }

    private fun parseStringList(arr: JSONArray?): List<String> {
        if (arr == null) return emptyList()
        return List(arr.length()) { i -> arr.optString(i) }.filter { it.isNotBlank() }
    }
}
