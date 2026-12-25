package io.github.fenixuzb.kinowatch.tv.data

import java.io.Serializable

data class KpStatus(
    val loggedIn: Boolean,
    val pending: Boolean,
    val userCode: String = "",
    val verificationUri: String = "",
    val expiresAt: Long = 0,
    val error: String = "",
)

data class KpUser(
    val username: String,
    val avatar: String = "",
    val subscriptionActive: Boolean = false,
    val subscriptionDays: Int = 0,
)

data class DiscoverItem(
    val id: String,
    val type: String,
    val title: String,
    val originalTitle: String = "",
    val year: Int = 0,
    val poster: String = "",
    val widePoster: String = "",
    val rating: Double = 0.0,
    val imdbRating: Double = 0.0,
    val kinopoiskRating: Double = 0.0,
    val imdbId: String = "",
    val kinopoiskId: Int = 0,
    val quality: Int = 0,
    val voice: String = "",
    val plot: String = "",
    val genres: List<String> = emptyList(),
    val isSerial: Boolean = false,
    val subtitle: String = "",
    val newCount: Int = 0,
    val season: Int = 0,
    val episode: Int = 0,
    val inWatchlist: Boolean = false,
    val watchedAt: Long = 0, // unix seconds, in the history only
    val watchedTime: Int = 0, // seconds, in the history only
    val duration: Int = 0, // seconds, in the history only
    // In the list of one series only.
    val current: Boolean = false,
    val watched: Boolean = false,
    val missing: Boolean = false, // not in the catalog; has no id
) {
    val left: Int get() = if (watchedTime > 0) (duration - watchedTime).coerceAtLeast(0) else 0
    val progress: Float get() = if (duration > 0) (watchedTime.toFloat() / duration).coerceIn(0f, 1f) else 0f
}

/** The next part of a series that can be watched, in the order of release. */
fun List<DiscoverItem>.nextPart(): DiscoverItem? {
    val at = indexOfFirst { it.current }
    return if (at < 0) null else drop(at + 1).firstOrNull { !it.missing }
}

data class DiscoverEpisode(
    val id: Int = 0,
    val season: Int,
    val episode: Int,
    val title: String,
    val thumbnail: String = "",
    val duration: Int = 0,
    val watchedTime: Int = 0,
    val watched: Boolean = false,
) : Serializable

data class DiscoverSeason(
    val number: Int,
    val episodes: List<DiscoverEpisode>,
)

data class DiscoverDetail(
    val item: DiscoverItem,
    val director: String = "",
    val cast: String = "",
    val countries: List<String> = emptyList(),
    val durationMin: Int = 0,
    val seasons: List<DiscoverSeason> = emptyList(),
    val qualities: List<String> = emptyList(),
    val audios: List<String> = emptyList(),
)

data class StreamSubtitle(
    val lang: String,
    val label: String,
    val url: String,
) : Serializable

data class StreamInfo(
    val playUrl: String,
    val title: String,
    val resumeTime: Int = 0,
    val duration: Int = 0,
    val imdbId: String = "",
    val mediaId: Int = 0,
    val subtitles: List<StreamSubtitle> = emptyList(),
)

data class SkipSegment(
    val start: Double,
    val end: Double,
    val source: String,
)

data class SkipSegmentsResponse(
    val intro: SkipSegment? = null,
    val credits: SkipSegment? = null,
)

data class DiscoverCollection(
    val id: String,
    val title: String,
    val poster: String = "",
)

data class DiscoverBookmark(
    val id: String,
    val title: String,
    val count: Int = 0,
)

data class TvChannel(
    val id: String,
    val name: String,
    val current: String = "",
    val logo: String = "",
    val playUrl: String = "",
)

data class DeviceLocation(
    val id: String,
    val label: String,
    val location: String,
    val selected: Boolean,
)

data class DeviceInfo(
    val deviceId: String,
    val title: String,
    val support4k: Boolean,
    val supportHevc: Boolean,
    val supportHdr: Boolean,
    val locations: List<DeviceLocation>,
)

data class SpeedtestProbe(
    val loc: String,
    val ok: Boolean,
    val mbps: Double = 0.0,
    val ttfbMs: Long = 0,
    val error: String = "",
)

data class RamStats(
    val imgUsedBytes: Long,
    val imgMaxBytes: Long,
    val apiUsedBytes: Long,
    val apiMaxBytes: Long,
    val activeMirror: String,
)

/** One press on the phone remote, see internal/gui/remote.go. */
data class RemoteCommand(
    val type: String,
    val id: String = "",
    val season: Int = 0,
    val episode: Int = 0,
    val position: Double = 0.0,
    val value: String = "",
)

/** One page of a list, and whether the next one has anything. */
data class Page<T>(val items: List<T>, val hasMore: Boolean)

data class NamedRef(val id: String, val title: String)

/** Another KinoWatch at home, see internal/gui/remote.go. */
data class HomeDevice(val addr: String, val name: String, val tv: Boolean, val paired: Boolean, val online: Boolean)

/** How much of the film is on this device already. */
data class ReadAhead(val untilSec: Double, val bytes: Long, val active: Boolean, val complete: Boolean, val capped: Boolean)

data class RemoteAccess(val port: Int, val path: String)

data class ExtraServer(
    val id: String = "",
    val name: String = "",
    val type: String = "stremio", // stremio | jellyfin | web
    val url: String = "",
    val apiKey: String = "",
    val enabled: Boolean = true,
)

data class ExtraStream(
    val id: String,
    val title: String,
    val details: String = "",
    val playUrl: String = "",
    val streamType: String = "direct", // hls | direct
    val externalUrl: String = "",
    val subtitles: List<StreamSubtitle> = emptyList(),
)

data class ExtraServerResult(
    val serverId: String,
    val serverName: String,
    val serverType: String,
    val ok: Boolean,
    val error: String = "",
    val streams: List<ExtraStream> = emptyList(),
    val webUrl: String = "",
)

data class ResolveSourcesResponse(
    val configuredCount: Int,
    val enabledCount: Int,
    val results: List<ExtraServerResult>,
)

data class TestSourceResponse(
    val ok: Boolean,
    val name: String = "",
    val details: String = "",
    val error: String = "",
)
