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
import io.github.fenixuzb.kinowatch.tv.core.GoCoreManager
import io.github.fenixuzb.kinowatch.tv.core.TvPrefs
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

    val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        prefs = TvPrefs(this)
        goCore = GoCoreManager(this, httpClient)
        api = KinoApi(httpClient) { goCore.currentBaseUrl() }
        goCore.startAsync()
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
