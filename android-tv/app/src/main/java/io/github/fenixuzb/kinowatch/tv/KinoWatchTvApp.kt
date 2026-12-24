package io.github.fenixuzb.kinowatch.tv

import android.app.Application
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.disk.directory
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import okhttp3.OkHttpClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import io.github.fenixuzb.kinowatch.tv.core.GoCoreManager
import io.github.fenixuzb.kinowatch.tv.core.RemoteLink
import io.github.fenixuzb.kinowatch.tv.core.TvPrefs
import io.github.fenixuzb.kinowatch.tv.core.WatchNext
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import java.io.File
import java.util.concurrent.TimeUnit

class KinoWatchTvApp : Application(), SingletonImageLoader.Factory {

    lateinit var goCore: GoCoreManager
        private set
    lateinit var prefs: TvPrefs
        private set
    lateinit var api: KinoApi
        private set
    lateinit var remote: RemoteLink
        private set
    val watchNext by lazy { WatchNext(this) }

    val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }

    /** Outlives the screens: a progress mark must not die with the player. */
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    @Volatile
    var pendingSave: Job? = null

    /** Bumped after something was watched; screens reload what they show. */
    val watchEpoch = MutableStateFlow(0)

    fun playerClosed() {
        val save = pendingSave
        appScope.launch {
            save?.join()
            watchEpoch.value++
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        prefs = TvPrefs(this)
        goCore = GoCoreManager(this, httpClient)
        api = KinoApi(httpClient) { goCore.currentBaseUrl() }
        goCore.startAsync()
        remote = RemoteLink(this)
        remote.start()
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context)
            .components { add(OkHttpNetworkFetcherFactory(callFactory = { httpClient })) }
            .memoryCache { MemoryCache.Builder().maxSizePercent(context, 0.22).build() }
            .diskCache {
                DiskCache.Builder()
                    .directory(File(cacheDir, "poster_cache"))
                    .maxSizeBytes(96L * 1024L * 1024L)
                    .build()
            }
            .crossfade(180)
            .build()

    companion object {
        @Volatile
        lateinit var instance: KinoWatchTvApp
            private set
    }
}
