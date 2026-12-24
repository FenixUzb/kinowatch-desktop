package io.github.fenixuzb.kinowatch.tv.data

import kotlin.coroutines.cancellation.CancellationException

/** runCatching that lets a cancelled coroutine stay cancelled. */
inline fun <T> attempt(block: () -> T): Result<T> = try {
    Result.success(block())
} catch (c: CancellationException) {
    throw c
} catch (t: Throwable) {
    Result.failure(t)
}

fun failureText(t: Throwable?): String = t?.message?.takeIf { it.isNotBlank() } ?: "Нет соединения"

/**
 * The episode a series should open at: the furthest one the account has started,
 * or the one after it when it was watched to the end. Specials (season 0) only
 * count when there is nothing else. Same rule as the desktop app.
 */
fun episodeToContinue(episodes: List<DiscoverEpisode>): DiscoverEpisode? {
    val list = episodes.filter { it.season > 0 }.ifEmpty { episodes }
    val last = list.indexOfLast { it.watched || it.watchedTime > 0 }
    if (last < 0) return list.firstOrNull()
    if (!list[last].watched) return list[last]
    // Finished the newest episode: replay it rather than start the series over.
    return list.getOrNull(last + 1) ?: list[last]
}
