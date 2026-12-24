package io.github.fenixuzb.kinowatch.tv.core

import android.annotation.SuppressLint
import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.tvprovider.media.tv.TvContractCompat
import androidx.tvprovider.media.tv.TvContractCompat.WatchNextPrograms
import androidx.tvprovider.media.tv.WatchNextProgram
import io.github.fenixuzb.kinowatch.tv.data.DiscoverEpisode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** What the launcher's "Continue watching" row should show for a title. */
sealed class WatchNextStep {
    data object Leave : WatchNextStep() // barely started: as it was
    data object Remove : WatchNextStep()
    data object Continue : WatchNextStep()
    data class Next(val episode: DiscoverEpisode) : WatchNextStep()
}

fun watchNextStep(positionMs: Long, durationMs: Long, creditsMs: Long?, next: DiscoverEpisode?): WatchNextStep {
    if (durationMs <= 0) return WatchNextStep.Leave
    val end = creditsMs?.takeIf { it > durationMs / 2 } ?: (durationMs - minOf(180_000L, durationMs / 20))
    return when {
        positionMs >= end -> if (next != null) WatchNextStep.Next(next) else WatchNextStep.Remove
        positionMs >= minOf(120_000L, durationMs * 3 / 100) -> WatchNextStep.Continue
        else -> WatchNextStep.Leave
    }
}

data class WatchNextEntry(
    val itemId: String,
    val title: String,
    val episodeTitle: String,
    val season: Int,
    val episode: Int,
    val poster: String,
    val positionMs: Long,
    val durationMs: Long,
)

/**
 * The "Continue watching" row of the Android TV home screen. One program per
 * title. The row belongs to the launcher: some of them have none, so nothing
 * here may fail loudly.
 */
class WatchNext(private val context: Context) {
    private val ids = context.getSharedPreferences("watch_next", Context.MODE_PRIVATE)

    suspend fun apply(entry: WatchNextEntry, step: WatchNextStep) = guarded {
        when (step) {
            WatchNextStep.Leave -> Unit
            WatchNextStep.Remove -> remove(entry.itemId)
            WatchNextStep.Continue -> put(entry, WatchNextPrograms.WATCH_NEXT_TYPE_CONTINUE)
            is WatchNextStep.Next -> put(
                entry.copy(
                    season = step.episode.season,
                    episode = step.episode.episode,
                    episodeTitle = step.episode.title,
                    positionMs = 0,
                    durationMs = step.episode.duration * 1000L,
                ),
                WatchNextPrograms.WATCH_NEXT_TYPE_NEXT,
            )
        }
    }

    suspend fun clear() = guarded { ids.all.keys.toList().forEach(::remove) }

    private suspend fun guarded(block: () -> Unit) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        withContext(Dispatchers.IO) {
            try {
                block()
            } catch (e: Exception) {
                Log.w("WatchNext", "launcher row: ${e.message}")
            }
        }
    }

    private fun remove(itemId: String) {
        val id = ids.getLong(itemId, -1)
        if (id >= 0) context.contentResolver.delete(TvContractCompat.buildWatchNextProgramUri(id), null, null)
        ids.edit().remove(itemId).apply()
    }

    @SuppressLint("RestrictedApi") // the builder's own setters, wrongly flagged by lint
    private fun put(e: WatchNextEntry, type: Int) {
        val b = WatchNextProgram.Builder()
            .setType(if (e.season > 0) WatchNextPrograms.TYPE_TV_EPISODE else WatchNextPrograms.TYPE_MOVIE)
            .setWatchNextType(type)
            .setLastEngagementTimeUtcMillis(System.currentTimeMillis())
            .setTitle(e.title)
            .setInternalProviderId(e.itemId)
            .setIntentUri(playUri(e.itemId, e.season, e.episode))
            .setLastPlaybackPositionMillis(e.positionMs.toInt())
        if (e.durationMs > 0) b.setDurationMillis(e.durationMs.toInt())
        if (e.season > 0) b.setSeasonNumber(e.season).setEpisodeNumber(e.episode).setEpisodeTitle(e.episodeTitle)
        if (e.poster.startsWith("http")) {
            b.setPosterArtUri(Uri.parse(e.poster)).setPosterArtAspectRatio(WatchNextPrograms.ASPECT_RATIO_MOVIE_POSTER)
        }
        val values = b.build().toContentValues()
        val known = ids.getLong(e.itemId, -1)
        if (known >= 0 && context.contentResolver.update(TvContractCompat.buildWatchNextProgramUri(known), values, null, null) > 0) return
        val uri = context.contentResolver.insert(WatchNextPrograms.CONTENT_URI, values) ?: return
        ids.edit().putLong(e.itemId, ContentUris.parseId(uri)).apply()
    }

    companion object {
        fun playUri(id: String, season: Int, episode: Int): Uri =
            Uri.parse("kinowatch://play/$id?season=$season&episode=$episode")
    }
}
